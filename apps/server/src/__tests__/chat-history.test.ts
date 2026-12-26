import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { AppSettingsSchema, ordinaryChatMessageId, ChatMessageSchema, GraphSchema, ProviderConfigSchema, TaskSummarySchema, WsServerEventSchema } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceFsPort } from '@orkeva/core';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import type { LlmTurnResult, MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { createTaskRoutes } from '../routes/tasks.js';
import { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import type { GraphService } from '../services/graph-service.js';
import { TaskService } from '../services/task-service.js';

const destroy: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of destroy.splice(0)) cleanup();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, bad) => { resolve = ok; reject = bad; });
  return { promise, resolve, reject };
}
function response(text: string): LlmTurnResult {
  return {
    text, thinking: '', toolCalls: [], usage: { promptTokens: 2, completionTokens: 3, totalTokens: 5 },
    modelUsed: 'fixture/m', providerId: 'fixture',
  };
}
function openFixtureDatabase(dir: string) {
  vi.stubEnv('ORKEVA_DATA_DIR', dir);
  try { return openSqliteDatabase(); } finally { vi.unstubAllEnvs(); }
}
function setup(fsPort?: Pick<WorkspaceFsPort, 'readFileSnippet'>, taskGraph: ReturnType<typeof GraphSchema.parse> | null = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-history-fixture-'));
  const { db } = openFixtureDatabase(dir);
  destroy.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const repo = new SqliteTaskRepository(db);
  const task = TaskSummarySchema.parse({
    id: 'fixture', title: 'Fixture', projectId: null, model: 'fixture/m', status: 'idle', createdAt: 10, updatedAt: 100,
  });
  repo.save(task);
  for (const [id, role, content] of [
    ['u1', 'user', 'Original prompt'], ['a1', 'assistant', 'Original response'],
    ['u2', 'user', 'A later question'], ['a2', 'assistant', 'A later answer'],
  ]) {
    repo.appendMessage(ChatMessageSchema.parse({
      id, taskId: task.id, role, content, createdAt: 100, eventKind: 'message',
    }));
  }
  const original = repo.listMessages(task.id);
  const provider = ProviderConfigSchema.parse({
    id: 'fixture', name: 'Fixture', models: [{ id: 'm', capabilities: { toolCall: false } }],
  });
  const started = deferred<Parameters<MultiProtocolLlmClient['streamTurn']>[0]>();
  const result = deferred<LlmTurnResult>();
  const streamTurn = vi.fn((args: Parameters<MultiProtocolLlmClient['streamTurn']>[0]) => {
    started.resolve(args);
    return result.promise;
  });
  const model: Pick<MultiProtocolLlmClient, 'resolveTarget' | 'streamTurn'> = {
    resolveTarget: () => ({ provider, model: provider.models[0]!, protocol: 'chat', baseUrl: 'http://model.example.invalid', keys: [] }),
    streamTurn,
  };
  const graph = {
    requireWorkspace: () => ({ repoPath: dir, project: null, graph: taskGraph }),
    getGraph: () => taskGraph,
    getRuns: () => ({}),
    cleanupTask: async () => {},
  } as unknown as GraphService;
  const bus = { emit: vi.fn() };
  const chat = new ChatOrchestratorService(
    repo, graph, model as MultiProtocolLlmClient, bus, fsPort as WorkspaceFsPort | undefined, {} as never,
    { listPublic: () => [] } as never, () => AppSettingsSchema.parse({}),
  );
  const tasks = new TaskService(repo, new SqliteGraphRepository(db), {} as never, graph, bus);
  tasks.setBeforeDeleteHook((taskId) => chat.cleanupTask(taskId));
  const router = createTaskRoutes(tasks, chat, graph);
  const initiallySeen = repo.getChatHistory(task.id)!.revision;
  const post = (suffix: string, body: Record<string, unknown> = {}) => router.request('/fixture/messages' + suffix, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(suffix.endsWith('/regenerate') || body.replaceFromMessageId
      ? { expectedChatRevision: initiallySeen, ...body }
      : body),
  });
  const ids = () => repo.listMessages(task.id).map((m) => m.id);
  return {
    dir, db, repo, task, original, chat, started: started.promise, streamTurn, model: result, bus, post, ids,
    get: (suffix = '') => router.request('/fixture' + suffix, { method: 'GET' }),
    delete: () => router.request('/fixture', { method: 'DELETE' }),
  };
}

