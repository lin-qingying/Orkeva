import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Response, fetch as undiciFetch } from 'undici';
import { ToolRegistry, formatCompiledContextXml } from '@orkeva/core';
import {
  AppSettingsSchema, GraphSchema, ProjectSchema, ProviderConfigSchema, ProviderModelEntrySchema,
  TaskDetailResponseSchema, TaskSummarySchema, type WireProtocol,
} from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';

// Keep provider serialization and outbound preflight live; the last local
// fetch entry is inert, with no DNS lookup, dispatcher use, or socket.
vi.mock('undici', async (importOriginal) => ({
  ...await importOriginal<typeof import('undici')>(), fetch: vi.fn(),
}));

let directory: string;
const connections: Array<() => void> = [];
const gateway = vi.mocked(undiciFetch);

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-chat-assembly-'));
  gateway.mockReset().mockImplementation(async () => reply());
});
afterEach(() => {
  for (const close of connections.splice(0)) close();
  fs.rmSync(directory, { recursive: true, force: true });
});

function reply(response = new Response(JSON.stringify({
  choices: [{ message: { content: 'Synthetic answer' } }],
}))) {
  return response;
}

function service({ budgetTokens = 16000, extraBody, maxRetries = 0, protocol = 'chat', taskId = 'task', proxyUrl }: {
  budgetTokens?: number; extraBody?: string; maxRetries?: number; protocol?: WireProtocol; taskId?: string; proxyUrl?: string;
} = {}) {
  vi.stubEnv('ORKEVA_DATA_DIR', directory);
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  connections.push(() => db.close());
  const graphs = new SqliteGraphRepository(db);
  const tasks = new SqliteTaskRepository(db);
  const projects = new SqliteProjectRepository(db);
  const graph = GraphSchema.parse({
    id: `graph-${taskId}`, taskId, repoPath: directory, title: 'Synthetic graph', rootGoal: 'Review menu',
    nodes: [
      { id: 'menu', type: 'explore', title: 'Menu', prompt: '', status: 'completed', position: { x: 0, y: 0 },
        artifact: { summary: 'Existing listing', files: [{ path: 'lunch-menu-with-long-name.txt', role: 'read' }] } },
      { id: 'duplicate', type: 'explore', title: 'Menu', prompt: '', status: 'completed', position: { x: 1, y: 0 },
        artifact: { summary: 'Existing listing', files: [{ path: 'lunch-menu-with-long-name.txt', role: 'read' }] } },
      { id: 'consumer', type: 'review', title: 'Consumer', prompt: 'Check the menu', position: { x: 2, y: 0 },
        config: { budgetTokens, toolPermissions: 'read-only' } },
    ],
    edges: [
      { id: 'requested-files', source: 'menu', target: 'consumer', payloadMode: 'files' },
      { id: 'unrequested-files', source: 'duplicate', target: 'consumer', payloadMode: 'files', enabled: false },
    ],
    createdAt: 1, updatedAt: 1,
  });
  projects.save(ProjectSchema.parse({ id: 'project', name: 'Fixture', repoPath: directory, createdAt: 1, updatedAt: 1 }));
  tasks.save(TaskSummarySchema.parse({ id: taskId, projectId: 'project', title: 'Fixture', status: 'idle', createdAt: 1, updatedAt: 1 }));
  graphs.saveGraph(graph);
  const settings = () => AppSettingsSchema.parse({ canvas: { executionMode: 'autopilot' }, guardrails: { autoGitCheckpoint: false } });
  const bus = { emit: vi.fn() };
  const llm = new MultiProtocolLlmClient({} as LocalProviderStore, settings);
  const provider = ProviderConfigSchema.parse({
    id: 'fixture', name: 'Local fixture', streamEnabled: false, maxRetries, maxConcurrency: 1, extraBody,
    proxyMode: proxyUrl ? 'custom' : 'direct', proxyUrl,
  });
  vi.spyOn(llm, 'resolveTarget').mockReturnValue({
    provider, protocol, keys: [], baseUrl: 'https://fixture.invalid', model: ProviderModelEntrySchema.parse({ id: 'mock' }),
  });
  const scheduler = new WaveScheduler(new NodeRunner(llm, new ToolRegistry(), bus), graphs, tasks, bus, settings, projects);
  const graphService = new GraphService(graphs, tasks, bus, scheduler, settings, undefined, undefined, projects);
  const projectService = { getProject: (id: string) => projects.getById(id) } as unknown as ProjectService;
  const taskService = new TaskService(tasks, graphs, projectService, graphService, bus);
  const app = createTaskRoutes(taskService, {} as ChatOrchestratorService, graphService);
  const post = (suffix: string) => app.request(`/${taskId}/${suffix}`, { method: 'POST' });
  const settled = () => vi.waitFor(() => expect(scheduler.hasActiveWave(taskId)).toBe(false));
  async function detail() {
    const response = await app.request(`/${taskId}`);
    expect(response.status).toBe(200);
    const loaded = TaskDetailResponseSchema.parse(await response.json());
    const id = loaded.graph!.nodes.find(n => n.id === 'consumer')!.latestRunId!;
    return loaded.runs[id]!;
  }
  async function run() {
    expect((await post('graph/run')).status).toBe(200);
    await settled();
    return detail();
  }
  return { run, post, settled, graph, provider, graphs, llm, detail };
}

