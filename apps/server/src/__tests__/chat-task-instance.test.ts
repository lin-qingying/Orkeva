import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TaskRepository, WorkspaceFsPort } from '@orkeva/core';
import {
  AppSettingsSchema, CHAT_TASK_INSTANCE_CHANGED, CHAT_TURN_CANCELLED, ChatActivitySchema, ChatMessageSchema, ProviderConfigSchema, TaskSummarySchema,
  type TaskSummary,
} from '@orkeva/shared';
import type { LlmTurnResult, MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { createTaskRoutes } from '../routes/tasks.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { ChatWakeups } from '../services/chat-wakeups.js';
import type { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

afterEach(() => vi.restoreAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const response = (text: string, toolCalls: LlmTurnResult['toolCalls'] = []): LlmTurnResult => ({
  text, thinking: '', toolCalls, usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  modelUsed: 'fake/m', providerId: 'fake',
});
const actions = ['send', 'edit', 'regenerate'] as const;
type Action = typeof actions[number];

function setup(options: { createdAt?: number; attachment?: boolean } = {}) {
  const taskId = 'same-uuid', oldAt = 10, revision = 2;
  const project = {id: 'fixture-project', createdAt: 1};
  const attachment = { kind: 'file', label: 'Fixture note', value: 'never-read-real.txt', source: {kind: 'project-file', projectId: project.id, projectCreatedAt: project.createdAt} };
  const makeTask = (createdAt: number): TaskSummary => TaskSummarySchema.parse({
    id: taskId, projectId: project.id, title: 'Synthetic task', status: 'idle', model: 'fake/m', createdAt, updatedAt: createdAt,
  });
  const history = (tag: string) => [
    ChatMessageSchema.parse({ id: 'u1', taskId, role: 'user', content: `${tag} question`, createdAt: 100,
      ...(options.attachment ? { attachments: [attachment] } : {}) }),
    ChatMessageSchema.parse({ id: 'a1', taskId, role: 'assistant', content: `${tag} answer`, createdAt: 101 }),
  ];
  let task = makeTask(options.createdAt ?? oldAt);
  let messages = history(task.createdAt === oldAt ? 'old' : 'replacement');
  let currentRevision = revision;
  const getById = vi.fn((id: string) => id === taskId ? task : null);
  const repo: TaskRepository = {
    getById,
    save: vi.fn(next => { task = next; }),
    list: () => [task],
    delete: vi.fn(() => true),
    listMessages: () => messages,
    getChatHistory: () => ({ revision: currentRevision, messages: [...messages] }),
    appendMessage: vi.fn(message => { messages = [...messages, message]; return ++currentRevision; }),
    replaceChatHistoryTail: vi.fn((_id, expectedRevision, fromId, replacement) => {
      const start = fromId === null ? messages.length : messages.findIndex(message => message.id === fromId);
      if (expectedRevision !== currentRevision || start === -1) return null;
      messages = [...messages.slice(0, start), ...replacement];
      return { revision: ++currentRevision, messages: [...messages] };
    }),
  };
  const replaceInstance = () => {
    // Deliberately reuse UUID, same revision and message IDs, leaving only
    // the authoritative creation timestamp as the distinguishing identity.
    task = makeTask(oldAt + 1); messages = history('replacement'); currentRevision = revision;
  };
  const started = deferred<Parameters<MultiProtocolLlmClient['streamTurn']>[0]>();
  const model = deferred<LlmTurnResult>();
  const streamTurn = vi.fn((args: Parameters<MultiProtocolLlmClient['streamTurn']>[0]) => {
    started.resolve(args); return model.promise;
  });
  const provider = ProviderConfigSchema.parse({ id: 'fake', name: 'Fake', models: [{ id: 'm', capabilities: { toolCall: true } }] });
  const graph = {
    requireWorkspace: vi.fn(() => ({ repoPath: '/never-access-workspace', project, graph: null })),
    getGraph: vi.fn(() => null), getRuns: vi.fn(() => ({})),
    setPlanReview: vi.fn(), batchCreateNodes: vi.fn(), runPendingOrStale: vi.fn(), pause: vi.fn(),
  };
  const bus = { emit: vi.fn() };
  const file = deferred<string>();
  const reading = deferred<void>();
  const fsPort = { readFilePreview: vi.fn(() => { reading.resolve(); return file.promise.then(content => ({content,truncated:false})); }) };
  const chat = new ChatOrchestratorService(repo, graph as unknown as GraphService,
    { resolveTarget: () => ({ provider, model: provider.models[0]!, protocol: 'chat', baseUrl: 'http://never.invalid', keys: [] }), streamTurn } as unknown as MultiProtocolLlmClient,
    bus, fsPort as unknown as WorkspaceFsPort, {} as never, { listPublic: () => [] } as never,
    () => AppSettingsSchema.parse({}), undefined, async () => '/never-access-workspace',
  );
  const router = createTaskRoutes({} as TaskService, chat, graph as unknown as GraphService);
  const post = (action: Action, body: Record<string, unknown> = {}) => router.request(
    '/'+taskId+'/messages'+(action === 'regenerate' ? '/a1/regenerate' : ''), {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...(action !== 'regenerate' ? { content: 'Synthetic requested question', attachments: options.attachment ?
          [attachment] : [] } : {}),
        ...(action === 'edit' ? { replaceFromMessageId: 'u1' } : {}),
        ...(action !== 'send' ? { expectedChatRevision: revision } : {}),
        ...body,
      }),
    });
  return { taskId, oldAt, revision, makeTask, repo, getById, replaceInstance, graph, bus,
    abort: (body: Record<string, unknown>) => router.request('/'+taskId+'/messages/abort', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    activity: () => router.request('/'+taskId+'/messages/activity', { method: 'GET' }),
    started: started.promise, streamTurn, model, reading: reading.promise, file, fsPort, post, chat,
    history: () => repo.getChatHistory!(taskId)! };
}

function expectNoDispatch(f: ReturnType<typeof setup>) {
  expect(f.graph.requireWorkspace).not.toHaveBeenCalled();
  expect(f.graph.setPlanReview).not.toHaveBeenCalled();
  expect(f.graph.batchCreateNodes).not.toHaveBeenCalled();
  expect(f.repo.appendMessage).not.toHaveBeenCalled();
  expect(f.repo.replaceChatHistoryTail).not.toHaveBeenCalled();
  expect(f.streamTurn).not.toHaveBeenCalled();
  expect(f.fsPort.readFilePreview).not.toHaveBeenCalled();
  expect(f.bus.emit).not.toHaveBeenCalled();
}

describe('chat request task-instance preconditions', () => {
  it.each(actions)('rejects stale %s before reserving wakeup or touching same-ID replacement', async action => {
    const f = setup({ createdAt: 11 });
    const user = vi.spyOn(ChatWakeups.prototype, 'user');
    const prior = f.history();
    f.model.resolve(response('Must never run'));
    const result = await f.post(action, { expectedTaskCreatedAt: f.oldAt });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ error: expect.stringContaining('任务实例已变更'), code: CHAT_TASK_INSTANCE_CHANGED });
    expect(user).not.toHaveBeenCalled();
    expectNoDispatch(f);
    expect(f.history()).toEqual(prior);
  });

  it.each(actions)('rechecks %s at execution after request admission', async action => {
    const f = setup({ createdAt: 11 });
    // Admission saw the old task; the authoritative read when the wakeup
    // executes now sees a replacement with the same UUID/revision.
    f.getById.mockReturnValueOnce(f.makeTask(f.oldAt));
    const user = vi.spyOn(ChatWakeups.prototype, 'user');
    const prior = f.history();
    f.model.resolve(response('Must never run'));
    const result = await f.post(action, { expectedTaskCreatedAt: f.oldAt });
    expect(result.status).toBe(409);
    expect(await result.json()).toMatchObject({ code: CHAT_TASK_INSTANCE_CHANGED });
    expect(user).toHaveBeenCalledTimes(1);
    expectNoDispatch(f);
    expect(f.history()).toEqual(prior);
  });

  it.each(actions)('accepts matching %s, preserving optional old-client protocol', async action => {
    for (const useGuard of [false, true]) {
      const f = setup();
      f.model.resolve(response('Synthetic accepted answer'));
      const result = await f.post(action, useGuard ? { expectedTaskCreatedAt: f.oldAt } : {});
      expect(result.status).toBe(200);
      expect(f.streamTurn).toHaveBeenCalledTimes(1);
      expect(f.history().messages.at(-1)?.content).toBe('Synthetic accepted answer');
    }
  });

  it.each(['edit', 'regenerate'] as const)('keeps stale revision semantics for a matching task on %s', async action => {
    const f = setup();
    f.model.resolve(response('Must never run'));
    const result = await f.post(action, { expectedTaskCreatedAt: f.oldAt, expectedChatRevision: f.revision - 1 });
    expect(result.status).toBe(409);
    const body = await result.json();
    expect(body).toMatchObject({ error: expect.stringContaining('聊天记录已更新') });
    expect(body).not.toHaveProperty('code');
    expect(f.repo.appendMessage).not.toHaveBeenCalled();
    expect(f.streamTurn).not.toHaveBeenCalled();
  });

  it.each(actions)('never submits %s to a replacement while reading attachments', async action => {
    const f = setup({ attachment: true });
    const pending = f.post(action, { expectedTaskCreatedAt: f.oldAt });
    await f.reading;
    f.replaceInstance();
    const prior = f.history();
    f.bus.emit.mockClear();
    f.model.resolve(response('Must never run'));
    f.file.resolve('Synthetic old file fragment');
    expect((await pending).status).toBe(409);
    expect(f.streamTurn).not.toHaveBeenCalled();
    expect(f.repo.replaceChatHistoryTail).not.toHaveBeenCalled();
    expect(f.bus.emit).not.toHaveBeenCalled();
    expect(f.history()).toEqual(prior);
  });

  it.each(actions)('suppresses obsolete %s model deltas, tool calls and commits after replacement', async action => {
    const f = setup();
    const pending = f.post(action, { expectedTaskCreatedAt: f.oldAt });
    const request = await f.started;
    f.replaceInstance();
    const prior = f.history();
    f.bus.emit.mockClear();
    request.onTextDelta?.('Old streaming text that must not appear on replacement');
    f.model.resolve(response('Old reply', [{ id: 'old-call', name: 'create_nodes',
      argumentsJson: JSON.stringify({ nodes: [{ type: 'code', title: 'Must not run' }] }) }]));
    expect((await pending).status).toBe(409);
    expect(f.streamTurn).toHaveBeenCalledTimes(1);
    expect(request.abortSignal?.aborted).toBe(true);
    expect(f.graph.batchCreateNodes).not.toHaveBeenCalled();
    expect(f.repo.replaceChatHistoryTail).not.toHaveBeenCalled();
    expect(f.bus.emit).not.toHaveBeenCalled();
    expect(f.history()).toEqual(prior);
  });

  it.each(actions)('does not interrupt an existing current background turn on a stale %s', async action => {
    const f = setup({ createdAt: 11 });
    const background = f.chat.handleDecisionResolved({ taskId: f.taskId, nodeId: 'synthetic-node',
      summary: 'Fixture decision', isCurrent: () => true });
    const request = await f.started;
    const stale = await f.post(action, { expectedTaskCreatedAt: f.oldAt });
    expect(stale.status).toBe(409);
    expect(request.abortSignal?.aborted).toBe(false);
    f.model.resolve(response('Current background answer'));
    await background;
    expect(f.streamTurn).toHaveBeenCalledTimes(1);
    expect(f.history().messages.at(-1)?.content).toBe('Current background answer');
  });

  it.each(actions)('rejects malformed instance value in %s without calling service', async action => {
    const f = setup();
    f.model.resolve(response('Must never run'));
    expect((await f.post(action, { expectedTaskCreatedAt: '10' })).status).toBe(400);
    expectNoDispatch(f);
  });
});