function enqueueWave(f: ReturnType<typeof setup>) {
  const graph = GraphSchema.parse({
    id: 'g', taskId: f.task.id, title: 'Test', rootGoal: 'Review', repoPath: f.dir,
    nodes: [{ id: 'n', type: 'explore', title: 'n', prompt: 'Review',
      status: 'completed', latestRunId: 'run', position: { x: 0, y: 0 } }],
    edges: [], createdAt: 1, updatedAt: 1, status: 'completed',
  });
  return f.chat.handleWaveFrontier({
    taskId: f.task.id, graph, runs: {}, completedIds: ['n'], failedIds: [],
    openQuestions: [], pendingProposals: [],
  });
}

describe('editing and regenerating retain chat history', () => {
  it('only an explicit node ID contributes a focus hint; ordinary chat still has task context', async () => {
    const graph = GraphSchema.parse({ id: 'g', taskId: 'fixture', title: 'Task', rootGoal: 'Task goal', repoPath: '',
      nodes: [{ id: 'node-a', type: 'explore', title: 'A', prompt: 'Graph snapshot marker',
        position: { x: 0, y: 0 } }], edges: [], status: 'idle', createdAt: 1, updatedAt: 1 });
    for (const selectedNodeId of [undefined, 'node-a']) {
      const f = setup(undefined, graph);
      const turn = f.post('', { content: 'Hello', ...(selectedNodeId ? { selectedNodeId } : {}) });
      const request = await f.started;
      const system = request.messages.find(m => m.role === 'system')!.content;
      expect(system).toContain('Graph snapshot marker');
      expect(system.includes('Node focus for this turn: node-a')).toBe(Boolean(selectedNodeId));
      expect(request.messages.some(m => m.content === 'A later answer')).toBe(true);
      f.model.resolve(response('Fixture reply'));
      expect((await turn).status).toBe(200);
      expect(f.repo.listMessages(f.task.id).slice(-2).map(m => m.content)).toEqual(['Hello', 'Fixture reply']);
    }
  });

  it.each(['revision', 'anchor'] as const)('rejects stale %s without interrupting the active background reply', async kind => {
    const f = setup();
    const delivered = enqueueWave(f);
    const background = await f.started;
    const res = kind === 'revision'
      ? await f.post('/a1/regenerate', { expectedChatRevision: f.repo.getChatHistory(f.task.id)!.revision - 1 })
      : await f.post('', { content: 'Edit', attachments: [], replaceFromMessageId: 'missing' });
    f.model.resolve(response('Background answer'));
    await delivered;
    expect(res.status).toBe(409);
    expect(f.streamTurn).toHaveBeenCalledTimes(1);
    expect(background.abortSignal?.aborted).toBe(false);
    expect(f.repo.listMessages(f.task.id).map(m => m.content)).toEqual([
      ...f.original.map(m => m.content), 'Background answer',
    ]);
  });

  it.each(['edit', 'regenerate'] as const)('queues a wave until the %s revision is committed', async action => {
    const reading = deferred<void>();
    const file = deferred<string>();
    const f = setup({ readFileSnippet: () => { reading.resolve(); return file.promise; } });
    const pending = action === 'edit'
      ? f.post('', {
          content: 'New prompt', replaceFromMessageId: 'u1',
          attachments: [{ kind: 'file', label: 'Note', value: 'note.txt' }],
        })
      : f.post('/a1/regenerate');
    if (action === 'edit') await reading.promise;
    else await f.started;

    const delivered = enqueueWave(f);
    expect(f.streamTurn).toHaveBeenCalledTimes(action === 'edit' ? 0 : 1);
    file.resolve('A synthetic note');
    await f.started;
    f.streamTurn.mockImplementationOnce(async () => response('Background answer'));
    f.model.resolve(response('Revised answer'));
    const res = await pending;
    expect(res.status).toBe(200);
    await delivered;

    expect(f.streamTurn).toHaveBeenCalledTimes(2);
    const messages = f.streamTurn.mock.calls[1]![0].messages.map(m => m.content);
    expect(messages).toContain('Revised answer');
    expect(messages).not.toContain('A later question');
    expect(f.repo.listMessages(f.task.id).map(m => m.content)).toEqual([
      action === 'edit' ? 'New prompt' : 'Original prompt', 'Revised answer', 'Background answer',
    ]);
  });

  it('does not change the active transcript while editing or if the model fails', async () => {
    const f = setup();
    const pending = f.post('', { content: 'Revised prompt', attachments: [], replaceFromMessageId: 'u1' });
    const llm = await f.started;
    const during = f.ids();
    f.model.reject(new Error('Synthetic completion failed'));
    const res = await pending;
    expect(during).toEqual(['u1','a1','u2','a2']);
    expect(f.repo.listMessages(f.task.id)).toEqual(f.original);
    expect(res.status).toBe(502);
    expect(f.bus.emit.mock.calls.some(([ev]) => ['chat.message','chat.history.changed'].includes(ev.type))).toBe(false);
    expect(llm.messages.filter((m) => m.role !== 'system').map((m) => m.content)).toEqual(['Revised prompt']);
  });

  it('retains the original answer and following messages on cancellation even after deltas', async () => {
    const f = setup();
    const chatTurnId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const pending = f.post('/a1/regenerate', { chatTurnId, expectedTaskCreatedAt: f.task.createdAt });
    const llm = await f.started;
    llm.onTextDelta?.('A partial answer');
    expect(await (await f.post('/abort', { chatTurnId, expectedTaskCreatedAt: f.task.createdAt })).json()).toEqual({ ok: true, status: 'requested', taskId: f.task.id, taskCreatedAt: f.task.createdAt, chatTurnId });
    f.model.resolve(response('A partial answer'));
    const res = await pending;
    expect(f.repo.listMessages(f.task.id)).toEqual(f.original);
    expect(res.status).toBe(409);
  });

  it('cancels before the model starts when still reading an attachment', async () => {
    const reading = deferred<void>();
    const file = deferred<string>();
    const f = setup({
      readFileSnippet: () => {
        reading.resolve();
        return file.promise;
      },
    });
    const chatTurnId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const pending = f.post('', {
      chatTurnId, expectedTaskCreatedAt: f.task.createdAt, content: 'Read a local note', replaceFromMessageId: 'u1',
      attachments: [{ kind: 'file', label: 'Note', value: 'note.txt' }],
    });
    await reading.promise;
    expect(await (await f.post('/abort', { chatTurnId, expectedTaskCreatedAt: f.task.createdAt })).json()).toEqual({ ok: true, status: 'requested', taskId: f.task.id, taskCreatedAt: f.task.createdAt, chatTurnId });
    file.resolve('A synthetic note');
    expect((await pending).status).toBe(409);
    expect(f.streamTurn).not.toHaveBeenCalled();
    expect(f.repo.listMessages(f.task.id)).toEqual(f.original);
  });

  it('commits one same-timestamp version and keeps the prior transcript recoverable after reopening', async () => {
    const f = setup();
    const before = f.repo.getChatHistory(f.task.id)!;
    vi.spyOn(Date, 'now').mockReturnValue(100);
    const pending = f.post('/a1/regenerate');
    const llm = await f.started;
    expect(llm.messages.filter((m) => m.role !== 'system').map((m) => m.content)).toEqual(['Original prompt']);
    f.model.resolve(response('Regenerated response'));
    const res = await pending;
    expect(res.status).toBe(200);
    const active = f.repo.getChatHistory(f.task.id)!;
    expect(active.revision).toBe(before.revision+1);
    expect(active.messages.map((m) => m.content)).toEqual(['Original prompt', 'Regenerated response']);
    const stored = f.db.prepare('SELECT id FROM chat_messages WHERE task_id = ? ORDER BY rowid').all(f.task.id);
    expect(stored.map((row) => row.id)).toEqual([...f.original.map((msg) => msg.id), active.messages[1]!.id]);
    const get = await f.get('/messages');
    expect(get.status).toBe(200);
    expect(await get.json()).toEqual(JSON.parse(JSON.stringify(active)));
    expect(await (await f.get()).json()).toMatchObject({ chatRevision: active.revision });
    const events = f.bus.emit.mock.calls.map(([ev]) => WsServerEventSchema.parse(ev));
    expect(events.filter((ev) => ev.type === 'chat.history.changed')).toEqual([
      { type: 'chat.history.changed', taskId: f.task.id, revision: active.revision, timestamp: 100 },
    ]);
    expect(events.some((ev) => ev.type === 'chat.message')).toBe(false);

    const { db: reopened } = openFixtureDatabase(f.dir);
    try {
      const reader = new SqliteTaskRepository(reopened);
      expect(reader.getChatHistory(f.task.id, before.revision)).toEqual(before);
      expect(reader.getChatHistory(f.task.id)).toEqual(active);
    } finally {
      reopened.close();
    }
    expect((await f.delete()).status).toBe(200);
    expect((await f.get('/messages')).status).toBe(404);
    expect(f.db.prepare('SELECT id FROM chat_messages WHERE task_id = ?').all(f.task.id)).toEqual([]);
  });

  it('commits successful edits and does not interpret assistant prose as a failure code', async () => {
    const f = setup();
    const before = f.repo.getChatHistory(f.task.id)!;
    const pending = f.post('', { content: 'New question', attachments: [], replaceFromMessageId: 'u2' });
    const llm = await f.started;
    expect(llm.messages.filter((m) => m.role !== 'system').map((m) => m.content))
      .toEqual(['Original prompt', 'Original response', 'New question']);
    const text = '执行请求失败：这几个字只是问题中的示例。';
    f.model.resolve(response(text));
    expect((await pending).status).toBe(200);
    expect(f.repo.listMessages(f.task.id).map((m) => m.content))
      .toEqual(['Original prompt', 'Original response', 'New question', text]);
    expect(f.repo.getChatHistory(f.task.id, before.revision)).toEqual(before);
  });

  it('does not replace the original response when a completed stream has no reply or actions', async () => {
    const f = setup();
    const before = f.repo.getChatHistory(f.task.id)!;
    const pending = f.post('/a1/regenerate');
    await f.started;
    f.model.resolve(response('   '));
    expect((await pending).status).toBe(502);
    expect(f.repo.getChatHistory(f.task.id)).toEqual(before);
    expect(f.bus.emit.mock.calls.some(([event]) => event.type === 'chat.history.changed')).toBe(false);
  });

  it('keeps normal appends ordered and publishes their successive versions', async () => {
    const f = setup();
    vi.spyOn(Date, 'now').mockReturnValue(1);
    const before = f.repo.getChatHistory(f.task.id)!;
    const pending = f.post('', { content: 'Another turn', attachments: [] });
    await f.started;
    expect(f.repo.listMessages(f.task.id).at(-1)?.content).toBe('Another turn');
    f.model.resolve(response('A fresh reply'));
    expect((await pending).status).toBe(200);
    const events = f.bus.emit.mock.calls.map(([ev]) => WsServerEventSchema.parse(ev));
    expect(events.filter((ev) => ev.type === 'chat.message').map((ev) => [ev.revision, ev.message.content]))
      .toEqual([[before.revision+1, 'Another turn'], [before.revision+2, 'A fresh reply']]);
    expect(f.repo.listMessages(f.task.id).slice(-2).map((m) => m.content)).toEqual(['Another turn', 'A fresh reply']);
  });

  it('rolls back both retirement and revision increment if persisting the new branch fails', () => {
    const f = setup();
    const before = f.repo.getChatHistory(f.task.id)!;
    // A duplicate message ID fails the actual SQLite insert, after the old suffix is marked.
    expect(() => f.repo.replaceChatHistoryTail(f.task.id, before.revision, 'a1', [f.original[0]!])).toThrow();
    expect(f.repo.getChatHistory(f.task.id)).toEqual(before);
  });

  it('rejects stale edit and regenerate requests before contacting the model', async () => {
    const f = setup();
    const seen = f.repo.getChatHistory(f.task.id)!.revision;
    f.repo.appendMessage(ChatMessageSchema.parse({
      id: 'u3', taskId: f.task.id, role: 'user', content: 'Added elsewhere before the stale click', createdAt: 101,
    }));
    f.model.resolve(response('Should not run'));
    expect((await f.post('/a1/regenerate', { expectedChatRevision: seen })).status).toBe(409);
    expect((await f.post('', {
      content: 'A stale edit', attachments: [], replaceFromMessageId: 'u1', expectedChatRevision: seen,
    })).status).toBe(409);
    expect(f.streamTurn).not.toHaveBeenCalled();
    expect(f.ids()).toEqual(['u1','a1','u2','a2','u3']);
    expect(f.bus.emit).not.toHaveBeenCalled();
  });

  it('does not overwrite a newly appended message from another tab', async () => {
    const f = setup();
    const pending = f.post('/a1/regenerate');
    await f.started;
    f.repo.appendMessage(ChatMessageSchema.parse({
      id: 'u3', taskId: f.task.id, role: 'user', content: 'Added elsewhere', createdAt: 101,
    }));
    f.model.resolve(response('Competing revision'));
    expect((await pending).status).toBe(409);
    expect(f.ids()).toEqual(['u1','a1','u2','a2','u3']);
  });
});