function body(call = 0): Record<string, unknown> {
  const actual = gateway.mock.calls[call]?.[1]?.body;
  expect(typeof actual).toBe('string');
  return JSON.parse(actual as string) as Record<string, unknown>;
}

function user(request: Record<string, unknown>) {
  const contents = request.messages as { role: string; content: string }[];
  return contents.find(m => m.role === 'user')?.content;
}

function responsesFrames(...events: object[]) {
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''));
}
function responsesReply() {
  return responsesFrames({ type: 'response.output_text.delta', delta: 'Synthetic answer' },
    { type: 'response.completed', response: { status: 'completed' } });
}
function responsesText(request: Record<string, unknown>) {
  const items = request.input as { role?: string; content?: string }[];
  return items.find(m => m.role === 'user')?.content;
}

describe('Chat Completions: the first local assembly of a graph turn', () => {
  it('normal files edge reaches the actual adapter local JSON but the identical unconnected file does not', async () => {
    const run = await service().run();
    const request = body();
    expect(run.status).toBe('completed');
    expect(run.compiledContext.slices.map(s => s.edgeId)).toEqual(['requested-files']);
    expect(user(request)).toContain(formatCompiledContextXml(run.compiledContext));
    expect(user(request)).toContain('// lunch-menu-with-long-name.txt [read]');
    expect(user(request)).not.toContain('node="duplicate"');
    expect(JSON.stringify(request)).not.toMatch(/firstChatRequest|chatAssemblyProbe|requested-files/);
    expect(run.inputManifest?.sent).toBe('not-instrumented');
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBe('retained');
  });

  it('an existing override replaces the assembled graph user slot although the runner still records a return', async () => {
    const replacement = [{ role: 'user', content: 'Synthetic override' }];
    const run = await service({ extraBody: JSON.stringify({ messages: replacement }) }).run();
    expect(run.compiledContext.slices.map(s => s.edgeId)).toEqual(['requested-files']);
    expect(body().messages).toEqual(replacement);
    expect(run.inputManifest?.handoffs[0]?.adapterReturned).toBe(true);
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBe('replaced');
  });

  it('a byte-identical override still replaces the originating array rather than keeping an edge identity', async () => {
    await service({ taskId: 'baseline' }).run();
    const origin = body().messages;
    const run = await service({ taskId: 'replace', extraBody: JSON.stringify({ messages: origin }) }).run();
    expect(body(1).messages).toEqual(origin);
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBe('replaced');
    expect(run.compiledContext.slices.map(s => s.edgeId)).toEqual(['requested-files']);
  });

  it('retains the first local assembly for a retried turn without labeling its later body', async () => {
    const fixture = service({ maxRetries: 1 });
    gateway.mockImplementationOnce(async () => {
      fixture.provider.extraBody = JSON.stringify({ messages: [{ role: 'user', content: 'Retry override' }] });
      return new Response('', { status: 503 });
    });
    const run = await fixture.run();
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(user(body(0))).toContain('lunch-menu-with-long-name.txt');
    expect(user(body(1))).toBe('Retry override');
    expect(run.inputManifest?.handoffs.map(h => [h.turn, h.firstChatRequest, h.adapterReturned]))
      .toEqual([[1, 'retained', true]]);
    expect(JSON.stringify(run.inputManifest)).not.toMatch(/Retry override|fixture[.]invalid|lunch-menu/);
  });

  it('keeps two real Chat turns distinct after a harmless tool reply', async () => {
    const fixture = service();
    gateway.mockImplementationOnce(async () => {
      fixture.provider.extraBody = JSON.stringify({ messages: [{ role: 'user', content: 'Different turn' }] });
      return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{
        id: 'tool-1', function: { name: 'fixture_unavailable', arguments: '{}' },
      }] } }] }));
    });
    const run = await fixture.run();
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(user(body(0))).toContain('lunch-menu-with-long-name.txt');
    expect(user(body(1))).toBe('Different turn');
    expect(run.inputManifest?.handoffs.map(h => [h.turn, h.firstChatRequest]))
      .toEqual([[1, 'retained'], [2, 'replaced']]);
  });

  it('does not report a local request when outbound dispatcher preparation fails', async () => {
    // SOCKS is an unsupported transport choice and is rejected before the inert fetch.
    const run = await service({ proxyUrl: 'socks5://fixture.invalid:9999' }).run();
    expect(run.status).toBe('failed');
    expect(gateway).not.toHaveBeenCalled();
    expect(run.inputManifest?.handoffs[0]).toMatchObject({ adapter: 'text', adapterReturned: false });
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBeUndefined();
  });

  it('does not report a local request when the fetch invocation itself throws synchronously', async () => {
    gateway.mockImplementationOnce(() => { throw new Error('Synthetic local startup failure'); });
    const run = await service().run();
    expect(run.status).toBe('failed');
    expect(gateway).toHaveBeenCalledTimes(1);
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBeUndefined();
  });

  it('records local preparation even if fetch rejects later, not as a response or delivery', async () => {
    gateway.mockRejectedValueOnce(new Error('Synthetic request failed after preparation'));
    const run = await service().run();
    expect(run.status).toBe('failed');
    expect(run.inputManifest?.handoffs[0]).toMatchObject({ adapterReturned: false, firstChatRequest: 'retained' });
    expect(run.inputManifest?.sent).toBe('not-instrumented');
  });

  it.each(['chat', 'responses'] as const)('does not backfill a %s run stopped while waiting for the provider slot', async (protocol) => {
    const fixture = service({ protocol });
    const field = protocol === 'chat' ? 'firstChatRequest' : 'firstResponsesRequest';
    const answer = protocol === 'chat' ? reply : responsesReply;
    gateway.mockImplementation(async () => answer());
    const calls = vi.spyOn(fixture.llm, 'streamTurn');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    gateway.mockImplementationOnce(async () => { await held; return answer(); });
    const competingTurn = fixture.llm.streamTurn({
      target: fixture.llm.resolveTarget(), messages: [{ role: 'user', content: 'Synthetic slot holder' }],
    });
    try {
      await vi.waitFor(() => expect(gateway).toHaveBeenCalledTimes(1));
      expect((await fixture.post('graph/run')).status).toBe(200);
      await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(2));
      expect((await fixture.post('graph/stop')).status).toBe(200);
      await vi.waitFor(async () => expect((await fixture.detail()).status).toBe('stale'));
      const stopped = await fixture.detail();
      expect(stopped.inputManifest?.handoffs[0]).toMatchObject({ adapter: 'text', adapterReturned: false });
      expect(stopped.inputManifest?.handoffs[0]?.[field]).toBeUndefined();
      expect(gateway).toHaveBeenCalledTimes(1);
    } finally {
      release();
      await competingTurn;
    }
    const later = await fixture.run();
    expect(later.inputManifest?.handoffs[0]?.[field]).toBe('retained');
    expect(gateway).toHaveBeenCalledTimes(2);
  });

  it('keeps overlapping distinct graph runs separate even when the same provider ID is used', async () => {
    const first = service({ taskId: 'first' });
    const second = service({ taskId: 'second', extraBody: JSON.stringify({ messages: [{ role: 'user', content: 'Second only' }] }) });
    const [unchanged, replaced] = await Promise.all([first.run(), second.run()]);
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(unchanged.id).not.toBe(replaced.id);
    expect(unchanged.inputManifest?.handoffs[0]?.firstChatRequest).toBe('retained');
    expect(replaced.inputManifest?.handoffs[0]?.firstChatRequest).toBe('replaced');
    for (const run of [unchanged, replaced]) {
      const task = run === unchanged ? first : second;
      expect(task.graphs.listRuns(task.graph.id)[run.id]).toEqual(run);
    }
  });

  it('does not change a saved local record when the node is rerun with a replacement', async () => {
    const fixture = service();
    const previous = await fixture.run();
    fixture.provider.extraBody = JSON.stringify({ messages: [{ role: 'user', content: 'New run only' }] });
    expect((await fixture.post('nodes/consumer/rerun')).status).toBe(200);
    await fixture.settled();
    const next = await fixture.detail();
    expect(previous.id).not.toBe(next.id);
    expect(next.inputManifest?.handoffs[0]?.firstChatRequest).toBe('replaced');
    expect(fixture.graphs.listRuns(fixture.graph.id)[previous.id]).toEqual(previous);
    expect(previous.inputManifest?.handoffs[0]?.firstChatRequest).toBe('retained');
  });

  it('compiles a short packet without inventing the material dropped by the compiler budget', async () => {
    const run = await service({ budgetTokens: 1 }).run();
    expect(run.compiledContext.slices).toEqual([]);
    expect(run.inputManifest?.resolved).toEqual([{
      edgeId: 'requested-files', projection: 'files', compiler: 'budget-omitted',
    }]);
    expect(user(body())).not.toContain('lunch-menu-with-long-name.txt');
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBe('retained');
  });
});