describe('scoped chat stop receipts', () => {
  const turn = '1'.repeat(32), other = '2'.repeat(32);
  it('owns attachment preparation, rejects loose/wrong leases, and records no invented assistant reply', async () => {
    const f = setup({ attachment: true });
    const pending = f.post('send', { expectedTaskCreatedAt: f.oldAt, chatTurnId: turn });
    await f.reading;
    const observed = ChatActivitySchema.parse((await (await f.activity()).json() as { chatActivity: unknown }).chatActivity);
    expect(observed).toMatchObject({ taskId: f.taskId, taskCreatedAt: f.oldAt, turn: { chatTurnId: turn, phase: 'running' } });
    expect((await f.abort({})).status).toBe(400);
    expect((await f.abort({ expectedTaskCreatedAt: f.oldAt, chatTurnId: other })).status).toBe(409);
    expect((await f.abort({ expectedTaskCreatedAt: f.oldAt + 1, chatTurnId: turn })).status).toBe(409);
    const request = { expectedTaskCreatedAt: f.oldAt, chatTurnId: turn };
    const receipt = { ok: true, status: 'requested', taskId: f.taskId, taskCreatedAt: f.oldAt, chatTurnId: turn };
    expect(await (await f.abort(request)).json()).toEqual(receipt);
    expect(await (await f.abort(request)).json()).toEqual(receipt);
    const stopping = ChatActivitySchema.parse((await (await f.activity()).json() as { chatActivity: unknown }).chatActivity);
    expect(stopping).toMatchObject({ turn: { chatTurnId: turn, phase: 'stop-requested' }, revision: observed.revision + 1 });
    f.file.resolve('Synthetic file');
    const reply = await pending;
    expect(reply.status).toBe(409);
    expect(await reply.json()).toMatchObject({ code: CHAT_TURN_CANCELLED });
    expect(f.streamTurn).not.toHaveBeenCalled();
    expect(f.history().messages.map(m=>m.role)).toEqual(['user','assistant','user']);
    expect((await (await f.activity()).json() as { chatActivity: unknown }).chatActivity).toMatchObject({ turn: null, endedTurnId: turn, revision: stopping.revision + 1 });
    expect((await f.abort(request)).status).toBe(409);
  });
  it('does not publish old completion or cancellation to a same-ID replacement', async () => {
    const f = setup({ attachment: true });
    const pending = f.post('send', { expectedTaskCreatedAt: f.oldAt, chatTurnId: turn });
    await f.reading;
    f.replaceInstance(); const prior = f.history();
    f.bus.emit.mockClear();
    expect((await f.abort({ expectedTaskCreatedAt: f.oldAt, chatTurnId: turn })).status).toBe(409);
    expect((await (await f.activity()).json() as { chatActivity: unknown }).chatActivity).toMatchObject({ taskCreatedAt: f.oldAt + 1, turn: null, endedTurnId: null });
    f.file.resolve('Synthetic retired file');
    expect((await pending).status).toBe(409);
    expect(f.history()).toEqual(prior);
    expect(f.streamTurn).not.toHaveBeenCalled();
    expect(f.bus.emit).not.toHaveBeenCalled();
  });
  it('internal discard while reading attachments never writes a stop/success assistant', async () => {
    const f = setup({ attachment: true });
    const pending = f.post('send', { expectedTaskCreatedAt: f.oldAt, chatTurnId: turn });
    await f.reading;
    f.chat.abortChat(f.taskId);
    f.file.resolve('Synthetic discarded attachment');
    expect((await pending).status).toBe(409);
    expect(f.streamTurn).not.toHaveBeenCalled();
    expect(f.history().messages.map(m=>m.role)).toEqual(['user','assistant','user']);
  });
});