describe('chat history upgrade', () => {
  it('migrates old chat rows idempotently, preserving old timestamp and insertion order', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-legacy-history-'));
    destroy.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const legacy = new DatabaseSync(path.join(dir, 'orkeva.db'));
    try {
      legacy.exec(`
        CREATE TABLE tasks (id TEXT PRIMARY KEY, updated_at INTEGER NOT NULL);
        CREATE TABLE chat_messages (
          id TEXT PRIMARY KEY, task_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
          attachments_json TEXT NOT NULL DEFAULT '[]', action_cards_json TEXT NOT NULL DEFAULT '[]',
          model TEXT NULL, created_at INTEGER NOT NULL,
          FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
        );
        INSERT INTO tasks VALUES ('legacy',100);
        INSERT INTO chat_messages (id,task_id,role,content,created_at) VALUES
          ('later','legacy','assistant','Answer',100),
          ('early','legacy','user','Old question',80),
          ('same','legacy','user','Same time',100);
      `);
    } finally {
      legacy.close();
    }
    for (let restart = 0; restart < 2; restart++) {
      const { db } = openFixtureDatabase(dir);
      try {
        const old = new SqliteTaskRepository(db).getChatHistory('legacy')!;
        expect(old.revision).toBe(0);
        expect(old.messages.map((m) => m.id)).toEqual(['early','later','same']);
      } finally {
        db.close();
      }
    }
  });
});

