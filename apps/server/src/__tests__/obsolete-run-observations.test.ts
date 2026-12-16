import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '@orkeva/core';
import { AppSettingsSchema, ProjectSchema, TaskSummarySchema, type WsServerEvent } from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import { ReviewedWave, reviewedRevision } from '../engine/plan-approval.js';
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
const current = 'Completed by the current fixture';
const obsolete = 'Arrived from the obsolete fixture';
const taskId = 'task';

afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function held() {
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const pending = new Promise<void>((resolve) => { release = resolve; });
  return { started, release, async wait() { entered(); await pending; } };
}

function reply(text = current, toolCalls: LlmToolCall[] = []): LlmTurnResult {
  return {
    text, thinking: '', toolCalls, modelUsed: 'fixture', providerId: 'memory',
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  };
}
function call(name: string, args: object = {}): LlmToolCall {
  return { id: 'local-tool', name, argumentsJson: JSON.stringify(args) };
}

async function fixture(checkpoint = false, manual = checkpoint) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-late-observations-')));
  cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
  const repoPath = path.join(base, 'repo');
  const data = path.join(base, 'data');
  fs.mkdirSync(repoPath);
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
  const events: WsServerEvent[] = [];
  const bus = { emit: (e: WsServerEvent) => { events.push(structuredClone(e)); } };
  const settings = () => AppSettingsSchema.parse({
    canvas: { executionMode: 'plan_first' },
    guardrails: { autoGitCheckpoint: checkpoint, autopilotDefault: !manual },
  });
  const tools = new ToolRegistry();
  const stream = vi.fn<MultiProtocolLlmClient['streamTurn']>().mockResolvedValue(reply());
  const provider = {
    resolveTarget: () => ({ provider: { id: 'memory' }, model: { id: 'fixture', limit: {} } }),
    streamTurn: stream,
  } as unknown as MultiProtocolLlmClient;
  const checkpoints = checkpoint ? new CheckpointManager(data) : undefined;
  const runner = new NodeRunner(provider, tools, bus, checkpoints);
  const actual = runner.executeNode.bind(runner);
  const pending = new Set<Promise<unknown>>();
  vi.spyOn(runner, 'executeNode').mockImplementation((args) => {
    const execution = actual(args);
    pending.add(execution);
    execution.then(() => pending.delete(execution), () => pending.delete(execution));
    return execution;
  });
  const scheduler = new WaveScheduler(runner, graphs, tasks, bus, settings, projects);
  const service = new GraphService(graphs, tasks, bus, scheduler, settings, undefined, checkpoints, projects);
  const routes = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service);
  const request = (suffix: string, body: object = {}, method = 'POST') =>
    routes.request('/' + taskId + '/' + suffix, { method, body: JSON.stringify(body) });
  service.ensureGraph(taskId, 'Inspect a local test fixture');
  // This node's workspace tool is a substitute; it never runs a shell command.
  const node = service.createStandaloneNode(taskId, {
    type: checkpoint ? 'shell' : 'explore', title: 'Test step', prompt: 'Inspect synthetic data', autoRun: false,
  })!;
  const graph = () => service.getGraph(taskId)!;
  const persisted = () => graphs.getByTaskId(taskId)!.nodes.find((entry) => entry.id === node.id)!;
  const runs = () => graphs.listRuns(graph().id);
  const playback = (action: 'run' | 'resume') =>
    request('graph/' + action, { reviewedRevision: reviewedRevision(graph()) });
  const settled = () => vi.waitFor(() => {
    expect(scheduler.hasActiveWave(taskId)).toBe(false);
    expect(pending.size).toBe(0);
  });
  return { node, graph, events, request, runs, persisted, playback, settled, tools, stream, repoPath };
}

function registerObservation(
  tools: ToolRegistry, name: 'fixture_read' | 'propose_subnodes', barrier: ReturnType<typeof held>,
) {
  tools.register({
    name, category: 'graph', permission: name === 'fixture_read' ? 'read' : 'graph',
    description: 'An ordinary in-memory result', descriptionZh: '内存测试结果',
    inputSchema: z.object({}), summarizeArgs: () => 'local fixture',
    execute: async () => {
      await barrier.wait();
      return {
        preview: obsolete, data: name === 'fixture_read' ? { mock: true } : {
          proposed: [{ title: 'Late planned follow-up', type: 'explore', prompt: 'Inspect', payloadMode: 'summary' }],
        },
      };
    },
  });
}

