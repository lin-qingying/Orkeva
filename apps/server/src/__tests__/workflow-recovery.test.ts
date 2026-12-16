import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileNodeContext } from '@orkeva/core';
import {
  AppSettingsSchema, GraphPatchedEventSchema, GraphSchema, ProjectSchema, TaskSummarySchema,
  type Graph, type GraphNode, type Run, type WsServerEvent,
} from '@orkeva/shared';
import type { NodeRunner } from '../engine/node-runner.js';
import { reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

let base: string;
let repoPath: string;
const cleanup: Array<() => void> = [];
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-workflow-recovery-')));
  repoPath = path.join(base, 'repo');
  fs.mkdirSync(repoPath);
});
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
  fs.rmSync(base, { recursive: true, force: true });
});

function connectDb() {
  vi.stubEnv('ORKEVA_DATA_DIR', path.join(base, 'db'));
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  let closed = false;
  const close = () => { if (!closed) { closed = true; db.close(); } };
  cleanup.push(close);
  return {
    close,
    graphs: new SqliteGraphRepository(db),
    tasks: new SqliteTaskRepository(db),
    projects: new SqliteProjectRepository(db),
  };
}

function node(id: string, status: GraphNode['status'] = 'pending', type: GraphNode['type'] = 'explore') {
  return {
    id, title: id, prompt: id, type, status, position: { x: 0, y: 0 },
    config: { toolPermissions: 'read-only' },
  };
}

function runningGraph(nodes: unknown[], edges: Array<[string, string]> = []) {
  return GraphSchema.parse({
    id: 'graph', taskId: 'task', rootGoal: 'Synthetic goal', title: 'Recovery', repoPath,
    status: 'running', nodes, edges: edges.map(([source, target], i) => ({ id: 'edge-' + i, source, target })),
    createdAt: 1, updatedAt: 1,
  });
}

function reopen(graph: Graph, reviewed = false) {
  const first = connectDb();
  first.projects.save(ProjectSchema.parse({ id: 'project', name: 'Synthetic', repoPath, createdAt: 1, updatedAt: 1 }));
  first.tasks.save(TaskSummarySchema.parse({
    id: graph.taskId, projectId: 'project', title: 'Recovery', status: graph.status, createdAt: 1, updatedAt: 1,
  }));
  first.graphs.saveGraph(graph);
  for (const n of graph.nodes.filter((entry) => entry.latestRunId)) {
    first.graphs.saveRun(graph.id, {
      id: n.latestRunId!, nodeId: n.id, status: n.status,
      compiledContext: compileNodeContext(graph, n.id), steps: [], output: '',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, startedAt: 1,
    });
  }
  first.close();
  const conn = connectDb();
  expect(conn.graphs.recoverInterruptedGraphs()).toBeGreaterThan(0);
  const settings = () => AppSettingsSchema.parse({
    canvas: { executionMode: reviewed ? 'plan_first' : 'autopilot' },
    guardrails: { autoGitCheckpoint: false },
  });
  const events: WsServerEvent[] = [];
  const bus = { emit: (event: WsServerEvent) => { events.push(structuredClone(event)); } };
  const called: string[] = [];
  const executeNode: NodeRunner['executeNode'] = async ({ node, graph, runs, hooks }) => {
    expect(await hooks.waitIfPaused()).toBe(true);
    called.push(node.id);
    const run: Run = {
      id: 'synthetic-run-' + node.id, nodeId: node.id, status: 'completed',
      compiledContext: compileNodeContext(graph, node.id, runs), steps: [], output: 'Synthetic',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, startedAt: 2, endedAt: 3,
    };
    runs[run.id] = run;
    node.status = 'completed';
    node.latestRunId = run.id;
    hooks.onPersist(graph, run);
    return 'completed';
  };
  const scheduler = new WaveScheduler({ executeNode } as NodeRunner, conn.graphs, conn.tasks, bus, settings, conn.projects);
  const service = new GraphService(conn.graphs, conn.tasks, bus, scheduler, settings, undefined, undefined, conn.projects);
  const routes = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service);
  const post = (suffix: string, body: object = {}) =>
    routes.request('/task/' + suffix, { method: 'POST', body: JSON.stringify(body) });
  const settled = () => vi.waitFor(() => expect(scheduler.hasActiveWave('task')).toBe(false));
  const persisted = () => conn.graphs.getByTaskId('task')!;
  const graphStatuses = () => events.flatMap((event) => {
    const result = GraphPatchedEventSchema.safeParse(event);
    return result.success && result.data.graphMeta?.status ? [result.data.graphMeta.status] : [];
  });
  return { called, conn, events, graphStatuses, post, persisted, routes, service, settled };
}