describe('ordinary submission identity', () => {
  it('deduplicates concurrent and later ordinary requests, preserves actual revisions and rejects changed intent or foreign task', async () => {
    const f=setup();
    const submissionId='c'.repeat(32);
    const input={content:'An ordinary question',attachments:[],model:'fixture/m',expectedTaskCreatedAt:f.task.createdAt,submissionId};
    const before=f.repo.getChatHistory(f.task.id)!;
    const pending=f.post('',input);
    await f.started;
    expect((await f.post('',input)).status).toBe(409);
    expect(f.streamTurn).toHaveBeenCalledTimes(1);
    expect(f.repo.getChatHistory(f.task.id)!.revision).toBe(before.revision+1);
    f.model.resolve(response('Confirmed ordinary reply'));
    const result=await pending;
    expect(result.status).toBe(200);
    const receipt=await result.json() as any;
    expect(receipt.userMessage.id).toBe(ordinaryChatMessageId(submissionId,'user'));
    expect(receipt.assistantMessage.id).toBe(ordinaryChatMessageId(submissionId,'assistant'));
    expect(receipt.chatRevision).toBe(before.revision+2);
    const after=f.repo.getChatHistory(f.task.id)!;
    const repeated=await f.post('',input);
    expect(repeated.status).toBe(200);
    expect((await repeated.json() as any).assistantMessage.id).toBe(receipt.assistantMessage.id);
    expect((await f.post('',{...input,reasoningEffort:'high'})).status).toBe(409);
    expect((await f.post('',{...input,content:'Different text'})).status).toBe(409);
    f.repo.save({...f.task,id:'different-task'});
    await expect(f.chat.sendMessage('different-task',input)).rejects.toThrow('identity is already in use');
    expect(f.repo.listMessages('different-task')).toHaveLength(0);
    expect(f.repo.getChatHistory(f.task.id)).toEqual(after);
    expect(f.streamTurn).toHaveBeenCalledTimes(1);
    // A brand-new service/repository connection reads durable IDs and fingerprint,
    // not an in-memory deduplication map. Never contact even the mocked model.
    const reopened=openFixtureDatabase(f.dir);
    try {
      const repo=new SqliteTaskRepository(reopened.db);
      const otherModel={streamTurn:vi.fn()};
      const reopenedChat=new ChatOrchestratorService(repo,{} as GraphService,otherModel as unknown as MultiProtocolLlmClient,
        {emit:vi.fn()},undefined,{} as never,{listPublic:()=>[]} as never,()=>AppSettingsSchema.parse({}));
      const reread=await reopenedChat.sendMessage(f.task.id,input);
      expect(reread.userMessage.id).toBe(receipt.userMessage.id);
      expect(reread.assistantMessage.id).toBe(receipt.assistantMessage.id);
      expect(otherModel.streamTurn).not.toHaveBeenCalled();
      expect(repo.getChatHistory(f.task.id)).toEqual(after);
    } finally { reopened.db.close(); }
    // Retired rows still own their primary keys; they cannot be replayed by
    // a later ordinary submission after history was intentionally replaced.
    f.repo.replaceChatHistoryTail(f.task.id,after.revision,receipt.userMessage.id,[ChatMessageSchema.parse({
      id:'synthetic-new-history',taskId:f.task.id,role:'user',content:'New history',createdAt:50,
    })]);
    expect((await f.post('',input)).status).toBe(409);
    expect(f.streamTurn).toHaveBeenCalledTimes(1);
  });
});

