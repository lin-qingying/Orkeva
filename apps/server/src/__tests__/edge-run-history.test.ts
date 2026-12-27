import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { compileNodeContext, reviewDocumentMaterialKey, ToolRegistry } from '@orkeva/core';
import {
  AppSettingsSchema, ArtifactSchema, GraphSchema, ProjectSchema, TaskDetailResponseSchema, TaskSummarySchema, WsServerEventSchema,
  type Graph, type GraphNode, type InputEdgeResolution, type Run, type WsServerEvent,
} from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import { readFileTool } from '../infrastructure/tools/read-search-tools.js';
import { reportArtifactTool } from '../infrastructure/tools/runtime-tools.js';
import { identifyReviewDocument } from '../engine/review-document-input.js';
import { reviewedRevision } from '../engine/plan-approval.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import type { CheckpointManager } from '../infrastructure/git/checkpoint-manager.js';
import type { WorktreeManager } from '../infrastructure/git/worktree-manager.js';
import { NoConfiguredModelError, type MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { createTaskRoutes } from '../routes/tasks.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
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
    db,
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
    taskId = 'task', onTurn, planFirst = false, tools = new ToolRegistry(), firstTool, secondTool, extraBody, worktrees, checkpoints, noModel,
  }: {
    taskId?: string; onTurn?: () => Promise<void>; planFirst?: boolean; tools?: ToolRegistry; extraBody?: string;
    worktrees?: WorktreeManager; checkpoints?: CheckpointManager; noModel?: boolean;
    firstTool?: { id: string; name: string; argumentsJson: string };
    secondTool?: { id: string; name: string; argumentsJson: string };
  } = {},
) {
  const events: WsServerEvent[] = [];
  const bus = { emit: (event: WsServerEvent) => { events.push(structuredClone(event)); } };
  let turnCount = 0;
  const turns = vi.fn(async (_request: Parameters<MultiProtocolLlmClient['streamTurn']>[0]) => {
    const count = ++turnCount;
    await onTurn?.();
    return { text: 'Synthetic output ' + count, toolCalls: count === 1 && firstTool ? [firstTool] : count === 2 && secondTool ? [secondTool] : [],
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 } };
  });
  const images = vi.fn(async (_request: Parameters<MultiProtocolLlmClient['generateImage']>[0]) => ({
    buffer: Buffer.from('Synthetic image'), mimeType: 'image/png',
  }));
  const model = {
    resolveTarget: (ref?: string) => {
      if (noModel) throw new NoConfiguredModelError('Fixture model is not configured');
      return {
        provider: { id: 'fixture', extraBody }, protocol: 'chat',
        model: { id: 'snapshot-model', limit: {},
          modalities: { input: ['text'], output: ref === 'fixture/image' ? ['image'] : ['text'] },
        },
      };
    },
    streamTurn: turns,
    generateImage: images,
  } as unknown as MultiProtocolLlmClient;
  const settings = () => AppSettingsSchema.parse({
    canvas: { executionMode: planFirst ? 'plan_first' : 'autopilot' },
    guardrails: { autoGitCheckpoint: false },
  });
  const scheduler = new WaveScheduler(new NodeRunner(model, tools, bus), conn.graphs, conn.tasks, bus, settings, conn.projects);
  const service = new GraphService(conn.graphs, conn.tasks, bus, scheduler, settings, worktrees, checkpoints, conn.projects);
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
  return { request, detail, settled, events, turns, images, service };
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
  it.each(['edit', 'edit-then-stop', 'stop', 'no-edit'] as const)(
    'records the approved-plan interruption only for its still-owned archived run: %s', async (action) => {
      const conn = open();
      const graph = seed(conn);
      let release!: () => void;
      const hold = new Promise<void>(resolve => { release = resolve; });
      const app = appFor(conn, { planFirst: true, onTurn: () => hold });
      const revision = reviewedRevision(graph);
      expect((await app.request('graph/run', 'POST', { reviewedRevision: revision })).status).toBe(200);
      let id = '';
      try {
        await vi.waitFor(() => expect(app.turns).toHaveBeenCalledOnce());
        id = (await app.detail()).graph!.nodes.find(n => n.id === 'target')!.latestRunId!;
        if (action.startsWith('edit')) {
          expect((await app.request('edges/source-link', 'PATCH', { enabled: false })).status).toBe(200);
        }
        if (action.includes('stop')) expect((await app.request('graph/stop')).status).toBe(200);
      } finally {
        release();
      }
      await vi.waitFor(() => expect(conn.graphs.listRuns(graph.id)[id]?.endedAt).toBeTypeOf('number'));
      await app.settled();
      const after = await app.detail();
      expect(after.runs[id]?.status).toBe(action === 'no-edit' ? 'completed' : 'stale');
      const tagged = (runs: Run[]) => runs.filter(r => r.interruptionReason === 'approved-plan-changed').map(r => r.id);
      const ids = action === 'edit' ? [id] : [];
      expect(tagged(Object.values(after.runs))).toEqual(ids);
      expect(tagged(app.events.flatMap(e => e.type === 'graph.patched'
        ? (WsServerEventSchema.parse(e) as typeof e).upsertRuns ?? [] : []))).toEqual(ids);
      if (action === 'edit') {
        expect(after.graph!.status).toBe('paused');
        expect((await app.request('graph/resume', 'POST', { reviewedRevision: revision })).status).toBe(409);
        expect(app.turns).toHaveBeenCalledOnce();
        expect((await app.request('graph/resume', 'POST', { reviewedRevision: reviewedRevision(after.graph!) })).status).toBe(200);
        await app.settled();
        expect(app.turns).toHaveBeenCalledTimes(2);
        expect((await app.detail()).runs[id]).toEqual(after.runs[id]);
      }
      conn.close();
      expect(tagged(Object.values((await appFor(open()).detail()).runs))).toEqual(ids);
    },
  );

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
    expect(attempt.artifact?.files).toEqual([]);
    expect(JSON.stringify(attempt.inputManifest)).not.toMatch(/empty-menu|empty-drinks/);
  });

  it('publishes only returned text files on an explicit files edge, not attempted paths or private read bodies', async () => {
    const conn = open();
    const graph = seed(conn);
    graph.nodes.push({ ...structuredClone(graph.nodes[1]!), id: 'consumer', title: 'Consumer' });
    graph.edges.push({ id: 'read-files', source: 'target', target: 'consumer',
      edgeKind: 'context', enabled: true, payloadMode: 'files', tokenEstimate: 0 });
    conn.graphs.saveGraph(graph);
    const privateText = 'Synthetic local tool body, not a published snippet';
    fs.writeFileSync(path.join(repoPath, 'menu.txt'), privateText);
    fs.writeFileSync(path.join(repoPath, 'empty-range.txt'), 'one line');
    fs.writeFileSync(path.join(repoPath, 'empty-file.txt'), '');
    fs.writeFileSync(path.join(repoPath, 'icon.bin'), Buffer.from([0, 7]));
    const tools = new ToolRegistry();
    tools.register(readFileTool);
    const app = appFor(conn, { tools, firstTool: {
      id: 'local-read', name: 'read_file', argumentsJson: JSON.stringify({
        path: 'unused-single.txt', files: [{ path: 'not-found.txt' }, { path: './menu.txt' },
          { path: 'icon.bin' }, { path: 'empty-range.txt', startLine: 2 }, { path: 'menu.txt' }, { path: 'empty-file.txt' }],
      }),
    } });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const saved = (id: string) => detail.runs[detail.graph!.nodes.find(n => n.id === id)!.latestRunId!]!;
    const producer = saved('target');
    const consumer = saved('consumer');
    const receipt = producer.inputManifest?.observations[0]?.readFile;
    expect(receipt?.items.map(item => item.outcome)).toEqual(['error', 'text', 'binary-omitted', 'empty-range', 'text', 'text']);
    // Existing receipt describes the numbered tool response, including for an empty file.
    expect(receipt?.items[5]).toEqual({ item: 6, outcome: 'text', range: { startLine: 1, endLine: 1, partial: false } });
    expect(app.turns.mock.calls[1]![0].messages.find(message => message.role === 'tool')?.content).toContain(privateText);
    expect(consumer.inputManifest?.resolved).toEqual([{
      edgeId: 'read-files', projection: 'files', compiler: 'included',
      autoFileReads: { producerRunId: producer.id, entries: [
        { file: 1, stepIndex: producer.inputManifest!.observations[0]!.stepIndex, item: 2 },
      ] },
    }]);
    const files = '// menu.txt [read]';
    expect(consumer.compiledContext.slices.map(slice => slice.content)).toEqual([files]);
    expect(producer.artifact?.files).toEqual([{ path: 'menu.txt', role: 'read' }]);
    const localInput = JSON.stringify(app.turns.mock.calls[2]![0].messages);
    expect(localInput).toContain(files);
    expect(localInput).not.toMatch(/unused-single|not-found|icon\.bin|empty-range|empty-file|Synthetic local tool body/);
    expect(consumer.inputManifest?.observations).toEqual([]);
    expect(consumer.inputManifest?.sent).toBe('not-instrumented');

    expect((await app.request('edges/read-files', 'DELETE')).status).toBe(200);
    expect((await app.request('nodes/consumer/rerun')).status).toBe(200);
    await app.settled();
    conn.close();
    const restored = await appFor(open()).detail();
    const next = restored.runs[restored.graph!.nodes.find(n => n.id === 'consumer')!.latestRunId!]!;
    expect(next.id).not.toBe(consumer.id);
    expect(next.compiledContext.slices).toEqual([]);
    expect(next.inputManifest?.observations).toEqual([]);
    expect(JSON.stringify(app.turns.mock.calls.at(-1)![0].messages)).not.toMatch(/menu\.txt|Synthetic local tool body/);
    expect(restored.runs[producer.id]).toEqual(producer);
    expect(restored.runs[consumer.id]).toEqual(consumer);
  });

  it('archives the exact recorded built-in item that first contributed a duplicated file-list entry', async () => {
    const conn = open();
    const graph = seed(conn);
    graph.nodes.push({ ...structuredClone(graph.nodes[1]!), id: 'consumer', title: 'Consumer' });
    graph.edges.push({ id: 'file-context', source: 'target', target: 'consumer',
      edgeKind: 'context', enabled: true, payloadMode: 'files', tokenEstimate: 0 });
    conn.graphs.saveGraph(graph);
    fs.writeFileSync(path.join(repoPath, 'menu.txt'), 'Soup\nSalad');
    const priceFile = 'restaurant-price-list-with-a-long-title-for-a-budget-cut.txt';
    fs.writeFileSync(path.join(repoPath, priceFile), 'Three');
    const tools = new ToolRegistry();
    tools.register(readFileTool);
    const app = appFor(conn, { tools,
      firstTool: { name: 'read_file', id: 'first-read', argumentsJson: JSON.stringify({
        files: [{ path: 'menu.txt', startLine: 5 }, { path: 'menu.txt', startLine: 1, endLine: 1 }],
      }) },
      secondTool: { name: 'read_file', id: 'second-read', argumentsJson: JSON.stringify({
        files: [{ path: './menu.txt', startLine: 2 }, { path: priceFile }],
      }) },
    });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const before = await app.detail();
    const at = (detail: typeof before, id: string) => detail.runs[detail.graph!.nodes.find(n => n.id === id)!.latestRunId!]!;
    const producer = at(before, 'target');
    const consumer = at(before, 'consumer');
    const observations = producer.inputManifest!.observations;
    expect(observations.map(o => [o.stepId, o.readFile?.items.map(i => i.outcome)]))
      .toEqual([['step_first-read', ['empty-range', 'text']], ['step_second-read', ['text', 'text']]]);
    const entries = [
      { file: 1, stepIndex: observations[0]!.stepIndex, item: 2 },
      { file: 2, stepIndex: observations[1]!.stepIndex, item: 2 },
    ];
    expect(producer.autoFileReadOrigins).toEqual(entries);
    expect(consumer.inputManifest?.resolved).toEqual([{
      edgeId: 'file-context', projection: 'files', compiler: 'included',
      autoFileReads: { producerRunId: producer.id, entries },
    }]);
    const localInput = JSON.stringify(app.turns.mock.calls[3]![0].messages);
    expect(localInput).toContain('// menu.txt [read]');
    expect(localInput).toContain(`// ${priceFile} [read]`);
    expect(localInput).not.toMatch(/stepIndex|producerRunId|first-read|second-read|Soup|Salad|Three/);
    expect(localInput).not.toContain(producer.id);
    expect(consumer.inputManifest?.sent).toBe('not-instrumented');
    const event = app.events.find(e => e.type === 'node.state' && e.status === 'completed' && e.runId === consumer.id);
    const decoded = WsServerEventSchema.parse(event);
    expect(decoded.type === 'node.state' && decoded.run?.inputManifest?.resolved).toEqual(consumer.inputManifest?.resolved);

    // A separate task-chat model sees the established snapshot and explicit
    // inspection response, not execution records or the new source references.
    const chatInputs: string[] = [];
    const chatClient = {
      resolveTarget: () => ({
        provider: { id: 'fixture' }, model: { id: 'mock', modalities: { input: ['text'] }, capabilities: {} },
      }),
      streamTurn: async ({ messages }: Parameters<MultiProtocolLlmClient['streamTurn']>[0]) => {
        chatInputs.push(JSON.stringify(messages));
        return { text: '', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          toolCalls: chatInputs.length === 1 ? [{
            id: 'inspection', name: 'inspect_node_artifact', argumentsJson: '{"nodeId":"target"}',
          }] : [] };
      },
    } as unknown as MultiProtocolLlmClient;
    const chat = new ChatOrchestratorService(
      conn.tasks, app.service, chatClient, { emit: vi.fn() }, undefined, new ToolRegistry(),
      { listPublic: () => [] } as unknown as LocalProviderStore, () => AppSettingsSchema.parse({}),
    );
    await chat.sendMessage('task', { content: 'Please inspect the output.', attachments: [] });
    expect(chatInputs).toHaveLength(2);
    expect(chatInputs[1]).toContain('menu.txt');
    for (const prompt of chatInputs) {
      expect(prompt).not.toMatch(/autoFileReadOrigins|autoFileReads|stepIndex|first-read|second-read|Soup|Salad|Three/);
      expect(prompt).not.toContain(producer.id);
    }

    // Bounded projections and an unavailable or inconsistent source may still
    // compile their old graph material, but cannot invent a read citation.
    const scenario = (graph = structuredClone(before.graph!), runs = structuredClone(before.runs)) => {
      const resolutions: InputEdgeResolution[] = [];
      const compiled = compileNodeContext(graph, 'consumer', runs, value => resolutions.push(value));
      return { compiled, resolutions };
    };
    for (const [budget, state] of [[1, 'budget-omitted'], [11, 'budget-truncated']] as const) {
      const bounded = structuredClone(before.graph!);
      bounded.nodes.find(n => n.id === 'consumer')!.config.budgetTokens = budget;
      expect(scenario(bounded).resolutions).toEqual([{ edgeId: 'file-context', projection: 'files', compiler: state }]);
    }
    for (const change of [
      (copy: Run) => { delete copy.autoFileReadOrigins; },
      (copy: Run) => { copy.status = 'failed'; },
      (copy: Run) => { copy.nodeId = 'other'; },
      (copy: Run) => { copy.artifact!.files.reverse(); },
      (copy: Run) => { copy.inputManifest!.observations[0]!.readFile!.items[1]!.outcome = 'error'; },
      (copy: Run) => { copy.inputManifest!.observations[0]!.readFile!.items.reverse(); },
    ]) {
      const inconsistent = structuredClone(before.runs);
      change(inconsistent[producer.id]!);
      const result = scenario(undefined, inconsistent);
      expect(result.compiled.slices).toEqual(consumer.compiledContext.slices);
      expect(result.resolutions).toEqual([{ edgeId: 'file-context', projection: 'files', compiler: 'included' }]);
    }

    // Repeated source execution has no tool observation, even if the old attempt is still saved.
    expect((await app.request('nodes/target/rerun')).status).toBe(200);
    await app.settled();
    expect((await app.request('nodes/consumer/rerun')).status).toBe(200);
    await app.settled();
    conn.close();
    const restored = await appFor(open()).detail();
    expect(at(restored, 'target').id).not.toBe(producer.id);
    expect(at(restored, 'target').autoFileReadOrigins).toBeUndefined();
    expect(at(restored, 'consumer').inputManifest?.resolved.every(r => r.autoFileReads === undefined)).toBe(true);
    expect(restored.runs[producer.id]).toEqual(producer);
    expect(restored.runs[consumer.id]).toEqual(consumer);
  });

  it.each([undefined, null])('keeps the legacy files packet if a stored producer has no usable compiled context (%s)', async (compiledContext) => {
    const conn = open();
    const graph = seed(conn);
    const source = graph.nodes[0]!;
    source.latestRunId = 'old-producer';
    source.artifact!.files = [{ path: 'menu.txt', role: 'read' }];
    graph.edges[0]!.payloadMode = 'files';
    conn.graphs.saveGraph(graph);
    const legacy = { ...initialRun(graph, source.latestRunId), nodeId: source.id,
      status: 'completed', endedAt: 2, artifact: source.artifact, compiledContext };
    conn.graphs.saveRun(graph.id, legacy as unknown as Run);
    conn.close();

    const restored = open();
    const app = appFor(restored);
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const input = JSON.stringify(app.turns.mock.calls[0]?.[0].messages);
    expect(input).toContain('// menu.txt [read]');
    expect(input).not.toContain('old-producer');
    const loaded = restored.graphs.listRuns(graph.id);
    const target = restored.graphs.getByTaskId('task')!.nodes[1]!;
    expect(loaded[target.latestRunId!]?.status).toBe('completed');
    expect(loaded[target.latestRunId!]?.inputManifest?.resolved).toEqual([
      { edgeId: 'source-link', projection: 'files', compiler: 'included' },
    ]);
    expect(loaded['old-producer']?.compiledContext).toBe(compiledContext);
  });

  it('does not attribute an explicitly reported file to a read even when the same path was read', async () => {
    const conn = open();
    const graph = seed(conn);
    graph.nodes.push({ ...structuredClone(graph.nodes[1]!), id: 'consumer', title: 'Consumer' });
    graph.edges.push({ id: 'file-context', source: 'target', target: 'consumer',
      edgeKind: 'context', enabled: true, payloadMode: 'files', tokenEstimate: 0 });
    conn.graphs.saveGraph(graph);
    fs.writeFileSync(path.join(repoPath, 'menu.txt'), 'Working text');
    const tools = new ToolRegistry();
    tools.register(readFileTool).register(reportArtifactTool);
    const app = appFor(conn, { tools,
      firstTool: { name: 'read_file', id: 'local-read', argumentsJson: '{"path":"menu.txt"}' },
      secondTool: { name: 'report_artifact', id: 'report', argumentsJson: JSON.stringify({
        summary: 'Generated report', keyFiles: [{ path: 'menu.txt' }],
      }) },
    });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const loaded = await app.detail();
    const at = (id: string) => loaded.runs[loaded.graph!.nodes.find(n => n.id === id)!.latestRunId!]!;
    const producer = at('target');
    expect(producer.artifact?.summary).toBe('Generated report');
    expect(producer.artifact?.files).toEqual([{ path: 'menu.txt', role: 'read' }]);
    expect(producer.inputManifest?.observations[0]?.readFile?.items[0]?.outcome).toBe('text');
    expect(producer.autoFileReadOrigins).toBeUndefined();
    expect(at('consumer').inputManifest?.resolved).toEqual([{ edgeId: 'file-context', projection: 'files', compiler: 'included' }]);
  });

  it('keeps a requested blank line of a nonempty file as an observation, including on single-file calls', async () => {
    const conn = open();
    seed(conn);
    fs.writeFileSync(path.join(repoPath, 'menu.txt'), '\nSoup');
    const tools = new ToolRegistry();
    tools.register(readFileTool);
    const app = appFor(conn, { tools, firstTool: {
      id: 'one-line', name: 'read_file', argumentsJson: JSON.stringify({ path: 'menu.txt', files: [], startLine: 1, endLine: 1 }),
    } });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const attempt = detail.runs[detail.graph!.nodes[1]!.latestRunId!]!;
    expect(attempt.inputManifest?.observations[0]?.readFile?.items).toEqual([
      { item: 1, outcome: 'text', range: { startLine: 1, endLine: 1, partial: true } },
    ]);
    expect(attempt.artifact?.files).toEqual([{ path: 'menu.txt', role: 'read' }]);
  });

  it.skipIf(path.sep !== '/')('does not publish a normalized display path that denotes another POSIX file', async () => {
    const conn = open();
    seed(conn);
    const literalName = 'menu\\item.txt';
    fs.writeFileSync(path.join(repoPath, literalName), 'Actual local file');
    fs.mkdirSync(path.join(repoPath, 'menu'));
    fs.writeFileSync(path.join(repoPath, 'menu', 'item.txt'), 'Different local file');
    const tools = new ToolRegistry();
    tools.register(readFileTool);
    const app = appFor(conn, { tools, firstTool: {
      id: 'local-file', name: 'read_file', argumentsJson: JSON.stringify({ path: literalName }),
    } });
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const attempt = detail.runs[detail.graph!.nodes[1]!.latestRunId!]!;
    expect(attempt.inputManifest?.observations[0]?.readFile?.items[0]?.outcome).toBe('text');
    const message = app.turns.mock.calls[1]![0].messages.find(entry => entry.role === 'tool')?.content ?? '';
    expect(message).toContain('Actual local file');
    expect(message).not.toContain('Different local file');
    expect(attempt.artifact?.files).toEqual([]);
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

describe('fixed Review document route and execution', () => {
  const v1 = 'Synthetic archived document V1: keep blue headings.';
  const v2 = 'Synthetic active document V2: keep teal headings.';
  const lockRoute = 'nodes/target/review-document-input';

  function document(conn: ReturnType<typeof open>, { budgetTokens = 16000, original = v1 } = {}) {
    const graph = seed(conn);
    const src = graph.nodes[0]!;
    src.type = 'artifact';
    src.nodeKind = 'artifact';
    src.artifact = undefined;
    src.artifactEntity = { kind: 'document', activeVersion: 2, content: v2, revisions: [
      { id: 'saved-v1', version: 1, createdAt: 1, editedBy: 'user', content: original },
      { id: 'saved-v2', version: 2, createdAt: 2, editedBy: 'user', content: v2 },
    ] };
    graph.edges[0]!.payloadMode = 'full';
    graph.nodes[1]!.config.budgetTokens = budgetTokens;
    conn.graphs.saveGraph(graph);
    return graph;
  }

  function selection(graph: Graph, version = 1, expectedBindingRevision = 0) {
    const chosen = graph.nodes[0]!.artifactEntity!.revisions[version - 1]!;
    const location = { edgeId: graph.edges.find((edge) => edge.source === 'source' && edge.target === 'target')!.id, sourceNodeId: 'source',
      revisionId: chosen.id, revisionVersion: chosen.version };
    const materialIdentity = identifyReviewDocument(
      reviewDocumentMaterialKey(graph, graph.nodes[1]!, location, chosen.content!),
    );
    return { graphId: graph.id, graphCreatedAt: graph.createdAt, expectedBindingRevision,
      binding: { ...location, materialIdentity } };
  }

  const proof = { edgeId: 'verify-link', sourceNodeId: 'v', output: 'verification', port: 'proof' } as const;
  function proofFixture(conn: ReturnType<typeof open>, producerStatus: 'completed' | 'pending') {
    const graph = document(conn);
    const verify: GraphNode = { ...structuredClone(graph.nodes[1]!), id: 'v', type: 'verify', title: 'Verify',
      status: producerStatus, latestRunId: 'old-green', artifact: ArtifactSchema.parse({ summary: 'OLD GREEN',
        testResult: { command: 'old', exitCode: 0, passed: 1, failed: 0, output: 'OLD PAYLOAD' } }) };
    graph.nodes.push(verify);
    graph.edges.push({ id: proof.edgeId, source: 'v', target: 'target', payloadMode: 'summary', edgeKind: 'context', enabled: true, tokenEstimate: 0 });
    conn.graphs.saveGraph(graph);
    return graph;
  }

  it.each(['no-command-result', 'command-unsuccessful', 'execution-failed'] as const)(
    'archives %s on the failed Verify, not on the pending Review', async (reason) => {
      const conn = open(), graph = proofFixture(conn, 'pending');
      const tools = new ToolRegistry();
      tools.register({ name: 'run_shell', category: 'search', permission: 'read', description: 'Synthetic',
        descriptionZh: '合成', summarizeArgs: () => 'PRIVATE-ARGS', inputSchema: z.object({command: z.string()}),
        execute: async () => ({data:{exitCode: 2, stdout: 'PRIVATE-RESULT'}, preview: 'PRIVATE-PREVIEW'}) });
      const app = appFor(conn, { tools,
        firstTool: reason === 'command-unsuccessful' ? { id: 'call', name: 'run_shell', argumentsJson: '{"command":"PRIVATE-COMMAND"}' } : undefined,
        onTurn: reason === 'execution-failed' ? async () => { throw new Error('PRIVATE-ERROR'); } : undefined,
      });
      expect((await app.request(lockRoute, 'PUT', { ...selection(graph), proof })).status).toBe(200);
      const revision = reviewedRevision((await app.detail()).graph!);
      expect((await app.request('graph/run', 'POST', {reviewedRevision: revision})).status).toBe(200);
      await app.settled();
      const detail = await app.detail();
      expect(detail.graph!.status).toBe('failed');
      expect(detail.graph!.nodes.find(n => n.id === 'target')).toMatchObject({status:'pending'});
      const attempts = Object.values(detail.runs).filter(r => !r.id.startsWith('run_preview_'));
      expect(attempts).toHaveLength(1);
      const [verify] = attempts;
      expect(verify).toMatchObject({nodeId:'v',status:'failed'});
      expect(verify!.verificationPublication).toBeUndefined();
      expect(verify!.reviewProofFailure).toEqual({taskId:graph.taskId,graphId:graph.id,graphCreatedAt:graph.createdAt,
        batchId:expect.any(String),approvedRevision:revision,sourceNodeId:'v',sourceRunId:verify!.id,reason,
        waiting:[{reviewNodeId:'target', edgeId:proof.edgeId, bindingRevision:1}]});
      expect(JSON.stringify(verify!.reviewProofFailure)).not.toMatch(/PRIVATE|OLD PAYLOAD|Synthetic active document/);
      expect((await appFor(open()).detail()).runs[verify!.id]!.reviewProofFailure).toEqual(verify!.reviewProofFailure);
      expect(app.events.some(e => e.type === 'node.state' && e.run?.id === verify!.id &&
        e.run.reviewProofFailure?.sourceRunId === verify!.id)).toBe(true);
    });

  it('does not attribute a cancelled or invalidated producer to its former approved consumers', async () => {
    for (const action of ['stop', 'edit'] as const) {
      const conn = open(), graph = proofFixture(conn, 'pending');
      let release!: () => void;
      const hold = new Promise<void>(resolve => {release = resolve;});
      const app = appFor(conn, {onTurn: () => hold});
      expect((await app.request(lockRoute, 'PUT', { ...selection(graph), proof })).status).toBe(200);
      const revision = reviewedRevision((await app.detail()).graph!);
      expect((await app.request('graph/run', 'POST', {reviewedRevision: revision})).status).toBe(200);
      try {
        await vi.waitFor(() => expect(app.turns).toHaveBeenCalled());
        if (action === 'stop') expect((await app.request('graph/stop')).status).toBe(200);
        else expect((await app.request('edges/verify-link', 'PATCH', { enabled:false })).status).toBe(200);
      } finally {
        release();
        await app.settled();
      }
      const detail = await app.detail();
      expect(Object.values(detail.runs).some(r => r.reviewProofFailure)).toBe(false);
      expect(Object.values(detail.runs).filter(r => r.nodeId === 'target' && !r.id.startsWith('run_preview_'))).toHaveLength(0);
      conn.close();
    }
  });

  it('does not turn a Verify that failed on an ordinary edge into proof history', async () => {
    const conn = open(); proofFixture(conn, 'pending');
    const app = appFor(conn);
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const verify = Object.values(detail.runs).find(r => r.nodeId === 'v' && r.status === 'failed');
    expect(verify).toBeDefined();
    expect(verify!.reviewProofFailure).toBeUndefined();
  });

  const waitFor = { edgeId: 'verify-link', sourceNodeId: 'v', condition: 'success' } as const;

  it('waits for the exact Verify success without sending any verification material or pulse', async () => {
    const conn = open(), graph = proofFixture(conn, 'pending');
    const tools = new ToolRegistry();
    tools.register({ name: 'run_shell', category: 'search', permission: 'read',
      description: 'Inert', descriptionZh: '合成', summarizeArgs: () => 'PRIVATE TRACE',
      inputSchema: z.object({ command: z.string() }),
      execute: async () => ({ data: { exitCode: 0, stdout: 'SECRET-RESULT'.repeat(9000) }, preview: 'PRIVATE TRACE' }) });
    const app = appFor(conn, { tools, firstTool: { id: 'fake-tool', name: 'run_shell', argumentsJson: '{"command":"SECRET-CMD"}' } });
    expect((await app.request(lockRoute, 'PUT', { ...selection(graph), waitFor })).status).toBe(200);
    expect((await app.request('graph/run')).status).toBe(409);
    const revision = reviewedRevision((await app.detail()).graph!);
    expect((await app.request('graph/run', 'POST', { reviewedRevision: revision })).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const review = detail.runs[detail.graph!.nodes.find(n => n.id === 'target')!.latestRunId!]!;
    const verify = detail.runs[detail.graph!.nodes.find(n => n.id === 'v')!.latestRunId!]!;
    expect(verify.status).toBe('completed');
    expect(verify.verificationPublication).toBeUndefined();
    expect(verify.verificationOrderSuccess).toEqual(review.inputManifest?.declared.edges.find(e => e.edgeId === waitFor.edgeId)?.orderRelease);
    expect(review.status).toBe('completed');
    expect(review.startedAt).toBeGreaterThanOrEqual(verify.endedAt!);
    expect(review.compiledContext.slices.map(s => s.edgeId)).toEqual(['source-link']);
    expect(review.inputManifest?.resolved.map(s => s.edgeId)).toEqual(['source-link']);
    expect(review.inputManifest?.declared.edges.find(e => e.edgeId === waitFor.edgeId)).toMatchObject({
      consideredByCompiler: false, orderRelease: { condition:'success', sourceNodeId: 'v', sourceRunId: verify.id,
        batchId: expect.any(String), approvedRevision: revision },
    });
    const payload = JSON.stringify(app.turns.mock.calls.at(-1)?.[0].messages);
    expect(payload).toContain(v1); expect(payload).not.toMatch(/OLD GREEN|SECRET-|PRIVATE TRACE/);
    expect(app.events.some(e => e.type === 'edge.pulse' && e.edgeId === waitFor.edgeId)).toBe(false);
    expect(detail.graph!.edges.find(e => e.id === waitFor.edgeId)?.preview).toBeUndefined();
    expect((await appFor(open()).detail()).runs[review.id]).toEqual(review);
  });

  it('does not install an ambiguous requirement or count an earlier success as releasing a new gate', async () => {
    const conn = open(), graph = proofFixture(conn, 'completed'), app = appFor(conn);
    expect((await app.request(lockRoute, 'PUT', { ...selection(graph), waitFor: { ...waitFor, condition:'settled' } })).status).toBe(400);
    expect((await app.request(lockRoute, 'PUT', { ...selection(graph), waitFor, proof })).status).not.toBe(200);
    expect((await app.request(lockRoute, 'PUT', { ...selection(graph), waitFor })).status).toBe(200);
    const revision = reviewedRevision((await app.detail()).graph!);
    expect((await app.request('graph/run', 'POST', { reviewedRevision:revision })).status).toBe(409);
    expect(app.turns).not.toHaveBeenCalled();
    expect((await app.request('edges/verify-link', 'PATCH', { enabled:false })).status).toBe(200);
    expect((await app.request('edges/verify-link', 'PATCH', { enabled:true })).status).toBe(200);
    expect(reviewedRevision((await app.detail()).graph!)).not.toBe(revision);
  });

  it('does not release a success-only dependency when its Verify fails', async () => {
    const conn = open(), graph = proofFixture(conn, 'pending'), app = appFor(conn);
    expect((await app.request(lockRoute,'PUT',{ ...selection(graph), waitFor })).status).toBe(200);
    const revision = reviewedRevision((await app.detail()).graph!);
    expect((await app.request('graph/run','POST',{ reviewedRevision:revision })).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const real = Object.values(detail.runs).filter(r => !r.id.startsWith('run_preview_'));
    expect(real.map(r => [r.nodeId, r.status])).toEqual([['v','failed']]);
    expect(real[0]!.reviewProofFailure).toBeUndefined();
  });

  it('routes only the selected new Verify publication and archives its exact attempt independently of active output', async () => {
    const conn = open(), graph = proofFixture(conn, 'pending');
    const tools = new ToolRegistry();
    tools.register({ name: 'run_shell', category: 'search', permission: 'read',
      description: 'Inert result fixture', descriptionZh: '合成结果', summarizeArgs: () => 'PRIVATE TRACE',
      inputSchema: z.object({ command: z.string() }),
      execute: async () => ({ data: { exitCode: 0, stdout: 'NEW RESULT' }, preview: 'PRIVATE TRACE' }) });
    const app = appFor(conn, { tools, firstTool: { id: 'fake-tool', name: 'run_shell', argumentsJson: '{"command":"private arguments"}' } });
    expect((await app.request(lockRoute, 'PUT', { ...selection(graph), proof })).status).toBe(200);
    expect((await app.request('graph/run')).status).toBe(409);
    const revision = reviewedRevision((await app.detail()).graph!);
    expect((await app.request('graph/run','POST',{ reviewedRevision: revision })).status).toBe(200);
    await app.settled();
    const detail = await app.detail();
    const review = detail.runs[detail.graph!.nodes.find(n => n.id === 'target')!.latestRunId!]!;
    const verify = detail.runs[detail.graph!.nodes.find(n => n.id === 'v')!.latestRunId!]!;
    expect(verify.reviewProofFailure).toBeUndefined();
    expect(verify.verificationPublication).toEqual({ batchId: expect.any(String), approvedRevision: revision, output: 'verification' });
    expect(review.inputManifest?.resolved.find(r => r.edgeId === proof.edgeId)).toMatchObject({
      projection: 'verification-result-v1', compiler: 'included', proof: { ...verify.verificationPublication, port: 'proof', sourceRunId: verify.id } });
    const slice = review.compiledContext.slices.find(s => s.edgeId === proof.edgeId)!;
    expect(JSON.parse(slice.content)).toEqual({ exitCode: 0, passedCommands: 1, failedCommands: 0, output: 'NEW RESULT' });
    for (const fragment of review.compiledContext.slices) {
      expect(app.events).toContainEqual(expect.objectContaining({ type:'edge.pulse', edgeId:fragment.edgeId, tokens:fragment.tokens }));
    }
    const packet = JSON.stringify(app.turns.mock.calls.at(-1)?.[0].messages);
    expect(packet).toContain('NEW RESULT');
    expect(packet).not.toMatch(/OLD PAYLOAD|PRIVATE TRACE|private arguments/);
    expect(review.inputManifest?.sent).toBe('not-instrumented');
    const attempt = (await app.detail()).graph!;
    const oldRevision = reviewedRevision(attempt);
    const eventIndex = app.events.length;
    expect((await app.request('edges/verify-link', 'PATCH', { enabled: false })).status).toBe(200);
    expect((await app.request('edges/verify-link', 'PATCH', { enabled: true })).status).toBe(200);
    expect(reviewedRevision((await app.detail()).graph!)).not.toBe(oldRevision);
    expect(app.events.slice(eventIndex).some((e) => e.type === 'edge.pulse')).toBe(false);
    const cut = await app.request('edges/verify-link', 'DELETE');
    expect(cut.status).toBe(200);
    const token = (await cut.json() as {lockedReviewUndo?:string}).lockedReviewUndo;
    expect(token).toEqual(expect.any(String));
    const reopened = appFor(open());
    expect((await reopened.detail()).runs[review.id]).toEqual(review);
  });

  it('rejects an old successful producer, a disabled connection and a different named output before dispatch', async () => {
    const conn = open(), graph = proofFixture(conn, 'completed');
    const app = appFor(conn);
    expect((await app.request(lockRoute, 'PUT', { ...selection(graph), proof: { ...proof, output: 'other' } })).status).toBe(400);
    expect((await app.request(lockRoute, 'PUT', { ...selection(graph), proof })).status).toBe(200);
    const run = async () => app.request('graph/run', 'POST', { reviewedRevision: reviewedRevision((await app.detail()).graph!) });
    expect((await run()).status).toBe(409);
    expect(app.turns).not.toHaveBeenCalled();
    expect((await app.request('edges/verify-link', 'PATCH', { enabled: false })).status).toBe(200);
    expect((await run()).status).toBe(409);
    expect(app.turns).not.toHaveBeenCalled();
  });

  it('runs only the version explicitly locked through the task route, after reopen, and preserves the earlier active-version attempt', async () => {
    const conn = open();
    const graph = document(conn);
    const original = appFor(conn);
    expect((await original.request('graph/run')).status).toBe(200);
    await original.settled();
    const before = await original.detail();
    const oldId = before.graph!.nodes[1]!.latestRunId!;
    const historical = before.runs[oldId]!;
    expect(historical.compiledContext.slices[0]?.content).toContain(v2);

    expect((await original.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
    expect(original.turns).toHaveBeenCalledTimes(1);
    expect((await original.detail()).runs).toEqual(before.runs);
    expect((await original.detail()).graph!.edges[0]?.preview).toBeUndefined();
    expect(original.events.slice().reverse().find((e) => e.type === 'graph.patched' && e.upsertEdges?.length))
      .toMatchObject({ upsertEdges: [expect.not.objectContaining({ preview: expect.any(String) })] });
    conn.close();

    const reopened = appFor(open());
    const reopenedDetail = await reopened.detail();
    expect(reopenedDetail.graph!.nodes[1]!.reviewDocumentInput?.revisionId).toBe('saved-v1');
    expect(reopenedDetail.graph!.nodes[0]!.artifactEntity?.activeVersion).toBe(2);
    expect((await reopened.request('graph/run')).status).toBe(200);
    await reopened.settled();
    expect(reopened.turns).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      messages: expect.arrayContaining([expect.objectContaining({ role: 'user', content: expect.stringContaining(v1) })]),
    }));
    expect(JSON.stringify(reopened.turns.mock.calls[0]?.[0].messages)).not.toContain(v2);
    const after = await reopened.detail();
    const recent = after.runs[after.graph!.nodes[1]!.latestRunId!]!;
    expect(recent.compiledContext.slices[0]).toMatchObject({ content: v1, truncated: false });
    expect(recent.inputManifest?.resolved[0]).toMatchObject({
      fixedDocumentPort: 'required-document', entityRevisionId: 'saved-v1', entityRevisionVersion: 1, compiler: 'included',
    });
    expect(recent.inputManifest?.sent).toBe('not-instrumented');
    expect(after.runs[oldId]).toEqual(historical);
    const nodeEvents = reopened.events.filter((e) => e.type === 'node.state' && 'run' in e && e.run);
    expect(nodeEvents.every((e) => WsServerEventSchema.safeParse(e).success)).toBe(true);
  });

  it('stops Run, Resume and Rerun before creating a real attempt if the required connection is removed', async () => {
    const conn = open();
    const graph = document(conn);
    const app = appFor(conn);
    expect((await app.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
    expect((await app.request('edges/source-link', 'DELETE')).status).toBe(200);
    const before = await app.detail();
    expect(preview(before.runs)?.compiledContext.reviewDocumentIssue).toBe('connection-changed');
    for (const route of ['graph/run', 'graph/resume', 'nodes/target/rerun']) {
      const response = await app.request(route);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'review-document-input-unavailable', reason: 'connection-changed', nodeId: 'target' });
    }
    expect(app.turns).not.toHaveBeenCalled();
    expect(app.images).not.toHaveBeenCalled();
    expect(await app.detail()).toEqual(before);
  });

  describe('legacy cut and ordinary recreate contract', () => {
    const ordinaryUndo = {
      source: 'source', target: 'target', payloadMode: 'full', edgeKind: 'context',
    };
    const stamp = (conn: ReturnType<typeof open>) => ({
      local: (conn.db.prepare('SELECT total_changes() AS count').get() as { count: number }).count,
      peers: (conn.db.prepare('PRAGMA data_version').get() as { data_version: number }).data_version,
    });

    it('does not treat creating a new ordinary edge as restoring a locked one and keeps old archive and material', async () => {
      const conn = open();
      const seeded = document(conn);
      const archived = { ...initialRun(seeded, 'archived-ordinary-review'), status: 'completed' as const,
        output: 'Synthetic archived result', endedAt: 2 };
      seeded.nodes[1]!.latestRunId = archived.id;
      conn.graphs.saveGraph(seeded);
      conn.graphs.saveRun(seeded.id, archived);
      const app = appFor(conn);
      expect((await app.request(lockRoute, 'PUT', selection(seeded))).status).toBe(200);
      const before = await app.detail();
      const oldEdge = before.graph!.edges[0]!;
      const oldBinding = before.graph!.nodes[1]!.reviewDocumentInput;
      expect(oldBinding).toMatchObject({ edgeId: oldEdge.id, revisionId: 'saved-v1' });
      expect((await app.request(`edges/${oldEdge.id}`, 'DELETE')).status).toBe(200);
      const cut = await app.detail();
      expect(cut.graph!.edges).toEqual([]);
      expect(cut.graph!.nodes[1]!.reviewDocumentInput).toEqual(oldBinding);

      // Hypothetical pure projection of the exact old edge, not a restore call or write.
      const exactPrevious = { ...cut.graph!, edges: [oldEdge] };
      expect(compileNodeContext(exactPrevious, 'target', {}, undefined, identifyReviewDocument).slices[0])
        .toMatchObject({ edgeId: oldEdge.id, content: v1, truncated: false });
      expect(compileNodeContext({ ...exactPrevious, createdAt: exactPrevious.createdAt + 1 },
        'target', {}, undefined, identifyReviewDocument).reviewDocumentIssue).toBe('material-changed');

      const recreated = await app.request('edges', 'POST', ordinaryUndo);
      expect(recreated.status).toBe(201);
      const { edge } = await recreated.json() as { edge: Graph['edges'][number] };
      expect(edge).toMatchObject(ordinaryUndo);
      expect(edge.id).not.toBe(oldEdge.id);
      const after = await app.detail();
      expect(after.graph!.nodes[1]!.reviewDocumentInput).toEqual(oldBinding);
      expect(after.graph!.nodes[1]!.reviewDocumentBindingRevision).toBe(before.graph!.nodes[1]!.reviewDocumentBindingRevision! + 1);
      expect(after.graph!.nodes[0]!.artifactEntity?.activeVersion).toBe(2);
      const start = await app.request('graph/run');
      expect(start.status).toBe(409);
      expect(await start.json()).toMatchObject({ reason: 'connection-changed', nodeId: 'target' });
      expect(app.turns).not.toHaveBeenCalled();
      expect(app.images).not.toHaveBeenCalled();
      conn.close();
      const reopened = open();
      expect(reopened.graphs.listRuns(seeded.id)[archived.id]).toEqual(before.runs[archived.id]);
      expect(reopened.graphs.getByTaskId(seeded.taskId)?.edges[0]?.id).toBe(edge.id);
    });

    it('recreating an ordinary unpinned line keeps its current active-version behavior', async () => {
      const conn = open();
      const seeded = document(conn);
      const app = appFor(conn);
      expect((await app.request('edges/source-link', 'DELETE')).status).toBe(200);
      expect((await app.request('edges', 'POST', ordinaryUndo)).status).toBe(201);
      const restored = conn.graphs.getByTaskId(seeded.taskId)!;
      expect(restored.nodes[1]!.reviewDocumentInput).toBeUndefined();
      const compiled = compileNodeContext(restored, 'target', {}, undefined, identifyReviewDocument);
      expect(compiled.reviewDocumentIssue).toBeUndefined();
      expect(compiled.slices[0]!.content).toContain(v2);
      expect(compiled.slices[0]!.content).not.toContain(v1);
      expect(app.turns).not.toHaveBeenCalled();
    });

    it.each(['same connection', 'separate connection'] as const)(
      'observes ordinary graph edit → revert on %s even if time, plan and graph are restored', async (side) => {
        const conn = open();
        const seeded = document(conn);
        // SQLite initialized by the ordinary repository factory, before the test stamp.
        const writer = side === 'same connection' ? conn : open();
        const app = appFor(conn);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(12_000);
        try {
          expect((await app.request(lockRoute, 'PUT', selection(seeded))).status).toBe(200);
          expect((await app.request('edges/source-link', 'DELETE')).status).toBe(200);
          const original = (await app.detail()).graph!;
          const afterCut = stamp(conn);
          expect(await app.detail()).toHaveProperty('graph.updatedAt', original.updatedAt);
          expect(stamp(conn)).toEqual(afterCut);
          const edits = writer === conn ? app : appFor(writer);
          expect((await edits.request('nodes/target', 'PATCH', { title: 'Temporary renamed Review' })).status).toBe(200);
          expect((await edits.request('nodes/target', 'PATCH', { title: original.nodes[1]!.title })).status).toBe(200);
          const restoredFields = conn.graphs.getByTaskId(seeded.taskId)!;
          expect(restoredFields).toEqual(original);
          expect(reviewedRevision(restoredFields)).toBe(reviewedRevision(original));
          const afterEditAndRevert = stamp(conn);
          if (writer === conn) {
            expect(afterEditAndRevert.local).toBeGreaterThan(afterCut.local);
            expect(afterEditAndRevert.peers).toBe(afterCut.peers);
          } else {
            expect(afterEditAndRevert.local).toBe(afterCut.local);
            expect(afterEditAndRevert.peers).not.toBe(afterCut.peers);
          }
          expect(app.turns).not.toHaveBeenCalled();
          expect(edits.turns).not.toHaveBeenCalled();
        } finally {
          clock.mockRestore();
        }
      },
    );
  });

  describe('explicit locked edge cut and Undo', () => {
    const undo = (app: ReturnType<typeof appFor>, token: string) => app.request('edges/locked-review-undo', 'POST', { token });
    const tokenFrom = async (response: Response, field: 'lockedReviewUndo' | 'token') => {
      expect(response.status).toBe(200);
      const body = await response.json() as Record<string, unknown>;
      expect(typeof body[field]).toBe('string');
      return body[field] as string;
    };

    it('undoes and redoes only the authentic old edge id, with no rebind, new Run or old archival rewrite', async () => {
      const conn = open();
      const seeded = document(conn);
      seeded.edges[0]!.label = 'Explicit input';
      const history = { ...initialRun(seeded, 'saved-old-run'), status: 'completed' as const, endedAt: 3, output: 'Old saved evidence' };
      seeded.nodes[1]!.latestRunId = history.id;
      conn.graphs.saveGraph(seeded);
      conn.graphs.saveRun(seeded.id, history);
      const app = appFor(conn);
      expect((await app.request(lockRoute, 'PUT', selection(seeded))).status).toBe(200);
      const before = await app.detail();
      const old = before.graph!.edges[0]!;
      const first = await tokenFrom(await app.request('edges/source-link', 'DELETE'), 'lockedReviewUndo');
      expect(conn.graphs.getByTaskId(seeded.taskId)?.edges).toEqual([]);
      expect((await app.request('edges/locked-review-undo', 'POST', { token: first, edgeId: 'offered-by-client' })).status).toBe(400);

      const redo = await tokenFrom(await undo(app, first), 'token');
      const restored = await app.detail();
      expect(restored.graph?.edges).toEqual([old]);
      expect(restored.graph?.nodes[1]?.reviewDocumentInput).toEqual(before.graph?.nodes[1]?.reviewDocumentInput);
      expect(restored.graph?.nodes[1]?.reviewDocumentBindingRevision).toBe(before.graph!.nodes[1]!.reviewDocumentBindingRevision! + 2);
      expect(restored.graph?.nodes[1]?.latestRunId).toBe(history.id);
      expect(preview(restored.runs)?.compiledContext.slices[0]).toMatchObject({ edgeId: old.id, content: v1 });
      expect(restored.runs[history.id]).toEqual(before.runs[history.id]);
      expect((await undo(app, first)).status).toBe(409); // Never repeat a consumed action.
      expect(await app.detail()).toEqual(restored);

      const second = await tokenFrom(await undo(app, redo), 'token');
      expect((await app.detail()).graph?.edges).toEqual([]);
      expect((await undo(app, redo)).status).toBe(409);
      expect((await undo(app, second)).status).toBe(200);
      expect(app.turns).not.toHaveBeenCalled();
      expect(app.images).not.toHaveBeenCalled();
      conn.close();
      const dbAgain = open();
      expect(dbAgain.graphs.getByTaskId(seeded.taskId)?.edges).toEqual([old]);
      expect(dbAgain.graphs.listRuns(seeded.id)[history.id]).toEqual(before.runs[history.id]);
    });

    it.each(['same DB ABA', 'peer DB ABA', 'new pin', 'new graph generation', 'replacement connection'] as const)(
      'declines a stale handle after %s without any additional SQLite, event or Run writes', async (change) => {
        const conn = open();
        const seeded = document(conn);
        const writer = change === 'peer DB ABA' ? open() : conn;
        const app = appFor(conn);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(12_000);
        try {
          expect((await app.request(lockRoute, 'PUT', selection(seeded))).status).toBe(200);
          const token = await tokenFrom(await app.request('edges/source-link', 'DELETE'), 'lockedReviewUndo');
          if (change === 'same DB ABA' || change === 'peer DB ABA') {
            const graphBefore = conn.graphs.getByTaskId(seeded.taskId)!;
            const editor = writer === conn ? app : appFor(writer);
            expect((await editor.request('nodes/target', 'PATCH', { title: 'Temporary normal edit' })).status).toBe(200);
            expect((await editor.request('nodes/target', 'PATCH', { title: graphBefore.nodes[1]!.title })).status).toBe(200);
            expect(conn.graphs.getByTaskId(seeded.taskId)).toEqual(graphBefore);
          }
          if (change === 'new pin') {
            expect((await app.request(lockRoute, 'PUT', { ...selection(seeded), expectedBindingRevision: 2, binding: null })).status).toBe(200);
          }
          if (change === 'new graph generation') {
            const afterCut = conn.graphs.getByTaskId(seeded.taskId)!;
            conn.graphs.deleteByTaskId(seeded.taskId);
            conn.graphs.saveGraph({ ...afterCut, createdAt: afterCut.createdAt + 1 });
          }
          if (change === 'replacement connection') {
            expect((await app.request('edges', 'POST', {
              source: 'source', target: 'target', payloadMode: 'full', edgeKind: 'context',
            })).status).toBe(201);
          }
          const beforeGraph = conn.graphs.getByTaskId(seeded.taskId);
          const beforeRuns = conn.graphs.listRuns(seeded.id);
          const beforeEvents = app.events.length;
          const beforeWrites = conn.db.prepare('SELECT total_changes() AS n').get();
          const refused = await undo(app, token);
          expect(refused.status).toBe(409);
          expect(await refused.json()).toMatchObject({ code: 'locked-review-edge-changed' });
          expect(conn.graphs.getByTaskId(seeded.taskId)).toEqual(beforeGraph);
          expect(conn.graphs.listRuns(seeded.id)).toEqual(beforeRuns);
          expect(conn.db.prepare('SELECT total_changes() AS n').get()).toEqual(beforeWrites);
          expect(app.events).toHaveLength(beforeEvents);
          expect(app.turns).not.toHaveBeenCalled();
        } finally {
          clock.mockRestore();
        }
      },
    );

    const ordinary = { source: 'source', target: 'target', payloadMode: 'full', edgeKind: 'context' };
    const guardedCut = (app: ReturnType<typeof appFor>, scope: Graph, edgeId: string) =>
      app.request(`edges/${edgeId}?${new URLSearchParams({
        history: 'unlocked', graphId: scope.id, graphCreatedAt: String(scope.createdAt),
      })}`, 'DELETE');

    it.each(['create then pin then old Undo', 'cut, ordinary Undo, pin then old Redo'] as const)(
      'retires ordinary history for %s before changing the persisted graph even with a stale graph cache', async (flow) => {
        const conn = open();
        const seeded = document(conn);
        const history = appFor(conn);
        if (flow === 'cut, ordinary Undo, pin then old Redo') {
          expect(await (await history.request('edges/source-link', 'DELETE')).json()).toEqual({ ok: true });
        } else {
          seeded.edges = [];
          conn.graphs.saveGraph(seeded);
        }
        const create = await history.request('edges', 'POST', ordinary);
        expect(create.status).toBe(201);
        const { edge } = await create.json() as { edge: Graph['edges'][number] };
        const old = (await history.detail()).graph!;
        expect(old.nodes[1]!.reviewDocumentInput).toBeUndefined();

        // A second ordinary local window stores an explicit fixed revision.
        const editor = appFor(conn);
        expect((await editor.request(lockRoute, 'PUT', selection((await editor.detail()).graph!))).status).toBe(200);
        expect((await history.detail()).graph!.nodes[1]!.reviewDocumentInput).toBeUndefined();
        const saved = conn.graphs.getByTaskId(seeded.taskId);
        expect(saved?.nodes[1]!.reviewDocumentInput).toMatchObject({ edgeId: edge.id, revisionId: 'saved-v1' });
        const beforeWrites = conn.db.prepare('SELECT total_changes() AS n').get();
        const beforeRuns = conn.graphs.listRuns(seeded.id);
        const beforeEvents = history.events.length;
        const refused = await guardedCut(history, old, edge.id);
        expect(refused.status).toBe(409);
        expect(await refused.json()).toMatchObject({ code: 'locked-review-edge-changed' });
        expect(conn.graphs.getByTaskId(seeded.taskId)).toEqual(saved);
        expect(conn.graphs.listRuns(seeded.id)).toEqual(beforeRuns);
        expect(conn.db.prepare('SELECT total_changes() AS n').get()).toEqual(beforeWrites);
        expect(history.events).toHaveLength(beforeEvents);
        expect(history.turns).not.toHaveBeenCalled();
        expect(editor.turns).not.toHaveBeenCalled();
      },
    );

    it('restores the exact ordinary label and disabled flag atomically, never adding enabled context or mutating a changed graph', async () => {
      const conn = open();
      const seeded = document(conn);
      const app = appFor(conn);
      const scope = { graphId: seeded.id, graphCreatedAt: seeded.createdAt };
      const explicitCut = (createdAt: number) => app.request(
        `edges/source-link?graphId=${seeded.id}&graphCreatedAt=${createdAt}`, 'DELETE');
      const before = conn.graphs.getByTaskId(seeded.taskId);
      const changed = await explicitCut(seeded.createdAt + 1);
      expect(changed.status).toBe(409);
      expect(await changed.json()).toMatchObject({ code: 'canvas-edge-graph-changed' });
      expect(conn.graphs.getByTaskId(seeded.taskId)).toEqual(before);
      expect(await (await explicitCut(seeded.createdAt)).json()).toEqual({ ok: true });
      const recreate = { ...ordinary, label: 'Disabled custom connection', enabled: false, expectedGraph: scope };
      const beforeRestore = conn.graphs.getByTaskId(seeded.taskId);
      const eventCount = app.events.length;
      const wrong = await app.request('edges', 'POST', { ...recreate, expectedGraph: { ...scope, graphCreatedAt: scope.graphCreatedAt + 1 } });
      expect(wrong.status).toBe(409);
      expect(await wrong.json()).toMatchObject({ code: 'canvas-edge-graph-changed' });
      expect(conn.graphs.getByTaskId(seeded.taskId)).toEqual(beforeRestore);
      expect(app.events).toHaveLength(eventCount);
      const restored = await app.request('edges', 'POST', recreate);
      expect(restored.status).toBe(201);
      const { edge } = await restored.json() as { edge: Graph['edges'][number] };
      expect(edge).toMatchObject({ ...ordinary, label: recreate.label, enabled: false, tokenEstimate: 0 });
      expect(conn.graphs.getByTaskId(seeded.taskId)?.edges).toEqual([edge]);
      const edgeEvents = app.events.slice(eventCount).filter(event => event.type === 'graph.patched');
      expect(edgeEvents).toHaveLength(1);
      expect(edgeEvents[0]).toMatchObject({ type: 'graph.patched', upsertEdges: [edge] });
      expect(app.events.slice(eventCount).some(event => event.type === 'edge.pulse')).toBe(false);
      expect(app.turns).not.toHaveBeenCalled();
    });

    it('permits normal ordinary history only in its observed graph generation', async () => {
      const conn = open();
      const seeded = document(conn);
      const app = appFor(conn);
      const before = conn.db.prepare('SELECT total_changes() AS n').get();
      expect((await guardedCut(app, { ...seeded, createdAt: seeded.createdAt + 1 }, 'source-link')).status).toBe(409);
      expect(conn.db.prepare('SELECT total_changes() AS n').get()).toEqual(before);
      expect(await (await guardedCut(app, seeded, 'source-link')).json()).toEqual({ ok: true });
      const recreated = await app.request('edges', 'POST', ordinary);
      expect(recreated.status).toBe(201);
      const { edge } = await recreated.json() as { edge: Graph['edges'][number] };
      expect(await (await guardedCut(app, seeded, edge.id)).json()).toEqual({ ok: true });
      expect((await app.detail()).graph?.edges).toEqual([]);
      expect(app.turns).not.toHaveBeenCalled();
    });

    it('never revives a plan approval after restoring the exact fixed edge, and runs V1 only with fresh review', async () => {
      const conn = open();
      const seeded = document(conn);
      const app = appFor(conn, { planFirst: true });
      expect((await app.request(lockRoute, 'PUT', selection(seeded))).status).toBe(200);
      const first = (await app.detail()).graph!;
      const beforeCutApproval = reviewedRevision(first);
      const undoCut = await tokenFrom(await app.request('edges/source-link', 'DELETE'), 'lockedReviewUndo');
      expect((await app.detail()).graph?.nodes[1]?.reviewDocumentBindingRevision).toBe(2);
      const redo = await tokenFrom(await undo(app, undoCut), 'token');
      const restored = (await app.detail()).graph!;
      expect(restored.edges).toEqual(first.edges);
      expect(restored.nodes[1]?.reviewDocumentInput).toEqual(first.nodes[1]?.reviewDocumentInput);
      expect(restored.nodes[1]?.reviewDocumentBindingRevision).toBe(3);
      const firstRestoreApproval = reviewedRevision(restored);
      expect(firstRestoreApproval).not.toBe(beforeCutApproval);
      const undoAgain = await tokenFrom(await undo(app, redo), 'token');
      expect((await app.detail()).graph?.nodes[1]?.reviewDocumentBindingRevision).toBe(4);
      expect((await undo(app, undoAgain)).status).toBe(200);
      expect((await app.detail()).graph?.nodes[1]?.reviewDocumentBindingRevision).toBe(5);
      expect(app.turns).not.toHaveBeenCalled();
      conn.close();
      const reopened = appFor(open(), { planFirst: true });
      for (const route of ['graph/run', 'graph/resume']) {
        for (const stale of [beforeCutApproval, firstRestoreApproval]) {
          expect((await reopened.request(route, 'POST', { reviewedRevision: stale })).status).toBe(409);
        }
      }
      expect(reopened.turns).not.toHaveBeenCalled();
      expect(Object.keys((await reopened.detail()).runs).every(id => id.startsWith('run_preview_'))).toBe(true);
      const fresh = reviewedRevision((await reopened.detail()).graph!);
      expect((await reopened.request('graph/run', 'POST', { reviewedRevision: fresh })).status).toBe(200);
      await reopened.settled();
      expect(reopened.turns).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(reopened.turns.mock.calls[0]?.[0].messages)).toContain(v1);
      expect(JSON.stringify(reopened.turns.mock.calls[0]?.[0].messages)).not.toContain(v2);
    });

    it('reserves an absent fixed edge ID when a normal timestamp suffix repeats', async () => {
      const conn = open();
      const seeded = document(conn);
      seeded.edges = [];
      conn.graphs.saveGraph(seeded);
      const app = appFor(conn);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(12_000);
      try {
        const created = await app.request('edges', 'POST', ordinary);
        expect(created.status).toBe(201);
        const graphBefore = (await app.detail()).graph!;
        const oldId = graphBefore.edges[0]!.id;
        expect((await app.request(lockRoute, 'PUT', selection(graphBefore))).status).toBe(200);
        expect((await app.request(`edges/${oldId}`, 'DELETE')).status).toBe(200);
        clock.mockReturnValue(12_000 + 36 ** 4);
        const replacement = await app.request('edges', 'POST', ordinary);
        expect(replacement.status).toBe(201);
        const { edge } = await replacement.json() as { edge: Graph['edges'][number] };
        expect(edge.id).not.toBe(oldId);
        expect(conn.graphs.getByTaskId(seeded.taskId)?.nodes[1]?.reviewDocumentInput?.edgeId).toBe(oldId);
        expect((await app.request('graph/run')).status).toBe(409);
        expect(app.turns).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    });

    it('binds the handle to its original task without handing another task an action or consuming the rightful handle', async () => {
      const conn = open();
      const seeded = document(conn);
      seed(conn, { taskId: 'other-task', graphId: 'other-graph' });
      const app = appFor(conn);
      const other = appFor(conn, { taskId: 'other-task' });
      expect((await app.request(lockRoute, 'PUT', selection(seeded))).status).toBe(200);
      const token = await tokenFrom(await app.request('edges/source-link', 'DELETE'), 'lockedReviewUndo');
      expect((await undo(other, token)).status).toBe(409);
      expect((await undo(app, token)).status).toBe(200);
      expect(app.turns).not.toHaveBeenCalled();
      expect(other.turns).not.toHaveBeenCalled();
    });

    it('keeps a handle process-local and expires it without restoring a line after five minutes', async () => {
      const conn = open();
      const seeded = document(conn);
      const app = appFor(conn);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(12_000);
      try {
        expect((await app.request(lockRoute, 'PUT', selection(seeded))).status).toBe(200);
        const token = await tokenFrom(await app.request('edges/source-link', 'DELETE'), 'lockedReviewUndo');
        const before = conn.db.prepare('SELECT total_changes() AS n').get();
        expect((await undo(appFor(conn), token)).status).toBe(409);
        clock.mockReturnValue(12_000 + 5 * 60_000);
        expect((await undo(app, token)).status).toBe(409);
        expect(conn.graphs.getByTaskId(seeded.taskId)?.edges).toEqual([]);
        expect(conn.db.prepare('SELECT total_changes() AS n').get()).toEqual(before);
        expect(app.turns).not.toHaveBeenCalled();
      } finally {
        clock.mockRestore();
      }
    });
  });

  it('stops before any run on lost or changed saved V1, even while V2 is active', async () => {
    for (const condition of ['lost', 'changed'] as const) {
      const conn = open();
      const graph = document(conn);
      const app = appFor(conn);
      expect((await app.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
      const saved = (await app.detail()).graph!;
      const doc = saved.nodes[0]!.artifactEntity!;
      if (condition === 'lost') doc.revisions = doc.revisions.filter((r) => r.version !== 1);
      else doc.revisions[0]!.content = 'Same fixture revision ID, different archived text.';
      // Storage-only synthetic fixture for versions that no longer resolve. The product
      // does not expose a drop-one-version command; it can lose a source or graph.
      conn.graphs.saveGraph(saved);
      const fresh = appFor(conn);
      const response = await fresh.request('graph/run');
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ reason: condition === 'lost' ? 'revision-unavailable' : 'material-changed' });
      expect(fresh.turns).not.toHaveBeenCalled();
      expect(Object.keys((await fresh.detail()).runs).every(id => id.startsWith('run_preview_'))).toBe(true);
    }
  });

  it('signs the explicit version in ordinary plan approval and only clears after a matching explicit change', async () => {
    const conn = open();
    const graph = document(conn);
    const app = appFor(conn, { planFirst: true });
    const oldApproval = reviewedRevision(graph);
    const pin = selection(graph);
    expect((await app.request(lockRoute, 'PUT', pin)).status).toBe(200);
    const withV1 = (await app.detail()).graph!;
    const v1Approval = reviewedRevision(withV1);
    expect(v1Approval).not.toBe(oldApproval);
    expect((await app.request(lockRoute, 'PUT', selection(graph, 2))).status).toBe(409);
    expect((await app.request(lockRoute, 'PUT', selection(graph, 2, 1))).status).toBe(200);
    const withV2 = (await app.detail()).graph!;
    expect(reviewedRevision(withV2)).not.toBe(v1Approval);
    expect((await app.request('graph/run', 'POST', { reviewedRevision: v1Approval })).status).toBe(409);
    expect(app.turns).not.toHaveBeenCalled();
    const clear = { ...pin, binding: null, expectedBindingRevision: 2 };
    expect((await app.request(lockRoute, 'PUT', clear)).status).toBe(200);
    const cleared = (await app.detail()).graph!;
    expect(cleared.nodes[1]!.reviewDocumentInput).toBeUndefined();
    expect(cleared.nodes[1]!.reviewDocumentBindingRevision).toBe(3);
    expect(reviewedRevision(cleared)).not.toBe(oldApproval);
    const newSession = appFor(conn, { planFirst: true });
    expect((await newSession.request(lockRoute, 'PUT', pin)).status).toBe(409);
    expect((await newSession.request(lockRoute, 'PUT', selection(graph, 1, 3))).status).toBe(200);
  });

  it.each(['restore', 'apply', 'delete'] as const)(
    'keeps the lock and legitimate normal %s when the operation overlaps the lock transaction', async (operation) => {
      const conn = open();
      const graph = document(conn);
      const forkNode = GraphSchema.parse({
        ...graph, edges: [], nodes: [ {
          id: 'fixture_fork_branch', title: 'Fixture branch', type: 'explore', prompt: '', position: {x:0,y:0},
          status: 'completed', meta: { forkRootId: 'fixture_fork_branch', worktreePath: 'inert-test-worktree' },
          artifact: { summary: 'Previous branch result', gitCheckpoint: 'inert-checkpoint' },
        } ],
      }).nodes[0]!;
      graph.nodes.push(forkNode);
      conn.graphs.saveGraph(graph);
      let release!: () => void;
      const wait = new Promise<void>((resolve) => { release = resolve; });
      const reached = vi.fn();
      const inert = async <T,>(result: T) => { reached(); await wait; return result; };
      const worktrees = {
        requireOwnedFork: async () => forkNode.meta!.worktreePath,
        applyWorktreeToMain: () => inert({ appliedFiles: ['fixture-note.md'], deletedFiles: [] }),
        removeWorktree: () => inert(undefined),
      } as unknown as WorktreeManager;
      const checkpoints = {
        restoreCheckpoint: () => inert({ restoredFiles: ['fixture-note.md'], deletedFiles: [], skippedFiles: [] }),
      } as unknown as CheckpointManager;
      const app = appFor(conn, { worktrees, checkpoints });
      const liveGraph = app.service.getGraph(graph.taskId);
      const inFlight = operation === 'restore' ? app.request('checkpoints/fixture_fork_branch/restore')
        : operation === 'apply' ? app.request('nodes/fixture_fork_branch/apply-worktree')
        : app.request('nodes/fixture_fork_branch','DELETE');
      try {
        await vi.waitFor(() => expect(reached).toHaveBeenCalledTimes(1));
        expect((await app.request(lockRoute,'PUT', selection(graph))).status).toBe(200);
        expect(app.service.getGraph(graph.taskId)).toBe(liveGraph);
        const saved = conn.graphs.getByTaskId(graph.taskId)!;
        expect(saved.nodes.find((n) => n.id === 'target')?.reviewDocumentInput?.revisionId).toBe('saved-v1');
        // A pending delete is visible in memory but must not be prematurely
        // persisted by the lock's transaction.
        expect(saved.nodes.find((n) => n.id === 'fixture_fork_branch')).toBeDefined();
        if (operation === 'delete') expect(liveGraph?.nodes.some((n) => n.id === 'fixture_fork_branch')).toBe(false);
      } finally {
        release();
      }
      expect((await inFlight).status).toBe(200);
      expect(app.turns).not.toHaveBeenCalled();
      const current = (await app.detail()).graph!;
      expect(current.nodes.find((n) => n.id === 'target')?.reviewDocumentInput?.revisionId).toBe('saved-v1');
      const currentFork = current.nodes.find((n) => n.id === 'fixture_fork_branch');
      if (operation === 'delete') expect(currentFork).toBeUndefined();
      if (operation === 'restore') expect(currentFork?.status).toBe('stale');
      if (operation === 'apply') expect(currentFork?.meta?.worktreeApplied).toBe(true);
      conn.close();

      const reopened = appFor(open(), { worktrees, checkpoints });
      const reopenedGraph = (await reopened.detail()).graph!;
      expect(reopenedGraph.nodes.find((n) => n.id === 'fixture_fork_branch')).toEqual(currentFork);
      expect((await reopened.request('nodes/target/rerun')).status).toBe(200);
      await reopened.settled();
      const reviewTurn = reopened.turns.mock.calls.find(([req]) => JSON.stringify(req.messages).includes(v1));
      expect(reviewTurn).toBeDefined();
      expect(JSON.stringify(reviewTurn?.[0].messages)).not.toContain(v2);
    },
  );

  it.each(['source','target'] as const)(
    'does not resurrect the %s removed after the lock while another ordinary restore waits', async (removed) => {
      const conn = open();
      const graph = document(conn);
      graph.nodes.push(GraphSchema.parse({
        ...graph, edges: [], nodes: [ { id: 'prior', type: 'explore', title: 'Previous attempt',
          prompt: '', position: { x: 0, y: 0 }, status: 'completed', artifact: {
            summary: 'Ordinary archived output', gitCheckpoint: 'inert-checkpoint',
          } } ],
      }).nodes[0]!);
      conn.graphs.saveGraph(graph);
      let release!: () => void;
      const wait = new Promise<void>((resolve) => { release = resolve; });
      const reached = vi.fn();
      const checkpoints = {
        restoreCheckpoint: async () => { reached(); await wait; return { restoredFiles: [], deletedFiles: [] }; },
      } as unknown as CheckpointManager;
      const app = appFor(conn,{ checkpoints });
      const action = app.request('checkpoints/prior/restore');
      try {
        await vi.waitFor(() => expect(reached).toHaveBeenCalledTimes(1));
        expect((await app.request(lockRoute,'PUT',selection(graph))).status).toBe(200);
        expect((await app.request(`nodes/${removed}`,'DELETE')).status).toBe(200);
      } finally {
        release();
      }
      expect((await action).status).toBe(200);
      conn.close();
      const reopened = appFor(open());
      const actual = (await reopened.detail()).graph!;
      expect(actual.nodes.find((n) => n.id === removed)).toBeUndefined();
      expect(actual.edges).toEqual([]);
      if (removed === 'source') {
        expect(actual.nodes.find((n) => n.id === 'target')?.reviewDocumentInput?.revisionId).toBe('saved-v1');
        expect((await reopened.request('graph/run')).status).toBe(409);
      } else {
        expect((await reopened.request('nodes/target/rerun')).status).toBe(404);
      }
      expect(reopened.turns).not.toHaveBeenCalled();
    },
  );

  it('uses the persisted binding revision, not a stale cached revision, even for an apparently unchanged request', async () => {
    const conn = open();
    const graph = document(conn);
    const first = appFor(conn);
    const stale = appFor(conn);
    expect((await stale.detail()).graph!.nodes[1]!.reviewDocumentInput).toBeUndefined();
    expect((await first.request(lockRoute,'PUT',selection(graph))).status).toBe(200);
    const staleClear = { ...selection(graph), binding: null };
    expect((await stale.request(lockRoute,'PUT',staleClear)).status).toBe(409);
    expect((await stale.request(lockRoute,'PUT',selection(graph,2))).status).toBe(409);
    expect(conn.graphs.getByTaskId(graph.taskId)!.nodes[1]!.reviewDocumentInput?.revisionId).toBe('saved-v1');
  });

  it('cannot install a lock through a cached graph after the same ID is reopened as a new incarnation', async () => {
    const conn = open();
    const graph = document(conn);
    const cached = appFor(conn);
    expect((await cached.detail()).graph!.createdAt).toBe(graph.createdAt);
    conn.graphs.deleteByTaskId(graph.taskId);
    conn.graphs.saveGraph({ ...graph, createdAt: graph.createdAt + 1, updatedAt: graph.updatedAt + 1 });
    expect((await cached.request(lockRoute,'PUT',selection(graph))).status).toBe(409);
    const current = conn.graphs.getByTaskId(graph.taskId)!;
    expect(current.id).toBe(graph.id);
    expect(current.createdAt).toBe(graph.createdAt + 1);
    expect(current.nodes[1]!.reviewDocumentInput).toBeUndefined();
    expect(cached.turns).not.toHaveBeenCalled();
  });

  it('reports no configured model as Review not started and preserves its prior successful artifact and Run', async () => {
    const conn = open();
    const graph = document(conn);
    const first = appFor(conn);
    expect((await first.request('graph/run')).status).toBe(200);
    await first.settled();
    expect((await first.request(lockRoute,'PUT',selection(graph))).status).toBe(200);
    const before = await first.detail();
    const unresolved = appFor(conn, { noModel: true });
    expect((await unresolved.request('graph/run')).status).toBe(200);
    await unresolved.settled();
    const after = await unresolved.detail();
    expect(after.graph?.nodes[1]?.reviewDocumentStartBlock).toBe('model-unavailable');
    expect(after.graph?.nodes[1]?.artifact).toEqual(before.graph?.nodes[1]?.artifact);
    expect(after.runs).toEqual(before.runs);
    expect(unresolved.turns).not.toHaveBeenCalled();
  });

  it('keeps the lock across Stop, late history finalization, and SQLite reopen', async () => {
    const conn = open();
    const graph = document(conn);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const app = appFor(conn, { onTurn: () => hold });
    let oldRunId = '';
    try {
      expect((await app.request('graph/run')).status).toBe(200);
      await vi.waitFor(() => expect(app.turns).toHaveBeenCalledTimes(1));
      oldRunId = (await app.detail()).graph!.nodes[1]!.latestRunId!;
      expect(conn.graphs.listRuns(graph.id)[oldRunId]!.status).toBe('running');
      expect((await app.request('graph/stop')).status).toBe(200);
      expect((await app.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
      expect(conn.graphs.getByTaskId(graph.taskId)?.nodes[1]?.reviewDocumentInput?.revisionId).toBe('saved-v1');
      expect(conn.graphs.listRuns(graph.id)[oldRunId]!.status).toBe('running');
    } finally {
      release();
    }
    await vi.waitFor(() => expect(conn.graphs.listRuns(graph.id)[oldRunId]).toMatchObject({
      status: 'stale', endedAt: expect.any(Number),
    }));
    const historyPatch = app.events.slice().reverse().find((e) => e.type === 'graph.patched' &&
      e.upsertRuns?.some((run) => run.id === oldRunId && run.status === 'stale'));
    expect(historyPatch).toBeDefined();
    expect(historyPatch).not.toHaveProperty('upsertNodes');
    conn.close();

    const reopened = appFor(open());
    const loaded = await reopened.detail();
    expect(loaded.graph!.nodes[1]).toMatchObject({
      reviewDocumentInput: { revisionId: 'saved-v1' }, reviewDocumentBindingRevision: 1,
    });
    expect(loaded.runs[oldRunId]?.compiledContext.slices[0]?.content).toContain(v2);
    expect(loaded.runs[oldRunId]?.status).toBe('stale');
    expect((await reopened.request('graph/run')).status).toBe(200);
    await reopened.settled();
    expect(reopened.turns).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(reopened.turns.mock.calls[0]?.[0].messages)).toContain(v1);
    expect(JSON.stringify(reopened.turns.mock.calls[0]?.[0].messages)).not.toContain(v2);
    expect((await reopened.detail()).runs[oldRunId]).toEqual(loaded.runs[oldRunId]);
  });

  it('does not launch the queued Review when its required connection is removed after wave admission', async () => {
    const conn = open();
    const graph = document(conn);
    graph.nodes.push({ ...graph.nodes[1]!, id: 'previous-step', type: 'explore', title: 'Prepare fixture' });
    graph.edges.push({ id: 'step-link', source: 'previous-step', target: 'target',
      edgeKind: 'context', payloadMode: 'summary', tokenEstimate: 0, enabled: true });
    conn.graphs.saveGraph(graph);
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    const app = appFor(conn, { onTurn: () => hold });
    try {
      expect((await app.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
      expect((await app.request('graph/run')).status).toBe(200);
      await vi.waitFor(() => expect(app.turns).toHaveBeenCalledTimes(1));
      const cut = await app.request('edges/source-link','DELETE');
      expect(cut.status).toBe(200);
      expect(await cut.json()).toEqual({ ok: true, lockedReviewUndo: null });
    } finally {
      release();
    }
    await app.settled();
    expect(app.turns).toHaveBeenCalledTimes(1);
    const after = await app.detail();
    expect(after.graph?.status).toBe('blocked');
    expect(after.graph?.planningErrorCode).toBeUndefined();
    expect(after.graph?.planningError).toBeUndefined();
    expect(after.graph?.nodes.find((node) => node.id === 'target')?.reviewDocumentStartBlock).toBe('connection-changed');
    expect(Object.values(after.runs).filter((run) => run.nodeId === 'target')
      .every((run) => run.id.startsWith('run_preview_'))).toBe(true);
  });

  it('blocks a Review whose selected adapter replaces its input, before a new Run or adapter turn', async () => {
    const conn = open();
    const graph = document(conn);
    const app = appFor(conn, { extraBody: JSON.stringify({ messages: [{ role:'user', content:'Ordinary override' }] }) });
    expect((await app.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
    expect((await app.request('graph/run')).status).toBe(200);
    await app.settled();
    const after = await app.detail();
    expect(after.graph?.status).toBe('blocked');
    expect(after.graph?.planningError).toBeUndefined();
    expect(after.graph?.nodes.find((node) => node.id === 'target')?.reviewDocumentStartBlock).toBe('adapter-input-overridden');
    expect(app.turns).not.toHaveBeenCalled();
    expect(Object.keys(after.runs).every((id) => id.startsWith('run_preview_'))).toBe(true);
  });

  it('does not start an ordinary fork that would drop an explicit version lock', async () => {
    const conn = open();
    const graph = document(conn);
    const app = appFor(conn);
    expect((await app.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
    const before = await app.detail();
    const response = await app.request('nodes/target/fork');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining('no fork was created') });
    expect(await app.detail()).toEqual(before);
    expect(app.turns).not.toHaveBeenCalled();
  });

  it.each(['workspace', 'creation', 'creation-and-clear', 'external-cache'] as const)(
    'blocks an unpublished ordinary fork if its source Review lock changes during %s', async (stage) => {
      const conn = open();
      const graph = document(conn);
      const branch = GraphSchema.parse({ ...graph, edges: [], nodes: [ {
        id: 'previous_fork_kept', type: 'explore', title: 'Published branch', prompt: '', position: {x:0,y:0},
        status: 'completed', meta: { forkRootId: 'previous_fork_kept', worktreePath: 'kept-synthetic-checkout' },
      } ] }).nodes[0]!;
      graph.nodes.push(branch);
      conn.graphs.saveGraph(graph);
      let release!: () => void;
      const wait = new Promise<void>((resolve) => { release = resolve; });
      const entered = vi.fn();
      const createWorktree = vi.fn(async () => {
        entered();
        await wait;
        return { worktreePath: 'fresh-unpublished-synthetic-checkout' };
      });
      const removeWorktree = vi.fn(async () => {});
      const manager = { createWorktree, removeWorktree, requireOwnedFork: async () => 'inert-worktree' } as unknown as WorktreeManager;
      const app = appFor(conn, { worktrees: manager });
      if (stage === 'workspace') {
        vi.spyOn(app.service,'getNodeWorkspace').mockImplementationOnce(async () => {
          entered();
          await wait;
          return graph.repoPath;
        });
      }
      const lockApp = stage === 'external-cache' ? appFor(conn) : app;
      const pendingFork = app.request('nodes/target/fork');
      try {
        await vi.waitFor(() => expect(entered).toHaveBeenCalledOnce());
        expect((await lockApp.request(lockRoute,'PUT',selection(graph))).status).toBe(200);
        if (stage === 'creation-and-clear') {
          expect((await lockApp.request(lockRoute,'PUT', {
            ...selection(graph), binding: null, expectedBindingRevision: 1,
          })).status).toBe(200);
        }
      } finally {
        release();
      }
      const response = await pendingFork;
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining('document lock changed') });
      expect(app.turns).not.toHaveBeenCalled();
      expect(app.events.filter((e) => e.type === 'graph.patched').flatMap((e) => e.upsertNodes ?? [])
        .some((node) => node.id.startsWith('target_fork_'))).toBe(false);
      if (stage === 'workspace') {
        expect(createWorktree).not.toHaveBeenCalled();
        expect(removeWorktree).not.toHaveBeenCalled();
      } else {
        expect(createWorktree).toHaveBeenCalledOnce();
        expect(removeWorktree).toHaveBeenCalledExactlyOnceWith(graph.repoPath,'fresh-unpublished-synthetic-checkout');
      }
      conn.close();
      const reopened = appFor(open());
      const saved = await reopened.detail();
      expect(saved.graph!.nodes.map((node) => node.id)).toEqual(['source','target','previous_fork_kept']);
      expect(saved.graph!.edges).toEqual([expect.objectContaining({ id:'source-link' })]);
      const savedReview = saved.graph!.nodes[1]!;
      expect(savedReview.reviewDocumentBindingRevision).toBe(stage === 'creation-and-clear' ? 2 : 1);
      expect(savedReview.reviewDocumentInput?.revisionId).toBe(stage === 'creation-and-clear' ? undefined : 'saved-v1');
      expect(saved.runs).toEqual({});
    },
  );

  it('publishes an otherwise ordinary unlocked Review fork with its existing legacy context semantics', async () => {
    const conn = open();
    const graph = document(conn);
    const createWorktree = vi.fn(async () => ({ worktreePath: 'synthetic-worktree' }));
    const removeWorktree = vi.fn(async () => {});
    const worktrees = { createWorktree, removeWorktree } as unknown as WorktreeManager;
    const app = appFor(conn, { worktrees, planFirst: true });
    const response = await app.request('nodes/target/fork');
    expect(response.status).toBe(201);
    const { node: fork } = await response.json() as { node: GraphNode };
    expect(fork.type).toBe('review');
    expect(fork.reviewDocumentInput).toBeUndefined();
    expect(createWorktree).toHaveBeenCalledExactlyOnceWith(graph.repoPath,graph.taskId,fork.id);
    expect(removeWorktree).not.toHaveBeenCalled();
    const saved = (await app.detail()).graph!;
    expect(saved.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'target', target: fork.id, edgeKind: 'derives' }),
      expect.objectContaining({ source: 'source', target: fork.id, edgeKind: 'context', payloadMode: 'full' }),
    ]));
    expect(compileNodeContext(saved,fork.id).slices[0]?.content).toContain(v2);
    expect(app.turns).not.toHaveBeenCalled();
  });

  it('refuses to shorten the locked version just to fit the normal context budget', async () => {
    const conn = open();
    const graph = document(conn, { budgetTokens: 10, original: 'Synthetic archived document. '.repeat(20) });
    const app = appFor(conn);
    expect((await app.request(lockRoute, 'PUT', selection(graph))).status).toBe(200);
    expect((await app.detail()).graph!.nodes[1]!.reviewDocumentInput?.revisionId).toBe('saved-v1');
    const response = await app.request('graph/run');
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: 'budget-insufficient' });
    expect(app.turns).not.toHaveBeenCalled();
  });
});
