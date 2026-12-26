import { TaskDetailResponseSchema, type TaskDetailResponse, type ChatActivity } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as canvasLayout from '../features/canvas/layout';
import { apiClient } from '../services/api-client';
import { useGraphStore } from './graphStore';

function detail(title: string, taskId = 'a'): TaskDetailResponse {
  return TaskDetailResponseSchema.parse({
    task: { id: taskId, title, projectId: null, status: 'idle', createdAt: 1, updatedAt: 1 },
    project: null, messages: [], chatRevision: 0,
    graph: {
      id: 'g', taskId, title, rootGoal: '', repoPath: '', createdAt: 1, updatedAt: 1,
      nodes: [{ id: 'n', type: 'code', title, prompt: '', position: { x: 1, y: 2 }, userPositioned: true }],
      edges: [],
    },
    runs: { r: {
      id: 'r', nodeId: 'n', status: 'running', steps: [], output: title, startedAt: 1,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      compiledContext: { nodeId: 'n', rootGoal: '', slices: [], totalTokens: 0, budgetTokens: 10, compiledAt: 1 },
    } },
  });
}

function pendingDetail() {
  let resolve!: (value: TaskDetailResponse) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<TaskDetailResponse>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const state = useGraphStore.getState;
async function setup() {
  const api = vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValueOnce(detail('before'));
  await state().openTask('a');
  return api;
}

describe('silent refresh of a loaded task', () => {
  afterEach(() => {
    state().clearActiveTask();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('orders exact activity by epoch, revision and task instance, ignoring stale scoped deltas', async () => {
    const api = await setup();
    const epoch = 'a'.repeat(32), nextEpoch = 'b'.repeat(32), first = '1'.repeat(32), next = '2'.repeat(32);
    const activity = (id: string | null, revision: number, endedTurnId: string | null = null): ChatActivity => ({
      taskId: 'a', taskCreatedAt: 1, epoch, revision, turn: id ? { chatTurnId: id, phase: 'running' } : null, endedTurnId,
    });
    const publish = (chatActivity: ChatActivity) => state().applyEvent({type:'chat.activity',taskId:'a',timestamp:10,chatActivity});
    publish(activity(first,1));
    const old = pendingDetail(); api.mockReturnValueOnce(old.promise);
    const reading = state().syncActiveTaskSilently();
    publish(activity(null,2,first)); publish(activity(next,3,first));
    state().applyEvent({ type:'chat.delta',taskId:'a',taskCreatedAt:1,chatTurnId:first,chatActivity:activity(first,1),messageId:'old',timestamp:10,delta:'obsolete' });
    state().applyEvent({ type:'chat.delta',taskId:'a',taskCreatedAt:1,chatTurnId:next,chatActivity:activity(next,3,first),messageId:'new',timestamp:10,delta:'current' });
    const stale=detail('stale'); stale.chatActivity=activity(first,1); old.resolve(stale); await reading;
    expect(state().chatActivity).toEqual(activity(next,3,first));
    expect(state().streamingMessages).toMatchObject({new:{text:'current'}});
    expect(state().streamingMessages.old).toBeUndefined();
    publish({...activity(next,3,first),taskCreatedAt:0});
    expect(state().chatActivity?.taskCreatedAt).toBe(1);
    publish({...activity(null,0),epoch:nextEpoch}); publish(activity(next,4,first));
    expect(state().chatActivity).toMatchObject({epoch:nextEpoch,turn:null});
    expect(state().streamingMessages).toEqual({});
  });

  it('confirms idle after an unscoped preview via one read and discards the stale running preview', async()=>{
    await setup();
    const idle: ChatActivity={taskId:'a',taskCreatedAt:1,epoch:'a'.repeat(32),revision:0,turn:null,endedTurnId:null};
    state().applyEvent({type:'chat.activity',taskId:'a',timestamp:10,chatActivity:idle});
    const read=vi.spyOn(apiClient,'getChatActivity').mockResolvedValue({chatActivity:idle});
    state().applyEvent({type:'chat.delta',taskId:'a',messageId:'legacy',delta:'stale fragment',timestamp:11});
    await state().syncChatActivity();
    expect(read).toHaveBeenCalledTimes(1);
    expect(state().chatActivity).toEqual(idle);
    expect(state().chatActivityStatus).toBe('ready');
    expect(state().streamingMessages).toEqual({});
  });

  it('refreshes an uncontested detail and clears an old disconnected chat draft', async () => {
    const api = await setup();
    state().applyEvent({ type: 'chat.delta', taskId: 'a', messageId: 'm', delta: 'old', timestamp: 1 });
    const recovered = detail('recovered');
    api.mockResolvedValueOnce(recovered);
    expect(await state().syncActiveTaskSilently()).toBe(recovered.graph);
    expect([state().graph?.title, state().runs.r?.output, state().streamingMessages]).toEqual(['recovered', 'recovered', {}]);
  });

  it('preserves a graph observation but recovers runs and chat independently', async () => {
    const api = await setup();
    api.mockResolvedValueOnce(detail('recovered'));
    const reading = state().syncActiveTaskSilently();
    state().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'g', timestamp: 0, graphMeta: { title: 'live graph' } });
    await reading;
    expect([state().graph?.title, state().runs.r?.output]).toEqual(['live graph', 'recovered']);
    api.mockResolvedValueOnce(detail('next refresh'));
    await state().syncActiveTaskSilently();
    expect(state().graph?.title).toBe('next refresh');
  });

  it('preserves a run-only patch but recovers graph and new task data', async () => {
    const api = await setup();
    api.mockResolvedValueOnce(detail('recovered'));
    const reading = state().syncActiveTaskSilently();
    state().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'g', timestamp: 0, upsertRuns: [detail('live run').runs.r!] });
    await reading;
    expect([state().graph?.title, state().runs.r?.output, state().activeTask?.title]).toEqual(['recovered', 'live run', 'recovered']);
  });

  it('preserves a live draft without blocking graph/run recovery', async () => {
    const api = await setup();
    api.mockResolvedValueOnce(detail('recovered'));
    const reading = state().syncActiveTaskSilently();
    state().applyEvent({ type: 'chat.delta', taskId: 'a', messageId: 'm', delta: 'still typing', timestamp: 0 });
    await reading;
    expect([state().streamingMessages.m?.text, state().graph?.title, state().runs.r?.output]).toEqual(['still typing', 'recovered', 'recovered']);
  });

  it('does not resurrect runs cleared by a graph reset', async () => {
    const api = await setup();
    api.mockResolvedValueOnce(detail('stale'));
    const reading = state().syncActiveTaskSilently();
    state().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'g', timestamp: 0, reset: true, graphMeta: { title: 'reset' } });
    await reading;
    expect([state().graph?.title, state().runs]).toEqual(['reset', {}]);
  });

  it.each([true, false])('preserves a node stream observed during refresh (frame already flushed = %s)', async (flushed) => {
    const api = await setup();
    let frame!: () => void;
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frame = callback; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    const stale = detail('stale');
    stale.graph = null;
    stale.runs = {};
    api.mockResolvedValueOnce(stale);
    const reading = state().syncActiveTaskSilently();
    state().applyEvent({ type: 'node.stream', taskId: 'a', graphId: 'g', nodeId: 'n', runId: 'r', kind: 'text', delta: 'live', timestamp: 1 });
    if (flushed) frame();
    await reading;
    if (!flushed) frame();
    expect(state().graph?.nodes[0]?.streamPreview).toBe('live');
    expect(state().runs.r?.steps).toMatchObject([{ kind: 'text', content: 'live' }]);
  });

  it.each([true, false])('a successful newer read wins regardless of resolution order (older first = %s)', async olderFirst => {
    const api = await setup();
    const old = pendingDetail(), newer = pendingDetail();
    api.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
    const first = state().syncActiveTaskSilently();
    const second = state().syncActiveTaskSilently();
    const fresh = detail('fresh');
    fresh.runs = {};
    if (olderFirst) {
      old.resolve(detail('old')); await first;
      newer.resolve(fresh); await second;
    } else {
      newer.resolve(fresh); await second;
      old.resolve(detail('old')); await first;
    }
    expect([state().graph?.title, state().runs]).toEqual(['fresh', {}]);
  });

  it('allows an earlier usable read when a later one fails', async () => {
    const api = await setup();
    const old = pendingDetail(), newer = pendingDetail();
    api.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);
    const first = state().syncActiveTaskSilently(), second = state().syncActiveTaskSilently();
    newer.reject(new Error('offline')); await second;
    old.resolve(detail('usable')); await first;
    expect(state().graph?.title).toBe('usable');
  });

  it('does not reuse reads from the earlier visit after A → B → A', async () => {
    const api = await setup();
    const old = pendingDetail();
    api.mockReturnValueOnce(old.promise).mockResolvedValueOnce(detail('other', 'b')).mockResolvedValueOnce(detail('latest'));
    const reading = state().syncActiveTaskSilently();
    await state().openTask('b');
    await state().openTask('a');
    old.resolve(detail('old')); await reading;
    expect([state().graph?.title, state().runs.r?.output]).toEqual(['latest', 'latest']);
  });

  it.each(['open', 'silent'] as const)('ignores a cold %s from the previous visit, including layout and chat', async (kind) => {
    const opening = pendingDetail(), recovery = pendingDetail();
    const api = vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(opening.promise);
    const layout = vi.spyOn(canvasLayout, 'computeElkLayout').mockResolvedValue({ n: { x: 777, y: 13 } });
    const write = vi.spyOn(apiClient, 'updateNodePositions').mockResolvedValue({ ok: true });
    const oldOpen = state().openTask('a');
    if (kind === 'silent') api.mockReturnValueOnce(recovery.promise);
    const oldRefresh = kind === 'silent' ? state().syncActiveTaskSilently() : undefined;
    api.mockResolvedValueOnce(detail('B', 'b')).mockResolvedValueOnce(detail('new A'));
    await state().openTask('b');
    await state().openTask('a');
    state().applyEvent({ type: 'chat.delta', taskId: 'a', messageId: 'm', delta: 'new draft', timestamp: 1 });
    state().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'g', graphMeta: { title: 'new live A' }, timestamp: 1 });
    const stale = detail('old A');
    stale.chatRevision = 999;
    stale.graph!.nodes[0]!.userPositioned = false;
    stale.graph!.nodes.push({ ...stale.graph!.nodes[0]!, id: 'old-only' });
    if (kind === 'silent') {
      recovery.resolve(stale);
      expect(await oldRefresh).toBeUndefined();
      opening.reject(new Error('old connection closed'));
    } else {
      opening.resolve(stale);
    }
    await oldOpen;
    expect(state().activeTask?.title).toBe('new A');
    expect(state().graph?.title).toBe('new live A');
    expect(state().graph?.nodes.map(n => n.id)).toEqual(['n']);
    expect(state().runs.r?.output).toBe('new A');
    expect(state().chatRevision).toBe(0);
    expect(state().streamingMessages.m?.text).toBe('new draft');
    expect(state().userPositions).toEqual({ n: { x: 1, y: 2 } });
    expect(layout).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('only the current opening can settle its loading state, and a failed visit can be retried', async () => {
    const old = pendingDetail(), current = pendingDetail();
    const api = vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(detail('B', 'b')).mockReturnValueOnce(current.promise);
    const first = state().openTask('a');
    await state().openTask('b');
    const next = state().openTask('a');
    old.reject(new Error('old connection closed')); await first;
    expect(state().loadingTask).toBe(true);
    current.reject(new Error('current connection closed')); await next;
    expect(state().loadingTask).toBe(false);
    expect(state().graph).toBeNull();
    api.mockResolvedValueOnce(detail('recovered'));
    await state().openTask('a');
    expect(state().graph?.title).toBe('recovered');
  });

  it.each([true, false])('leaves explicit cold-open layout intact (layout resolves first = %s)', async layoutFirst => {
    const opening = pendingDetail(), recovery = pendingDetail();
    vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(opening.promise).mockReturnValueOnce(recovery.promise);
    const write = vi.spyOn(apiClient, 'updateNodePositions').mockResolvedValue({ ok: true });
    let finishLayout!: (positions: Record<string, { x: number; y: number }>) => void;
    vi.spyOn(canvasLayout, 'computeElkLayout').mockReturnValueOnce(new Promise(resolve => { finishLayout = resolve; }));
    const opened = state().openTask('a');
    const pendingRefresh = state().syncActiveTaskSilently();
    const early = detail('open detail'), late = detail('recovery detail');
    early.graph!.nodes[0]!.position.x = 5;
    late.graph!.nodes[0]!.position.x = 99;
    opening.resolve(early);
    await opened;
    const layout = state().runAutoLayout(true);
    if (layoutFirst) {
      finishLayout({ n: { x: 222, y: 13 } }); await layout;
      recovery.resolve(late); await pendingRefresh;
    } else {
      recovery.resolve(late); await pendingRefresh;
      finishLayout({ n: { x: 222, y: 13 } }); await layout;
    }
    expect(state().layoutPositions.n).toEqual({ x: 222, y: 13 });
    expect(state().userPositions).toEqual({});
    expect(write).toHaveBeenCalledExactlyOnceWith('a', [{ nodeId: 'n', x: 222, y: 13, userPositioned: false }]);
  });

  it('does not change layout initialization while opening a task', async () => {
    const initial = detail('no saved position');
    initial.graph!.nodes[0]!.userPositioned = false;
    vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValueOnce(initial);
    const write = vi.spyOn(apiClient, 'updateNodePositions').mockResolvedValue({ ok: true });
    vi.spyOn(canvasLayout, 'computeElkLayout').mockResolvedValueOnce({ n: { x: 111, y: 12 } });
    await state().openTask('a');
    await vi.waitFor(() => expect(state().layoutPositions.n?.x).toBe(111));
    expect(write).toHaveBeenCalledExactlyOnceWith('a', [{ nodeId: 'n', x: 111, y: 12, userPositioned: false }]);
  });
});