it('persists only actual partial text with a machine-readable cancelled outcome on explicit ordinary stop', async () => {
  const f = setup();
  const chatTurnId = 'dddddddddddddddddddddddddddddddd';
  const pending = f.post('', { content:'Synthetic question', expectedTaskCreatedAt:f.task.createdAt, chatTurnId });
  const llm = await f.started;
  llm.onTextDelta?.('Exactly this streamed partial text');
  expect((await f.post('/abort', { expectedTaskCreatedAt:f.task.createdAt, chatTurnId })).status).toBe(200);
  llm.onTextDelta?.('Never delivered after stop');
  f.model.resolve(response('Unconfirmed late complete answer'));
  const result = await pending;
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject({ cancelled:true, assistantMessage:{content:'Exactly this streamed partial text',completion:'cancelled'} });
  const messages = f.repo.listMessages(f.task.id);
  expect(messages.at(-1)).toMatchObject({ role:'assistant',content:'Exactly this streamed partial text',completion:'cancelled' });
  expect(await (await f.get('/messages')).json()).toMatchObject({messages:JSON.parse(JSON.stringify(messages))});
  const {db: reopened}=openFixtureDatabase(f.dir);
  try { expect(new SqliteTaskRepository(reopened).listMessages(f.task.id).at(-1)).toMatchObject({content:'Exactly this streamed partial text',completion:'cancelled'}); }
  finally { reopened.close(); }
});