describe('workflow recovery from an interrupted run', () => {
  it.each(['running', 'waiting_guard'] as const)('recovers old %s records and genuinely completes the resumed work', async (status) => {
    const resumed = reopen(runningGraph([
      node('goal', 'completed', 'goal'),
      {
        ...node('first', status), latestRunId: 'prior',
        guardRequest: status === 'waiting_guard'
          ? { requestId: 'prior-approval', requestedAt: 1, action: 'Synthetic', reason: 'Synthetic' }
          : undefined,
      },
      node('second'),
      { ...node('manual-tool', 'pending', 'tool'), nodeKind: 'tool' },
    ], [['goal', 'first'], ['first', 'second']]), status === 'waiting_guard');

    expect(resumed.persisted().status).toBe('paused');
    expect(resumed.persisted().nodes[1]).toMatchObject({ status: 'stale', activeTools: [] });
    expect(resumed.persisted().nodes[1]!.guardRequest).toBeUndefined();
    expect(resumed.conn.graphs.listRuns('graph').prior?.status).toBe('stale');
    if (status === 'waiting_guard') {
      expect((await resumed.post('nodes/first/guard', { requestId: 'prior-approval', approved: true })).status).toBe(409);
      expect((await resumed.post('graph/resume')).status).toBe(409);
      expect(resumed.called).toEqual([]);
      expect(resumed.persisted().status).toBe('paused');
    }
    const body = status === 'waiting_guard' ? { reviewedRevision: reviewedRevision(resumed.service.getGraph('task')!) } : {};
    expect((await resumed.post('graph/resume', body)).status).toBe(200);
    await resumed.settled();
    expect(resumed.called).toEqual(['first', 'second']);
    expect(resumed.persisted().status).toBe('completed');
    expect(resumed.conn.tasks.getById('task')?.status).toBe('completed');
    expect(resumed.graphStatuses()).toContain('running');
    expect(resumed.graphStatuses().at(-1)).toBe('completed');
  });

  it('does not report completion when a persisted dependency is still blocked, and can retry via the existing Run action', async () => {
    const resumed = reopen(runningGraph([
      node('goal', 'completed', 'goal'), { ...node('first', 'running'), latestRunId: 'prior' }, node('second'),
    ], [['goal', 'first'], ['second', 'first'], ['first', 'second']]));

    expect((await resumed.post('graph/resume')).status).toBe(200);
    await resumed.settled();
    expect(resumed.called).toEqual([]);
    expect(resumed.persisted().nodes.slice(1).map((n) => n.status)).toEqual(['pending', 'pending']);
    expect(resumed.persisted().status).toBe('blocked');
    expect(resumed.conn.tasks.getById('task')?.status).toBe('blocked');
    expect(resumed.graphStatuses()).not.toContain('completed');
    expect(resumed.graphStatuses().at(-1)).toBe('blocked');
    expect(resumed.events.some((e) => e.type === 'task.updated' && e.task.status === 'blocked')).toBe(true);

    expect((await resumed.routes.request('/task/edges/edge-1', { method: 'DELETE' })).status).toBe(200);
    expect((await resumed.post('graph/run')).status).toBe(200);
    await resumed.settled();
    expect(resumed.called).toEqual(['first', 'second']);
    expect(resumed.persisted().status).toBe('completed');
  });

  it('keeps an actual decision wait paused when no dependent work may run', async () => {
    const resumed = reopen(runningGraph([
      {
        ...node('decision', 'pending', 'decision'), nodeKind: 'decision',
        decisionState: { question: 'Pick', options: [{ id: 'a', label: 'A' }] },
      },
      { ...node('first', 'running'), latestRunId: 'prior' },
      node('second'),
    ], [['decision', 'second']]));
    expect((await resumed.post('graph/resume')).status).toBe(200);
    await resumed.settled();
    expect(resumed.called).toEqual(['first']);
    expect(resumed.persisted().status).toBe('paused');
    expect(resumed.persisted().nodes[2]!.status).toBe('pending');
  });

  it('does not complete a recovered graph when the user answers a decision before resuming stale work', async () => {
    const resumed = reopen(runningGraph([
      {
        ...node('decision', 'pending', 'decision'), nodeKind: 'decision',
        decisionState: { question: 'Pick', options: [{ id: 'a', label: 'A' }] },
      },
      { ...node('first', 'running'), latestRunId: 'prior' },
      {
        ...node('reference', 'completed', 'artifact'), nodeKind: 'artifact',
        artifactEntity: {
          kind: 'document', content: 'Reference', activeVersion: 1,
          revisions: [{ id: 'v1', version: 1, createdAt: 1, editedBy: 'user', content: 'Reference' }],
        },
      },
    ]), true);
    expect(resumed.persisted().nodes[1]!.status).toBe('stale');
    // An already supported manual rerun can leave a static artifact pending review.
    // It is not an automatically scheduled process and cannot hide the stale one.
    expect((await resumed.post('nodes/reference/rerun')).status).toBe(200);
    expect(resumed.persisted().nodes[2]!.status).toBe('pending');
    expect((await resumed.post('nodes/decision/decision', { selectedOptionId: 'a' })).status).toBe(200);
    expect(resumed.persisted().nodes[0]!.status).toBe('completed');
    expect(resumed.persisted().nodes[1]!.status).toBe('stale');
    expect(resumed.called).toEqual([]);
    expect(resumed.persisted().status).toBe('blocked');
    expect(resumed.conn.tasks.getById('task')?.status).toBe('blocked');
    expect(resumed.graphStatuses()).not.toContain('completed');

    expect((await resumed.post('graph/resume')).status).toBe(409);
    expect(resumed.called).toEqual([]);
    const revision = reviewedRevision(resumed.service.getGraph('task')!);
    expect((await resumed.post('graph/resume', { reviewedRevision: revision })).status).toBe(200);
    await resumed.settled();
    expect(resumed.called).toEqual(['first']);
    expect(resumed.persisted().nodes[2]!.status).toBe('pending');
    expect(resumed.persisted().status).toBe('completed');
  });
});
