import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compileNodeContext, getUpstreamContextChain, ToolRegistry } from '@orkeva/core';
import {
  AppSettingsSchema, GraphSchema, ProjectSchema, TaskDetailResponseSchema, TaskSummarySchema,
  type Graph, type GraphEdge, type GraphNode, type WsServerEvent,
} from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import { reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import type { WorktreeManager } from '../infrastructure/git/worktree-manager.js';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';

let root: string;
let repoPath: string;
const cleanup: Array<() => void> = [];

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-effective-edges-')));
  repoPath = path.join(root, 'repo');
  fs.mkdirSync(repoPath);
});

afterEach(() => {
  for (const close of cleanup.splice(0)) close();
  fs.rmSync(root, { recursive: true, force: true });
});

function makeNode(id: string, status: GraphNode['status'] = 'completed') {
  return {
    id, title: id, prompt: 'Fixture ' + id, status, type: 'explore',
    config: { toolPermissions: 'read-only' }, position: { x: 0, y: 0 },
  };
}

function makeEdge(id: string, source: string, target: string, patch: Partial<GraphEdge> = {}): GraphEdge {
  return {
    id, source, target, edgeKind: 'context', payloadMode: 'summary', enabled: true, tokenEstimate: 0, ...patch,
  };
}

function graphFor(edge: Partial<GraphEdge> = {}, targetStatus: GraphNode['status'] = 'completed'): Graph {
  return GraphSchema.parse({
    id: 'graph', taskId: 'task', repoPath, rootGoal: 'Check edge behavior', title: 'Test graph',
    nodes: [
      { ...makeNode('source'), artifact: { summary: 'Original upstream result' } },
      makeNode('target', targetStatus),
    ],
    edges: [makeEdge('source-link', 'source', 'target', edge)],
    createdAt: 1, updatedAt: 1,
  });
}

