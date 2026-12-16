import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '@orkeva/core';
import { AppSettingsSchema, ProjectSchema, TaskSummarySchema, type WsServerEvent } from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import { reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { CheckpointManager } from '../infrastructure/git/checkpoint-manager.js';
import type { LlmToolCall, LlmTurnResult, MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

const cleanups: Array<() => void> = [];
const taskId = 'task';
const initialBytes = 'before original run\n';
const oldBytes = 'already written by original run\n';
const futureBytes = 'newer user edit\n';
const currentResult = 'Output of the new fixture run';

afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });

function hold() {
  let signal!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => { signal = resolve; });
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { started, release, wait: async () => { signal(); await pending; } };
}

function turn(text: string, toolCalls: LlmToolCall[] = []): LlmTurnResult {
  return {
    text, toolCalls, thinking: '', modelUsed: 'fixture', providerId: 'memory',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  };
}
function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-recovery-ownership-')));
  cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
  const repoPath = path.join(base, 'repo');
  const data = path.join(base, 'data');
  const note = path.join(repoPath, 'note.md');
  fs.mkdirSync(repoPath);
  fs.writeFileSync(note, initialBytes);
  vi.stubEnv('ORKEVA_DATA_DIR', data);
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  cleanups.push(() => db.close());
  const graphs = new SqliteGraphRepository(db);
  const tasks = new SqliteTaskRepository(db);
  const projects = new SqliteProjectRepository(db);
  projects.save(ProjectSchema.parse({ id: 'p', name: 'Fixture', repoPath, createdAt: 1, updatedAt: 1 }));
  tasks.save(TaskSummarySchema.parse({
    id: taskId, projectId: 'p', title: 'Fixture', status: 'idle', createdAt: 1, updatedAt: 1,
  }));
  const settings = () => AppSettingsSchema.parse({
    canvas: { executionMode: 'plan_first' },
    guardrails: { autoGitCheckpoint: true, autopilotDefault: true },
  });
  const tools = new ToolRegistry().register({
    name: 'write_file', category: 'edit', permission: 'write',
    description: 'Write only the local synthetic note', descriptionZh: '仅写入合成测试文件',
    inputSchema: z.object({ path: z.literal('note.md'), content: z.string() }),
    summarizeArgs: () => 'note.md',
    execute: async ({ content }) => {
      fs.writeFileSync(note, content);
      return { preview: 'Fixture note saved' };
    },
  });
  const oldReply = hold();
  const newReply = hold();
  let contentTurns = 0;
  const stream = vi.fn<MultiProtocolLlmClient['streamTurn']>().mockImplementation(async ({ messages }) => {
    const prompt = messages.find((message) => message.role === 'user')?.content ?? '';
    if (prompt.includes('<node_task type="explore" title="Prerequisite fixture">')) return turn('Prerequisite complete');
    if (++contentTurns === 1) return turn('', [{
      id: 'write-note', name: 'write_file',
      argumentsJson: JSON.stringify({ path: 'note.md', content: oldBytes }),
    }]);
    if (contentTurns === 2) {
      await oldReply.wait();
      return turn('Old response after the stop');
    }
    await newReply.wait();
    return turn(currentResult);
  });
  const llm = {
    resolveTarget: () => ({ provider: { id: 'memory' }, model: { id: 'fixture', limit: {} } }),
    streamTurn: stream,
  } as unknown as MultiProtocolLlmClient;
  const events: WsServerEvent[] = [];
  const bus = { emit: (event: WsServerEvent) => { events.push(structuredClone(event)); } };
  const checkpoints = new CheckpointManager(data);
  const runner = new NodeRunner(llm, tools, bus, checkpoints);
  const pending = new Set<Promise<unknown>>();
  const realRun = runner.executeNode.bind(runner);
  vi.spyOn(runner, 'executeNode').mockImplementation((params) => {
    const promise = realRun(params);
    pending.add(promise);
    promise.then(() => pending.delete(promise), () => pending.delete(promise));
    return promise;
  });
  const scheduler = new WaveScheduler(runner, graphs, tasks, bus, settings, projects);
  const service = new GraphService(graphs, tasks, bus, scheduler, settings, undefined, checkpoints, projects);
  const routes = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service);
  const request = (suffix: string, body = {}) =>
    routes.request('/' + taskId + '/' + suffix, { method: 'POST', body: JSON.stringify(body) });
  service.ensureGraph(taskId, 'Generate an outline from a local note');
  // The content node writes authorized temporary notes through the substitute only.
  const node = service.createStandaloneNode(taskId, {
    type: 'video_gen', title: 'Content fixture', prompt: 'Document the local note', autoRun: false,
  })!;
  const ensurePrerequisite = () => {
    const prior = service.createStandaloneNode(taskId, { type: 'explore', title: 'Prerequisite fixture' })!;
    expect(service.createEdge(taskId, prior.id, node.id, 'summary')).toHaveProperty('edge');
    return prior.id;
  };
  const graph = () => service.getGraph(taskId)!;
  const start = (action: 'run' | 'resume' = 'run') =>
    request('graph/' + action, { reviewedRevision: reviewedRevision(graph()) });
  const saved = () => graphs.getByTaskId(taskId)!.nodes.find((entry) => entry.id === node.id)!;
  const run = (id: string) => graphs.listRuns(graph().id)[id]!;
  const idle = () => vi.waitFor(() => {
    expect(scheduler.hasActiveWave(taskId)).toBe(false);
    expect(pending.size).toBe(0);
  });
  const finish = async () => {
    oldReply.release();
    newReply.release();
    await idle();
  };
  return {
    oldReply, newReply, start, request, node, saved, run, graph, events, checkpoints, note,
    repoPath, idle, finish, ensurePrerequisite,
  };
}