describe('Responses local request structure (terminal fetch is inert)', () => {
  it('passes the original compiled user item and an explicit files edge to the standard input array', async () => {
    gateway.mockImplementation(async () => responsesReply());
    const run = await service({ protocol: 'responses' }).run();
    expect(run.status).toBe('completed');
    expect(responsesText(body())).toContain(formatCompiledContextXml(run.compiledContext));
    expect(responsesText(body())).toContain('// lunch-menu-with-long-name.txt [read]');
    expect(responsesText(body())).not.toContain('node="duplicate"');
    expect(body()).not.toHaveProperty('previous_response_id');
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBeUndefined();
    expect(run.inputManifest?.sent).toBe('not-instrumented');
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBe('retained');
    expect(JSON.stringify(body())).not.toMatch(/responsesAssemblyProbe|firstResponsesRequest|requested-files/);
  });

  it('keeps the old files compilation when extraBody.input discards the actual user item', async () => {
    gateway.mockImplementation(async () => responsesReply());
    const replacement = [{ role: 'user', content: 'Synthetic Responses override' }];
    const run = await service({ protocol: 'responses', extraBody: JSON.stringify({ input: replacement }) }).run();
    expect(run.compiledContext.slices.map(s => s.edgeId)).toEqual(['requested-files']);
    expect(body().input).toEqual(replacement);
    expect(run.inputManifest?.handoffs[0]?.adapterReturned).toBe(true);
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBe('replaced');
  });

  it('can replace the original input array with identical serialized bytes', async () => {
    gateway.mockImplementation(async () => responsesReply());
    await service({ protocol: 'responses', taskId: 'response-a' }).run();
    const copy = body().input;
    const replaced = await service({ protocol: 'responses', taskId: 'response-b', extraBody: JSON.stringify({ input: copy }) }).run();
    expect(replaced.inputManifest?.handoffs[0]?.firstResponsesRequest).toBe('replaced');
    expect(gateway.mock.calls[1]?.[1]?.body).toBe(gateway.mock.calls[0]?.[1]?.body);
  });

  it('the standard adapter does not append paths omitted by the local compiler budget', async () => {
    gateway.mockImplementation(async () => responsesReply());
    const run = await service({ protocol: 'responses', budgetTokens: 1 }).run();
    expect(run.compiledContext.slices).toEqual([]);
    expect(responsesText(body())).not.toContain('lunch-menu-with-long-name.txt');
    expect(run.inputManifest?.resolved[0]?.compiler).toBe('budget-omitted');
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBe('retained');
  });

  it('retains a budget-clipped packet as built, without asserting complete file material', async () => {
    gateway.mockImplementation(async () => responsesReply());
    const run = await service({ protocol: 'responses', budgetTokens: 10 }).run();
    expect(run.compiledContext.slices[0]?.truncated).toBe(true);
    expect(responsesText(body())).toContain(formatCompiledContextXml(run.compiledContext));
    expect(responsesText(body())).not.toContain('lunch-menu-with-long-name.txt');
    expect(run.inputManifest?.resolved[0]?.compiler).toBe('budget-truncated');
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBe('retained');
  });

  it.each([
    { previous_response_id: 'synthetic-earlier-response' },
    { conversation: 'synthetic-conversation' },
    { truncation: 'auto' },
    { prompt: { id: 'synthetic-template' } },
    { store: false },
    { input: [{ role: 'user', content: 'Plain override' }], previous_response_id: 'synthetic-earlier-response' },
  ])('out-of-scope local requests forward configured options as-is (%j)', async (extra) => {
    gateway.mockImplementation(async () => responsesReply());
    const run = await service({ protocol: 'responses', extraBody: JSON.stringify(extra) }).run();
    expect(run.status).toBe('completed');
    expect(body()).toMatchObject(extra);
    if (!extra.input) expect(responsesText(body())).toContain('lunch-menu-with-long-name.txt');
    expect(run.inputManifest?.handoffs[0]?.firstChatRequest).toBeUndefined();
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBeUndefined();
  });

  it.each([
    [{ type: 'item_reference', id: 'local-fixture-reference' }],
    [{ role: 'user', content: [{ type: 'input_file', file_id: 'local-fixture-file' }] }],
    [{ role: 'user', content: [{ type: 'input_text', text: 'Text in a different shape' }] }],
  ])('does not record a non-whitelisted override item shape (%j)', async (inputItem) => {
    gateway.mockImplementation(async () => responsesReply());
    const input = [inputItem];
    const run = await service({ protocol: 'responses', extraBody: JSON.stringify({ input }) }).run();
    expect(run.status).toBe('completed');
    expect(body().input).toEqual(input);
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBeUndefined();
  });

  it('does not backfill after an out-of-scope first request, even when its retry is supported', async () => {
    const fixture = service({ protocol: 'responses', maxRetries: 1, extraBody: '{"previous_response_id":"fixture"}' });
    gateway.mockImplementation(async () => responsesReply());
    gateway.mockImplementationOnce(async () => {
      fixture.provider.extraBody = '{}';
      return new Response('', { status: 503 });
    });
    const run = await fixture.run();
    expect(run.status).toBe('completed');
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(body(0)).toHaveProperty('previous_response_id');
    expect(body(1)).not.toHaveProperty('previous_response_id');
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBeUndefined();
  });

  it('allows evidence for a fresh run without rewriting a saved local preflight failure', async () => {
    const fixture = service({ protocol: 'responses', maxRetries: 0, proxyUrl: 'socks5://fixture.invalid:1000' });
    const run = await fixture.run();
    expect(run.status).toBe('failed');
    expect(gateway).not.toHaveBeenCalled();
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBeUndefined();
    // A new permissible run has real local evidence; it must not update the bad one.
    fixture.provider.proxyMode = 'direct';
    gateway.mockImplementation(async () => responsesReply());
    expect((await fixture.post('nodes/consumer/rerun')).status).toBe(200);
    await fixture.settled();
    expect((await fixture.detail()).inputManifest?.handoffs[0]?.firstResponsesRequest).toBe('retained');
    expect(fixture.graphs.listRuns(fixture.graph.id)[run.id]).toEqual(run);
  });

  it('does not record a synchronous local invocation failure', async () => {
    gateway.mockImplementationOnce(() => { throw new Error('Synthetic local startup failure'); });
    const run = await service({ protocol: 'responses' }).run();
    expect(run.status).toBe('failed');
    expect(gateway).toHaveBeenCalledTimes(1);
    expect(run.inputManifest?.handoffs[0]?.firstResponsesRequest).toBeUndefined();
  });

  it('distinguishes a normal local fetch call followed by rejection from delivery', async () => {
    gateway.mockRejectedValueOnce(new Error('Synthetic local preparation then failure'));
    const run = await service({ protocol: 'responses' }).run();
    expect(run.status).toBe('failed');
    expect(run.inputManifest?.handoffs[0]).toMatchObject({ adapterReturned: false, firstResponsesRequest: 'retained' });
    expect(run.inputManifest?.sent).toBe('not-instrumented');
  });

  it('the later standard tool turn still assembles the full input list without a continuation ID', async () => {
    gateway.mockImplementation(async () => responsesReply());
    gateway.mockResolvedValueOnce(responsesFrames(
      { type: 'response.output_item.done', item: { type: 'function_call',
        name: 'fixture_unavailable', arguments: '{}', call_id: 'local-tool' } },
      { type: 'response.completed', response: { status: 'completed', id: 'synthetic-first-id' } },
    ));
    const run = await service({ protocol: 'responses' }).run();
    expect(run.status).toBe('completed');
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(responsesText(body(1))).toBe(responsesText(body(0)));
    expect(body(1)).not.toHaveProperty('previous_response_id');
    expect(body(1).input).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'function_call_output' })]));
    expect(run.inputManifest?.handoffs.map(h => [h.turn, h.firstResponsesRequest]))
      .toEqual([[1, 'retained'], [2, 'retained']]);
  });
});