describe('obsolete observations do not write back to a stopped or replaced run', () => {
  it('drops late text and thinking without appending to the next run of the same node', async () => {
    const f = await fixture();
    const barrier = held();
    let oldDeltas!: (delta: string) => void;
    f.stream.mockImplementationOnce(async (params) => {
      oldDeltas = (delta) => { params.onTextDelta?.(delta); params.onThinkingDelta?.(delta); };
      await barrier.wait();
      return reply(obsolete);
    }).mockImplementationOnce(async (params) => {
      params.onTextDelta?.(current);
      return reply();
    });
    try {
      expect((await f.playback('run')).status).toBe(200);
      await barrier.started;
      const id = f.node.latestRunId!;
      expect((await f.request('graph/stop')).status).toBe(200);
      expect((await f.playback('run')).status).toBe(200);
      await vi.waitFor(() => expect(f.persisted().status).toBe('completed'));
      const latest = f.persisted().latestRunId!;
      expect(latest).not.toBe(id);
      const start = f.events.length;
      oldDeltas(obsolete);
      barrier.release();
      await f.settled();
      expect(f.persisted()).toMatchObject({ latestRunId: latest, streamPreview: current });
      expect(f.runs()[latest]?.output).toBe(current);
      expect(f.runs()[id]).toMatchObject({ status: 'stale', steps: [] });
      expect(f.events.slice(start).some((e) => e.type === 'node.stream' && e.runId === id)).toBe(false);
    } finally {
      barrier.release();
      await f.settled();
    }
  });

  it('checks the full reviewed graph per emitted block rather than for every small delta', async () => {
    const f = await fixture();
    const barrier = held();
    const reviewed = vi.spyOn(ReviewedWave.prototype, 'current');
    let delta!: (text: string) => void;
    f.stream.mockImplementationOnce(async (params) => {
      delta = (text) => params.onTextDelta?.(text);
      await barrier.wait();
      return reply();
    });
    try {
      expect((await f.playback('run')).status).toBe(200);
      await barrier.started;
      const before = reviewed.mock.calls.length;
      const eventsBefore = f.events.length;
      for (let n = 0; n < 257; n++) delta('x');
      const emitted = f.events.slice(eventsBefore).filter((event) => event.type === 'node.stream').length;
      expect(emitted).toBeGreaterThan(1);
      expect(emitted).toBeLessThan(20);
      expect(reviewed.mock.calls.length - before).toBe(emitted);
      barrier.release();
      await f.settled();
      expect(f.persisted().streamPreview).toBe('x'.repeat(257));
      const after = f.events.length;
      delta(obsolete);
      expect(f.events).toHaveLength(after);
    } finally {
      barrier.release();
      await f.settled();
      reviewed.mockRestore();
    }
  });

  it.each(['kind switch', 'end of turn'] as const)(
    'does not flush %s buffered output after the canvas changes the approved input',
    async (flush) => {
      const f = await fixture();
      const barrier = held();
      let callbacks!: Parameters<MultiProtocolLlmClient['streamTurn']>[0];
      f.stream.mockImplementationOnce(async (params) => {
        callbacks = params;
        await barrier.wait();
        return reply(obsolete);
      });
      try {
        expect((await f.playback('run')).status).toBe(200);
        await barrier.started;
        const id = f.node.latestRunId!;
        callbacks.onTextDelta?.('Visible first block');
        callbacks.onTextDelta?.(' hidden tail');
        expect(f.events.filter((e) => e.type === 'node.stream').map((e) => e.delta)).toEqual(['Visible first block']);
        expect((await f.request('nodes/' + f.node.id, { prompt: 'A new reviewed input' }, 'PATCH')).status).toBe(200);
        const cursor = f.events.length;
        if (flush === 'kind switch') callbacks.onThinkingDelta?.('A new stream kind');
        barrier.release();
        await f.settled();
        expect(f.graph().status).toBe('paused');
        expect(f.events.slice(cursor).some((e) => e.type === 'node.stream' && e.runId === id)).toBe(false);
        expect(f.runs()[id]).toMatchObject({
          status: 'stale', steps: [{ kind: 'text', content: 'Visible first block' }],
        });
      } finally {
        barrier.release();
        await f.settled();
      }
    },
  );

  it('closes only the old history entry when a tool result outlasts its reviewed input', async () => {
    const f = await fixture();
    const barrier = held();
    registerObservation(f.tools, 'fixture_read', barrier);
    f.stream.mockResolvedValueOnce(reply('', [call('fixture_read')]));
    try {
      expect((await f.playback('run')).status).toBe(200);
      await barrier.started;
      const id = f.node.latestRunId!;
      expect((await f.request('nodes/' + f.node.id, { prompt: 'Apply a changed input' }, 'PATCH')).status).toBe(200);
      const cursor = f.events.length;
      barrier.release();
      await f.settled();
      expect(f.graph().status).toBe('paused');
      expect(f.runs()[id]).toMatchObject({
        status: 'stale',
        steps: [{ kind: 'tool', status: 'error', preview: '本次执行已中止，未记录工具结果。' }],
      });
      expect(f.persisted().completedTools).toEqual([]);
      expect(f.events.slice(cursor).some((e) => e.type === 'tool.result' && e.runId === id)).toBe(false);
    } finally {
      barrier.release();
      await f.settled();
    }
  });

  it.each(['fixture_read', 'propose_subnodes'] as const)('does not publish %s results that arrive after Stop', async (name) => {
    const f = await fixture();
    const barrier = held();
    registerObservation(f.tools, name, barrier);
    f.stream.mockResolvedValueOnce(reply('', [call(name)]));
    try {
      expect((await f.playback('run')).status).toBe(200);
      await barrier.started;
      const old = f.node.latestRunId!;
      expect((await f.request('graph/stop')).status).toBe(200);
      if (name === 'fixture_read') {
        expect((await f.playback('run')).status).toBe(200);
        await vi.waitFor(() => expect(f.persisted().status).toBe('completed'));
      }
      const start = f.events.length;
      barrier.release();
      await f.settled();
      expect(f.events.slice(start).some((e) => e.type === 'tool.result' && e.runId === old)).toBe(false);
      expect(f.persisted().completedTools).toEqual([]);
      expect(f.graph().nodes.some((n) => n.spawnedBy === f.node.id)).toBe(false);
      expect(f.runs()[old]?.status).toBe('stale');
      expect(f.graph().status).toBe(name === 'fixture_read' ? 'completed' : 'idle');
    } finally {
      barrier.release();
      await f.settled();
    }
  });

  it('preserves an observation for the same reviewed run when simply paused and resumed', async () => {
    const f = await fixture();
    const barrier = held();
    registerObservation(f.tools, 'fixture_read', barrier);
    f.stream.mockResolvedValueOnce(reply('', [call('fixture_read')]));
    try {
      expect((await f.playback('run')).status).toBe(200);
      await barrier.started;
      const id = f.node.latestRunId!;
      expect((await f.request('graph/pause')).status).toBe(200);
      barrier.release();
      await vi.waitFor(() => expect(f.events.some((e) =>
        e.type === 'tool.result' && e.runId === id && e.ok,
      )).toBe(true));
      expect(f.graph().status).toBe('paused');
      expect((await f.playback('resume')).status).toBe(200);
      await f.settled();
      expect(f.persisted()).toMatchObject({ latestRunId: id, status: 'completed' });
      expect(f.runs()[id]?.output).toBe(current);
    } finally {
      barrier.release();
      if (f.graph().status === 'paused') await f.request('graph/stop');
      await f.settled();
    }
  });

  it.each(['manual approval', 'tool retry'] as const)(
    'keeps a restorable change if the result of a %s arrives after Stop',
    async (approval) => {
      const f = await fixture(true, approval === 'manual approval');
      const barrier = held();
      const file = path.join(f.repoPath, 'note.txt');
      fs.writeFileSync(file, 'before\n');
      let attempts = 0;
      f.tools.register({
        name: 'write_file', category: 'edit', permission: 'write',
        description: 'Writes only a synthetic test file', descriptionZh: '仅写入合成文件',
        inputSchema: z.object({ path: z.literal('note.txt'), content: z.string() }),
        summarizeArgs: () => 'note.txt',
        execute: async ({ content }) => {
          if (++attempts === 1 && approval === 'tool retry') {
            return {
              preview: 'Fixture approval required before saving',
              guardRequired: { action: 'Save the local note', reason: 'Confirm the fixture retry.' },
            };
          }
          fs.writeFileSync(file, content);
          await barrier.wait();
          return { preview: 'Returned from a previously approved local write' };
        },
      });
      f.stream.mockResolvedValueOnce(reply('', [call('write_file', { path: 'note.txt', content: 'after\n' })]));
      try {
        expect((await f.playback('run')).status).toBe(200);
        const requestId = await vi.waitFor(() => {
          expect(f.node.guardRequest?.requestId).toBeDefined();
          return f.node.guardRequest!.requestId;
        });
        expect((await f.request('nodes/' + f.node.id + '/guard', { requestId, approved: true })).status).toBe(200);
        await barrier.started;
        expect(attempts).toBe(approval === 'manual approval' ? 1 : 2);
        expect(fs.readFileSync(file, 'utf8')).toBe('after\n');
        const id = f.node.latestRunId!;
        expect((await f.request('graph/stop')).status).toBe(200);
        const start = f.events.length;
        barrier.release();
        await f.settled();
        expect(f.events.slice(start).some((e) => e.type === 'tool.result' && e.runId === id)).toBe(false);
        expect(f.runs()[id]).toMatchObject({ status: 'stale', artifact: { filesChanged: 1 } });
        expect(f.runs()[id]?.artifact?.gitCheckpoint).toMatch(/^ck_/);
        expect(f.persisted().artifact?.gitCheckpoint).toBe(f.runs()[id]?.artifact?.gitCheckpoint);
        expect((await f.request('checkpoints/' + f.node.id + '/restore')).status).toBe(200);
        expect(fs.readFileSync(file, 'utf8')).toBe('before\n');
      } finally {
        barrier.release();
        if (f.graph().status === 'running') await f.request('graph/stop');
        await f.settled();
      }
    },
  );
});