function fixture(
  graph: Graph,
  { planFirst = false, onTurn, worktrees }: {
    planFirst?: boolean;
    onTurn?: (count: number) => Promise<void>;
    worktrees?: WorktreeManager;
  } = {},
) {
  vi.stubEnv('ORKEVA_DATA_DIR', path.join(root, 'db'));
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  cleanup.push(() => db.close());
  const graphs = new SqliteGraphRepository(db);
  const projects = new SqliteProjectRepository(db);
  const tasks = new SqliteTaskRepository(db);
  projects.save(ProjectSchema.parse({ id: 'project', name: 'Test project', repoPath, createdAt: 1, updatedAt: 1 }));
  tasks.save(TaskSummarySchema.parse({
    id: graph.taskId, projectId: 'project', title: 'Test task', status: graph.status, createdAt: 1, updatedAt: 1,
  }));
  graphs.saveGraph(graph);

  const events: WsServerEvent[] = [];
  const bus = { emit: (event: WsServerEvent) => { events.push(structuredClone(event)); } };
  let turnCount = 0;
  const calls = vi.fn(async () => {
    const count = ++turnCount;
    await onTurn?.(count);
    return { text: 'Synthetic output ' + count, toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
  });
  const model = {
    resolveTarget: () => ({ provider: { id: 'fixture' }, model: { id: 'fixture', limit: {} } }),
    streamTurn: calls,
  } as unknown as MultiProtocolLlmClient;
  const settings = () => AppSettingsSchema.parse({
    canvas: { executionMode: planFirst ? 'plan_first' : 'autopilot' },
    guardrails: { autoGitCheckpoint: false },
  });
  const runner = new NodeRunner(model, new ToolRegistry(), bus, undefined, undefined, worktrees);
  const scheduler = new WaveScheduler(runner, graphs, tasks, bus, settings, projects);
  const service = new GraphService(graphs, tasks, bus, scheduler, settings, worktrees, undefined, projects);
  const projectService = { getProject: (id: string) => projects.getById(id) } as unknown as ProjectService;
  const taskService = new TaskService(tasks, graphs, projectService, service, bus);
  const app = createTaskRoutes(taskService, {} as ChatOrchestratorService, service);
  const request = (route = '', method = 'POST', body: object = {}) => app.request('/task' + (route ? '/' + route : ''), {
    method, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  const detail = async () => {
    const response = await request('', 'GET');
    expect(response.status).toBe(200);
    return TaskDetailResponseSchema.parse(await response.json());
  };
  const revision = async () => reviewedRevision((await detail()).graph!);
  const settled = () => vi.waitFor(() => expect(scheduler.hasActiveWave('task')).toBe(false));
  return { request, detail, revision, settled, events, service, calls };
}

describe('effective graph edges', () => {
  it.each([
    { edgeKind: 'context', enabled: false, effective: false },
    { edgeKind: 'derives', enabled: true, effective: false },
    { edgeKind: 'derives', enabled: false, effective: false },
    { edgeKind: 'context', enabled: true, effective: true },
    { edgeKind: 'produces', enabled: true, effective: true },
    { edgeKind: 'feedback', enabled: true, effective: true },
  ] as const)('uses $edgeKind enabled=$enabled consistently in context and dependent reruns', async ({ edgeKind, enabled, effective }) => {
    const app = fixture(graphFor({ edgeKind, enabled }));
    const before = await app.detail();
    const compiled = compileNodeContext(before.graph!, 'target', before.runs);
    const highlight = getUpstreamContextChain(before.graph!.edges, 'target');
    const upstream = effective ? ['source'] : [];
    expect((await app.request('nodes/source/rerun')).status).toBe(200);
    await app.settled();
    const after = await app.detail();
    expect({
      calls: app.calls.mock.calls.length,
      upstream: compiled.slices.map((slice) => slice.sourceNodeId),
      highlights: [...highlight.directSourceIds],
      targetOutput: after.graph!.nodes[1]!.artifact?.summary,
      pulsed: app.events.some((event) => event.type === 'edge.pulse' && event.edgeId === 'source-link'),
    }).toEqual({
      calls: effective ? 2 : 1,
      upstream,
      highlights: upstream,
      targetOutput: effective ? 'Synthetic output 2' : undefined,
      pulsed: effective,
    });
  });

  it('keeps legacy missing enabled equivalent to true for approval and execution', async () => {
    const graph = graphFor({}, 'pending');
    const digest = reviewedRevision(graph);
    Reflect.deleteProperty(graph.edges[0]!, 'enabled');
    expect(reviewedRevision(graph)).toBe(digest);

    const app = fixture(graph, { planFirst: true });
    expect((await app.request('graph/run', 'POST', { reviewedRevision: digest })).status).toBe(200);
    await app.settled();
    const result = await app.detail();
    expect(app.calls).toHaveBeenCalledOnce();
    expect(compileNodeContext(result.graph!, 'target', result.runs).slices.map((slice) => slice.sourceNodeId)).toEqual(['source']);
  });

  it('edits and deletes ignored edges, and edits the source without staling independent completed nodes', async () => {
    const graph = graphFor({ enabled: false });
    graph.nodes.push({ ...graph.nodes[1]!, id: 'fork', title: 'Fork' });
    graph.edges.push(makeEdge('lineage', 'source', 'fork', { edgeKind: 'derives' }));
    const app = fixture(graph);

    expect((await app.request('edges/source-link', 'PATCH', { payloadMode: 'diff' })).status).toBe(200);
    expect((await app.request('nodes/source', 'PATCH', { prompt: 'Changed upstream input' })).status).toBe(200);
    expect((await app.detail()).graph!.nodes.map((node) => node.status)).toEqual(['stale', 'completed', 'completed']);
    expect((await app.request('edges/source-link', 'DELETE')).status).toBe(200);
    const after = await app.detail();
    expect(after.graph!.nodes[1]!.status).toBe('completed');
    expect(after.runs).toEqual({});
    expect(app.calls).not.toHaveBeenCalled();
  });

  it('keeps the approval already seen when only an ignored connection changes', async () => {
    const app = fixture(graphFor({ enabled: false }, 'pending'), { planFirst: true });
    const original = await app.revision();
    expect((await app.request('edges/source-link', 'PATCH', { edgeKind: 'derives', enabled: true, payloadMode: 'full', label: 'Visual note' })).status).toBe(200);
    expect(await app.revision()).toBe(original);
    expect((await app.request('graph/run', 'POST', { reviewedRevision: original })).status).toBe(200);
    await app.settled();

    expect(app.calls).toHaveBeenCalledOnce();
    const { graph, runs } = await app.detail();
    expect(compileNodeContext(graph!, 'target', runs).slices).toEqual([]);
    expect(app.events.some((event) => event.type === 'edge.pulse')).toBe(false);
    expect(graph!.edges[0]).toMatchObject({ tokenEstimate: 0 });
    expect(graph!.edges[0]!.preview).toBeUndefined();
  });

  it('accepts the originally reviewed revision after an effective edge is relabelled', async () => {
    const app = fixture(graphFor({ label: 'Original label' }, 'pending'), { planFirst: true });
    const prior = await app.revision();
    expect((await app.request('edges/source-link', 'PATCH', { label: 'New display label' })).status).toBe(200);
    const renamed = await app.detail();
    expect(renamed.graph!.edges[0]!.label).toBe('New display label');
    expect(renamed.graph!.nodes[1]!.status).toBe('pending');
    expect(renamed.runs).toEqual({});
    expect(reviewedRevision(renamed.graph!)).toBe(prior);
    expect((await app.request('graph/run', 'POST', { reviewedRevision: prior })).status).toBe(200);
    await app.settled();

    expect(app.calls).toHaveBeenCalledOnce();
    expect((await app.detail()).graph!.status).toBe('completed');
  });

  it.each(['source', 'target'] as const)('keeps the active input %s identity in the review revision', (endpoint) => {
    const graph = graphFor();
    graph.nodes.push({ ...graph.nodes[0]!, id: 'alternative', title: 'Alternative' });
    const prior = reviewedRevision(graph);
    graph.edges[0]![endpoint] = 'alternative';
    expect(reviewedRevision(graph)).not.toBe(prior);
  });

  it.each([
    { description: 'enable', before: { enabled: false }, patch: { enabled: true }, effective: true },
    { description: 'disable', before: {}, patch: { enabled: false }, effective: false },
    { description: 'new payload', before: {}, patch: { payloadMode: 'diff' }, effective: true },
    { description: 'new kind', before: {}, patch: { edgeKind: 'feedback' }, effective: true },
    { description: 'derives becomes context', before: { edgeKind: 'derives' }, patch: { edgeKind: 'context' }, effective: true },
    { description: 'remove input', before: {}, patch: null, effective: false },
  ] as const)('requires a new actual approval for $description', async ({ before, patch, effective }) => {
    const app = fixture(graphFor(before), { planFirst: true });
    const prior = await app.revision();
    expect((await app.request('edges/source-link', patch ? 'PATCH' : 'DELETE', patch ?? {})).status).toBe(200);
    const changed = await app.detail();
    const digest = reviewedRevision(changed.graph!);
    expect(digest).not.toBe(prior);
    expect(changed.graph!.nodes[1]!.status).toBe('stale');
    expect(Object.values(changed.runs).find((run) => run.nodeId === 'target')?.compiledContext.slices).toHaveLength(effective ? 1 : 0);
    if (patch && 'enabled' in patch && !patch.enabled) {
      expect((await app.request('edges/source-link', 'PATCH', { payloadMode: 'full', label: 'Disabled note' })).status).toBe(200);
      expect(await app.revision()).toBe(digest);
    }
    expect((await app.request('graph/run', 'POST', { reviewedRevision: prior })).status).toBe(409);
    expect(app.calls).not.toHaveBeenCalled();
    expect((await app.request('graph/run', 'POST', { reviewedRevision: digest })).status).toBe(200);
    await app.settled();
    expect(app.calls).toHaveBeenCalledOnce();
  });

  it.each([
    { change: 'adding a visual link', route: 'edges', method: 'POST', body: { source: 'note', target: 'target', edgeKind: 'derives' }, keep: true },
    { change: 'renaming an active edge', route: 'edges/source-link', method: 'PATCH', body: { label: 'Display only' }, keep: true },
    { change: 'changing an active payload', route: 'edges/source-link', method: 'PATCH', body: { payloadMode: 'diff' }, keep: false },
    { change: 'changing an active edge kind', route: 'edges/source-link', method: 'PATCH', body: { edgeKind: 'feedback' }, keep: false },
    { change: 'disabling an active edge', route: 'edges/source-link', method: 'PATCH', body: { enabled: false }, keep: false },
    { change: 'enabling an additional input', route: 'edges/optional', method: 'PATCH', body: { enabled: true }, keep: false },
  ] as const)('applies the active review boundary when $change', async ({ route, method, body, keep }) => {
    const graph = graphFor({}, 'pending');
    graph.nodes[0]!.status = 'pending';
    graph.nodes.push({ ...graph.nodes[1]!, id: 'note', type: 'artifact', nodeKind: 'artifact', status: 'completed' });
    if (route === 'edges/optional') graph.edges.push(makeEdge('optional', 'note', 'target', { enabled: false }));

    let release!: () => void;
    const firstTurn = new Promise<void>((resolve) => { release = resolve; });
    const app = fixture(graph, { planFirst: true, onTurn: async (count) => { if (count === 1) await firstTurn; } });

    try {
      expect((await app.request('graph/run', 'POST', { reviewedRevision: await app.revision() })).status).toBe(200);
      await vi.waitFor(() => expect(app.calls).toHaveBeenCalledOnce());
      const changed = await app.request(route, method, body);
      expect(changed.status).toBe(method === 'POST' ? 201 : 200);
    } finally {
      release();
      await app.settled();
    }
    expect(app.calls).toHaveBeenCalledTimes(keep ? 2 : 1);
    const after = await app.detail();
    expect(after.graph!.status).toBe(keep ? 'completed' : 'paused');
    if (!keep) {
      expect(after.graph!.nodes[1]!.status).toBe('pending');
      expect((await app.request('graph/resume')).status).toBe(409);
      expect((await app.request('graph/resume', 'POST', { reviewedRevision: await app.revision() })).status).toBe(200);
      await app.settled();
      expect((await app.detail()).graph!.status).toBe('completed');
    }
  });

  it.each([
    { edgeKind: 'feedback', payloadMode: 'summary', mayRun: true },
    { edgeKind: 'context', payloadMode: 'error', mayRun: true },
    { edgeKind: 'context', payloadMode: 'summary', mayRun: false },
  ] as const)('preserves failure dependency behavior for $edgeKind/$payloadMode', async ({ edgeKind, payloadMode, mayRun }) => {
    const graph = graphFor({ edgeKind, payloadMode }, 'pending');
    graph.nodes[0]!.status = 'failed';
    const app = fixture(graph);
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    expect(app.calls).toHaveBeenCalledTimes(mayRun ? 1 : 0);
    expect((await app.detail()).graph!.nodes[1]!.status).toBe(mayRun ? 'completed' : 'pending');
  });

  it.each([
    { incoming: { enabled: false }, outgoing: {}, bridges: false },
    { incoming: {}, outgoing: { edgeKind: 'derives' }, bridges: false },
    { incoming: {}, outgoing: {}, bridges: true },
  ] as const)('deleting with bypass rewires only effective edges (bridges=$bridges)', async ({ incoming, outgoing, bridges }) => {
    const graph = graphFor();
    graph.nodes.push({ ...graph.nodes[1]!, id: 'middle', title: 'Middle' });
    graph.edges = [
      makeEdge('incoming', 'source', 'middle', incoming),
      makeEdge('outgoing', 'middle', 'target', outgoing),
    ];
    const app = fixture(graph);
    expect(await app.service.deleteNode('task', 'middle', { rewireBypass: true })).toEqual({ ok: true });
    const { graph: after } = await app.detail();
    expect(after!.edges.map((edge) => [edge.source, edge.target])).toEqual(bridges ? [['source', 'target']] : []);
    expect(app.calls).not.toHaveBeenCalled();
  });

  it.each([true, false])('preserves fork isolation, only exposing inherited context when enabled=%s', async (enabled) => {
    const graph = graphFor({ enabled });
    const forkPath = path.join(root, 'synthetic-worktree');
    fs.mkdirSync(forkPath);
    const createWorktree = vi.fn(async () => ({ worktreePath: forkPath }));
    const app = fixture(graph, { planFirst: true, worktrees: { createWorktree } as unknown as WorktreeManager });
    const response = await app.request('nodes/target/fork');
    expect(response.status).toBe(201);
    const { node } = await response.json() as { node: GraphNode };
    const after = await app.detail();
    const incoming = after.graph!.edges.filter((edge) => edge.target === node.id);

    expect(createWorktree).toHaveBeenCalledOnce();
    expect(node.meta?.worktreePath).toBe(forkPath);
    expect(incoming.find((edge) => edge.edgeKind === 'derives')).toMatchObject({ tokenEstimate: 0 });
    expect(incoming.find((edge) => edge.source === 'source')?.enabled).toBe(enabled);
    if (!enabled) expect(incoming.find((edge) => edge.source === 'source')?.preview).toBeUndefined();
    expect(compileNodeContext(after.graph!, node.id, after.runs).slices.map((slice) => slice.sourceNodeId)).toEqual(enabled ? ['source'] : []);
    expect(app.calls).not.toHaveBeenCalled();
  });
});
