import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { compileNodeContext, ToolRegistry } from '@orkeva/core';
import {
  AppSettingsSchema, ArtifactSchema, GraphSchema, ProjectSchema, TaskDetailResponseSchema, TaskSummarySchema, WsServerEventSchema,
  type Graph, type GraphNode, type Run, type WsServerEvent,
} from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import { readFileTool } from '../infrastructure/tools/read-search-tools.js';
import { reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';

let directory: string;
let repoPath: string;
const connections: Array<() => void> = [];

beforeEach(() => {
  directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-run-snapshots-')));
  repoPath = path.join(directory, 'repo');
  fs.mkdirSync(repoPath);
});

afterEach(() => {
  for (const close of connections.splice(0)) close();
  fs.rmSync(directory, { recursive: true, force: true });
});

function open() {
  vi.stubEnv('ORKEVA_DATA_DIR', path.join(directory, 'data'));
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  let alreadyClosed = false;
  const close = () => {
    if (alreadyClosed) return;
    alreadyClosed = true;
    db.close();
  };
  connections.push(close);
  return {
    close,
    graphs: new SqliteGraphRepository(db),
    projects: new SqliteProjectRepository(db),
    tasks: new SqliteTaskRepository(db),
  };
}

function seed(
  conn: ReturnType<typeof open>,
  { taskId = 'task', graphId = 'graph', upstream = 'Original upstream result', status = 'pending' }: {
    taskId?: string; graphId?: string; upstream?: string; status?: GraphNode['status'];
  } = {},
) {
  const position = { x: 0, y: 0 };
  const config = { toolPermissions: 'read-only' };
  const graph = GraphSchema.parse({
    id: graphId, taskId, repoPath, rootGoal: 'Check initial inputs', title: 'Fixture',
    nodes: [
      { id: 'source', title: 'Source', type: 'explore', prompt: 'Source', status: 'completed', artifact: { summary: upstream }, position, config },
      { id: 'target', title: 'Target', type: 'review', prompt: 'Target', status, position, config },
    ],
    edges: [{ id: 'source-link', source: 'source', target: 'target', payloadMode: 'summary' }],
    createdAt: 1, updatedAt: 1,
  });
  conn.projects.save(ProjectSchema.parse({ id: 'project', name: 'Test project', repoPath, createdAt: 1, updatedAt: 1 }));
  conn.tasks.save(TaskSummarySchema.parse({
    id: taskId, projectId: 'project', title: 'Test task', status: 'idle', createdAt: 1, updatedAt: 1,
  }));
  conn.graphs.saveGraph(graph);
  return graph;
}

function appFor(
  conn: ReturnType<typeof open>,
  {
    taskId = 'task', onTurn, planFirst = false, tools = new ToolRegistry(), firstTool,
  }: {
    taskId?: string; onTurn?: () => Promise<void>; planFirst?: boolean; tools?: ToolRegistry;
    firstTool?: { id: string; name: string; argumentsJson: string };
  } = {},
) {
  const events: WsServerEvent[] = [];
  const bus = { emit: (event: WsServerEvent) => { events.push(structuredClone(event)); } };
  let turnCount = 0;
  const turns = vi.fn(async (_request: Parameters<MultiProtocolLlmClient['streamTurn']>[0]) => {
    const count = ++turnCount;
    await onTurn?.();
    return { text: 'Synthetic output ' + count, toolCalls: count === 1 && firstTool ? [firstTool] : [],
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 } };
  });
  const images = vi.fn(async (_request: Parameters<MultiProtocolLlmClient['generateImage']>[0]) => ({
    buffer: Buffer.from('Synthetic image'), mimeType: 'image/png',
  }));
  const model = {
    resolveTarget: (ref?: string) => ({
      provider: { id: 'fixture' },
      model: { id: 'snapshot-model', limit: {},
        modalities: { input: ['text'], output: ref === 'fixture/image' ? ['image'] : ['text'] },
      },
    }),
    streamTurn: turns,
    generateImage: images,
  } as unknown as MultiProtocolLlmClient;
  const settings = () => AppSettingsSchema.parse({
    canvas: { executionMode: planFirst ? 'plan_first' : 'autopilot' },
    guardrails: { autoGitCheckpoint: false },
  });
  const scheduler = new WaveScheduler(new NodeRunner(model, tools, bus), conn.graphs, conn.tasks, bus, settings, conn.projects);
  const service = new GraphService(conn.graphs, conn.tasks, bus, scheduler, settings, undefined, undefined, conn.projects);
  const projectService = { getProject: (id: string) => conn.projects.getById(id) } as unknown as ProjectService;
  const taskService = new TaskService(conn.tasks, conn.graphs, projectService, service, bus);
  const routes = createTaskRoutes(taskService, {} as ChatOrchestratorService, service);
  const request = (route = '', method = 'POST', body: object = {}) => routes.request('/' + taskId + (route ? '/' + route : ''), {
    method, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  const detail = async () => {
    const response = await request('', 'GET');
    expect(response.status).toBe(200);
    return TaskDetailResponseSchema.parse(await response.json());
  };
  const settled = () => vi.waitFor(() => expect(scheduler.hasActiveWave(taskId)).toBe(false));
  return { request, detail, settled, events, turns, images };
}

function preview(runs: Record<string, Run>) {
  return Object.values(runs).find((run) => run.id.startsWith('run_preview_') && run.nodeId === 'target');
}

function initialRun(graph: Graph, id = 'fixture-run'): Run {
  return {
    id, nodeId: 'target', status: 'running', compiledContext: compileNodeContext(graph, 'target'),
    steps: [], output: '', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, startedAt: 1,
  };
}

describe('immutable recorded run inputs', () => {
  it('records the local image adapter projection without asserting a final provider payload', async () => {
    const conn = open();
    const graph = seed(conn, { upstream: 'b'.repeat(1290) + ' Synthetic tail should not be sent here.' });
    graph.nodes[1]!.type = 'image_gen';
    graph.nodes[1]!.config.model = 'fixture/image';
    conn.graphs.saveGraph(graph);
    const app = appFor(conn);
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    expect(app.turns).not.toHaveBeenCalled();
    expect(app.images).toHaveBeenCalledOnce();
    const actualPrompt = app.images.mock.calls[0]?.[0].prompt;
    expect(actualPrompt).toBe('Target\n\nContext:\n' + 'b'.repeat(1200));
    const detail = await app.detail();
    const attempt = detail.runs[detail.graph!.nodes[1]!.latestRunId!]!;
    expect(attempt.inputManifest?.handoffs).toEqual([{
      turn: 1, adapter: 'image', adapterReturned: true, roleInstruction: false,
      projectInstructions: false, taskGoal: false, edgeFormat: '1200-character-prefix',
      imageTextCoverage: [{ edgeId: 'source-link', coverage: 'prefix' }],
    }]);
    expect(attempt.inputManifest?.sent).toBe('not-instrumented');
  });

  it('records actual built-in batch results with no duplicate paths or body', async () => {
    const conn = open();
    seed(conn);
    fs.writeFileSync(path.join(repoPath, 'menu.txt'), 'Soup\nSynthetic fixture salad\nTea');
    fs.writeFileSync(path.join(repoPath, 'opaque.dat'), Buffer.from([0, 2, 3]));
    const tools = new ToolRegistry();
    tools.register(readFileTool);
    const app = appFor(conn, { tools, firstTool: {
      id: 'read-items', name: 'read_file', argumentsJson: JSON.stringify({
        files: [
          { path: 'menu.txt', startLine: 2, endLine: 2 },
          { path: 'opaque.dat' },
          { path: 'not-present.txt' },
        ],
      }),
    } });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const attempt = detail.runs[detail.graph!.nodes[1]!.latestRunId!]!;
    const receipt = attempt.inputManifest?.observations[0]?.readFile;
    expect(receipt).toEqual({
      outcome: 'returned-items',
      resourceVersion: 'not-recorded',
      items: [
        { item: 1, outcome: 'text', range: { startLine: 2, endLine: 2, partial: true } },
        { item: 2, outcome: 'binary-omitted' },
        { item: 3, outcome: 'error' },
      ],
    });
    expect(JSON.stringify(attempt.inputManifest)).not.toMatch(/menu[.]txt|opaque[.]dat|not-present[.]txt|Synthetic fixture salad/);
    expect(app.turns.mock.calls[1]?.[0].messages.find((message) => message.role === 'tool')?.content)
      .toContain('Synthetic fixture salad');
    expect(attempt.inputManifest?.sent).toBe('not-instrumented');
  });

  it('does not treat a returned file batch as successes when each read failed', async () => {
    const conn = open();
    seed(conn);
    const tools = new ToolRegistry();
    tools.register(readFileTool);
    const app = appFor(conn, { tools, firstTool: {
      id: 'all-missing', name: 'read_file', argumentsJson: JSON.stringify({
        files: [{ path: 'empty-menu.txt' }, { path: 'empty-drinks.txt' }],
      }),
    } });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const attempt = detail.runs[detail.graph!.nodes[1]!.latestRunId!]!;
    expect(attempt.inputManifest?.observations).toMatchObject([{
      result: 'ok',
      readFile: {
        outcome: 'returned-items',
        items: [{ item: 1, outcome: 'error' }, { item: 2, outcome: 'error' }],
      },
    }]);
    expect(JSON.stringify(attempt.inputManifest)).not.toMatch(/empty-menu|empty-drinks/);
  });

  it('records a real fixture tool message by step identity, not by copying arguments or result', async () => {
    const conn = open();
    seed(conn);
    const tools = new ToolRegistry();
    tools.register({
      name: 'fixture_read', category: 'search', permission: 'read',
      description: 'Synthetic menu reference', descriptionZh: '合成菜单参考',
      inputSchema: z.object({ query: z.string() }), summarizeArgs: () => 'An ordinary read',
      execute: async () => ({ data: { example: 'synthetic answer' }, preview: 'Synthetic menu' }),
    });
    const app = appFor(conn, {
      tools, firstTool: { id: 'call-a', name: 'fixture_read', argumentsJson: '{"query":"synthetic query"}' },
    });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const run = detail.runs[detail.graph!.nodes[1]!.latestRunId!]!;
    expect(app.turns).toHaveBeenCalledTimes(2);
    expect(run.inputManifest?.observations).toEqual([{
      stepId: 'step_call-a', stepIndex: expect.any(Number), recordedAfterTurn: 1, result: 'ok', truncatedBeforeAppend: false,
    }]);
    expect(run.inputManifest?.sent).toBe('not-instrumented');
    expect(JSON.stringify(run.inputManifest)).not.toMatch(/synthetic (query|answer)/);
  });


  it('reopens independent preview input for identical node IDs in different real tasks', async () => {
    const conn = open();
    seed(conn);
    seed(conn, { graphId: 'second-graph', taskId: 'second-task', upstream: 'Second source' });
    const first = appFor(conn);
    const second = appFor(conn, { taskId: 'second-task' });

    expect((await first.request('edges/source-link', 'PATCH', { payloadMode: 'diff' })).status).toBe(200);
    expect((await second.request('edges/source-link', 'PATCH', { payloadMode: 'full' })).status).toBe(200);
    conn.close();

    const restored = open();
    const firstPreview = preview(restored.graphs.listRuns('graph'));
    const secondPreview = preview(restored.graphs.listRuns('second-graph'));
    expect(firstPreview?.compiledContext.slices[0]).toMatchObject({ mode: 'diff', content: expect.stringContaining('Original upstream result') });
    expect(secondPreview?.compiledContext.slices[0]).toMatchObject({ mode: 'full', content: expect.stringContaining('Second source') });
    expect(firstPreview!.id).not.toBe(secondPreview!.id);
  });

  it.each([
    { change: 'delete', method: 'DELETE', body: {}, expectedModes: [] },
    { change: 'disable', method: 'PATCH', body: { enabled: false }, expectedModes: [] },
    { change: 'change payload mode', method: 'PATCH', body: { payloadMode: 'diff' }, expectedModes: ['diff'] },
  ])('keeps the previous actual run through $change and a later new execution', async ({ method, body, expectedModes }) => {
    const conn = open();
    seed(conn);
    const app = appFor(conn);
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const before = await app.detail();
    const originalId = before.graph!.nodes[1]!.latestRunId!;
    const original = before.runs[originalId]!;
    expect(original).toMatchObject({
      status: 'completed', modelUsed: 'fixture/snapshot-model', output: expect.stringContaining('Synthetic output'),
    });
    expect(original.compiledContext.slices[0]!.content).toContain('Original upstream result');
    expect(original.inputManifest).toMatchObject({
      version: 1,
      resolved: [{ edgeId: 'source-link', projection: 'summary', compiler: 'included' }],
      handoffs: [{ turn: 1, adapter: 'text', adapterReturned: true, taskGoal: true, edgeFormat: 'xml' }],
      sent: 'not-instrumented',
      observations: [],
    });
    expect(JSON.stringify(original.inputManifest)).not.toContain('Original upstream result');
    const finalEvent = app.events.find((event) =>
      event.type === 'node.state' && event.run?.id === originalId && event.status === 'completed',
    );
    const decoded = WsServerEventSchema.parse(finalEvent);
    expect(decoded.type === 'node.state' ? decoded.run?.inputManifest : undefined).toEqual(original.inputManifest);

    const eventIndex = app.events.length;
    expect((await app.request('edges/source-link', method, body)).status).toBe(200);
    const after = await app.detail();
    expect(after.graph!.nodes[1]!.latestRunId).toBe(originalId);
    expect(after.runs[originalId]).toEqual(original);
    expect(conn.graphs.listRuns('graph')[originalId]).toEqual(original);
    expect(preview(after.runs)).toMatchObject({
      status: 'pending', output: '', steps: [], usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    });
    expect(preview(after.runs)?.artifact).toBeUndefined();
    expect(preview(after.runs)?.inputManifest).toBeUndefined();
    expect(preview(after.runs)?.modelUsed).toBeUndefined();
    expect(preview(after.runs)?.compiledContext.slices.map((slice) => slice.mode)).toEqual(expectedModes);
    const patchedRuns = app.events.slice(eventIndex).flatMap((event) =>
      event.type === 'graph.patched' ? (event.upsertRuns ?? []).map((run) => run.id) : [],
    );
    expect(patchedRuns).toContain(preview(after.runs)!.id);
    expect(patchedRuns).not.toContain(originalId);

    expect((await app.request('nodes/target/rerun')).status).toBe(200);
    await app.settled();
    expect(app.turns).toHaveBeenCalledTimes(2);
    conn.close();

    const restored = open();
    const saved = restored.graphs.listRuns('graph');
    const newId = restored.graphs.getByTaskId('task')!.nodes[1]!.latestRunId!;
    expect(newId).not.toBe(originalId);
    expect(saved[originalId]).toEqual(original);
    expect(saved[newId]!.compiledContext.slices.map((slice) => slice.mode)).toEqual(expectedModes);
  });

  it('allows ongoing/final writes without rewriting the initially persisted input', () => {
    const conn = open();
    const graph = seed(conn);
    const original = initialRun(graph);
    conn.graphs.saveRun(graph.id, original);
    const wrongInput = { ...original.compiledContext, slices: [], totalTokens: 0 };
    conn.graphs.saveRun(graph.id, { ...original, compiledContext: wrongInput, status: 'waiting_guard' });
    const intermediate = conn.graphs.listRuns(graph.id)[original.id]!;
    expect(intermediate.status).toBe('waiting_guard');
    expect(intermediate.compiledContext).toEqual(original.compiledContext);
    expect(intermediate.inputManifest).toBeUndefined();

    const artifact = ArtifactSchema.parse({ summary: 'Final artifact' });
    conn.graphs.saveRun(graph.id, {
      ...intermediate, compiledContext: wrongInput, status: 'completed', endedAt: 9,
      output: 'Final output', artifact, modelUsed: 'fixture/snapshot-model',
    });
    const final = conn.graphs.listRuns(graph.id)[original.id]!;
    expect(final).toMatchObject({
      status: 'completed', output: 'Final output', artifact, endedAt: 9, modelUsed: 'fixture/snapshot-model',
    });
    expect(final.compiledContext).toEqual(original.compiledContext);
    conn.graphs.saveRun(graph.id, { ...final, compiledContext: wrongInput, artifact: undefined, output: 'Unintended later write' });
    conn.close();

    expect(open().graphs.listRuns(graph.id)[original.id]).toEqual(final);
  });

  it('protects the input of a real active run while edits emit a separate draft preview', async () => {
    const conn = open();
    seed(conn);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const app = appFor(conn, { onTurn: () => gate });
    let actual: Run | undefined;

    try {
      expect((await app.request('graph/run')).status).toBe(200);
      await vi.waitFor(() => expect(app.turns).toHaveBeenCalledOnce());
      const before = await app.detail();
      actual = before.runs[before.graph!.nodes[1]!.latestRunId!];
      expect(actual?.status).toBe('running');
      const dispatchedInput = structuredClone(actual!.compiledContext);
      expect(dispatchedInput.slices).toHaveLength(1);
      expect((await app.request('edges/source-link', 'DELETE')).status).toBe(200);
      const updated = await app.detail();
      expect(updated.graph!.nodes[1]!.latestRunId).toBe(actual!.id);
      expect(updated.runs[actual!.id]!.compiledContext).toEqual(dispatchedInput);
      expect(conn.graphs.listRuns('graph')[actual!.id]!.compiledContext).toEqual(dispatchedInput);
      expect(preview(updated.runs)?.compiledContext.slices).toEqual([]);
    } finally {
      release();
      await app.settled();
    }

    const finished = conn.graphs.listRuns('graph')[actual!.id]!;
    expect(finished.status).toBe('completed');
    expect(finished.compiledContext).toEqual(actual!.compiledContext);
    expect(finished.output).toContain('Synthetic output');
  });

  it('replaces a legacy preview pointer with a scoped draft without invalidating ordinary approval flow', async () => {
    const conn = open();
    const graph = seed(conn);
    const legacy: Run = { ...initialRun(graph, 'run_preview_target'), status: 'pending' };
    graph.nodes[1]!.latestRunId = legacy.id;
    conn.graphs.saveGraph(graph);
    conn.graphs.saveRun(graph.id, legacy);
    const app = appFor(conn, { planFirst: true });

    const originalRevision = reviewedRevision((await app.detail()).graph!);
    expect((await app.request('edges/source-link', 'PATCH', { payloadMode: 'full' })).status).toBe(200);
    const changed = await app.detail();
    const scopedId = changed.graph!.nodes[1]!.latestRunId!;
    expect(scopedId).toMatch(/^run_preview_/);
    expect(scopedId).not.toBe(legacy.id);
    expect(changed.runs[legacy.id]).toEqual(legacy);
    expect(changed.runs[scopedId]!.compiledContext.slices[0]?.mode).toBe('full');
    expect((await app.request('edges/source-link', 'PATCH', { payloadMode: 'files' })).status).toBe(200);
    const refreshed = await app.detail();
    expect(refreshed.graph!.nodes[1]!.latestRunId).toBe(scopedId);
    expect(refreshed.runs[scopedId]!.compiledContext.slices[0]?.mode).toBe('files');
    expect(refreshed.runs[legacy.id]).toEqual(legacy);
    expect((await app.request('graph/run', 'POST', { reviewedRevision: originalRevision })).status).toBe(409);
    expect((await app.request('graph/run', 'POST', { reviewedRevision: reviewedRevision(refreshed.graph!) })).status).toBe(200);
    await app.settled();
    expect(app.turns).toHaveBeenCalledOnce();
    expect((await app.detail()).graph!.nodes[1]!.latestRunId).not.toMatch(/^run_preview_/);
  });
});