describe('interrupted write recovery respects newer scheduled attempts', () => {
  it('retains the old checkpoint without staling a new attempt already in the checkout queue', async () => {
    const f = fixture();
    try {
      expect((await f.start()).status).toBe(200);
      await f.oldReply.started;
      const old = f.node.latestRunId!;
      expect(fs.readFileSync(f.note, 'utf8')).toBe(oldBytes);
      expect((await f.request('graph/stop')).status).toBe(200);
      expect((await f.start()).status).toBe(200);
      // Both waves share the node and its old run ID until the writer lock is available.
      expect(f.node).toMatchObject({ status: 'running', latestRunId: old });
      const cursor = f.events.length;

      f.oldReply.release();
      await vi.waitFor(() => expect(f.node.latestRunId).not.toBe(old));
      expect(f.node.status).toBe('running');
      expect(f.run(old)).toMatchObject({ status: 'stale', artifact: { filesChanged: 1 } });
      const savedCheckpoint = f.run(old).artifact!.gitCheckpoint!;
      const manifest = await f.checkpoints.getCheckpoint(taskId, savedCheckpoint);
      expect(manifest?.files.map(file => file.path)).toEqual(['note.md']);
      expect(f.node.artifact?.gitCheckpoint).not.toBe(savedCheckpoint);
      expect(f.events.slice(cursor).some((event) => event.type === 'artifact.ready' && event.runId === old)).toBe(false);

      f.newReply.release();
      await f.idle();
      expect(f.saved()).toMatchObject({ status: 'completed', artifact: { summary: currentResult } });
      expect(f.saved().latestRunId).not.toBe(old);
      expect(f.run(old).artifact?.gitCheckpoint).toBe(savedCheckpoint);
      // The archived evidence must not overwrite a file changed after it was captured.
      fs.writeFileSync(f.note, futureBytes);
      await expect(f.checkpoints.restoreCheckpoint(taskId, savedCheckpoint, f.repoPath)).rejects.toThrow(/发生改变/);
      expect(fs.readFileSync(f.note, 'utf8')).toBe(futureBytes);
    } finally {
      await f.finish();
    }
  });

  it('does not remove a pending rerun by applying old evidence before the next review', async () => {
    const f = fixture();
    const prerequisite = f.ensurePrerequisite();
    try {
      expect((await f.start()).status).toBe(200);
      await f.oldReply.started;
      const old = f.node.latestRunId!;
      expect((await f.request('graph/stop')).status).toBe(200);
      expect((await f.request('nodes/' + prerequisite + '/rerun')).status).toBe(200);
      expect(f.graph().status).toBe('paused');
      expect(f.saved().status).toBe('pending');

      f.oldReply.release();
      await f.idle();
      expect(f.saved()).toMatchObject({ status: 'pending', latestRunId: old });
      expect(f.run(old)).toMatchObject({ status: 'stale', artifact: { filesChanged: 1 } });
      expect(f.saved().artifact?.gitCheckpoint).toBeUndefined();

      expect((await f.start('resume')).status).toBe(200);
      f.newReply.release();
      await f.idle();
      expect(f.graph().status).toBe('completed');
      expect(f.saved()).toMatchObject({ status: 'completed', artifact: { summary: currentResult } });
      expect(f.saved().latestRunId).not.toBe(old);
    } finally {
      await f.finish();
    }
  });

  it('keeps normal stopped-node recovery visible and honours later file changes', async () => {
    const f = fixture();
    try {
      expect((await f.start()).status).toBe(200);
      await f.oldReply.started;
      const old = f.node.latestRunId!;
      expect((await f.request('graph/stop')).status).toBe(200);
      f.oldReply.release();
      await f.idle();
      const checkpoint = f.saved().artifact?.gitCheckpoint;
      expect(f.saved().status).toBe('stale');
      expect(checkpoint).toMatch(/^ck_/);
      expect(f.run(old).artifact?.gitCheckpoint).toBe(checkpoint);

      fs.writeFileSync(f.note, futureBytes);
      const conflict = await f.request('checkpoints/' + f.node.id + '/restore');
      expect(conflict.status).toBe(400);
      expect(await conflict.text()).toContain('发生改变');
      expect(fs.readFileSync(f.note, 'utf8')).toBe(futureBytes);
      // Restoring the checkpoint is still possible if the user restores the exact expected bytes.
      fs.writeFileSync(f.note, oldBytes);
      expect((await f.request('checkpoints/' + f.node.id + '/restore')).status).toBe(200);
      expect(fs.readFileSync(f.note, 'utf8')).toBe(initialBytes);
    } finally {
      await f.finish();
    }
  });
});
