import { TaskDetailResponseSchema, type TaskDetailResponse } from '@orkeva/shared';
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

  it('refreshes an uncontested detail and clears an old disconnected chat draft', async () => {
    const api = await setup();
    state().applyEvent({ type: 'chat.delta', taskId: 'a', messageId: 'm', delta: 'old', timestamp: 1 });
    api.mockResolvedValueOnce(detail('recovered'));
    await state().syncActiveTaskSilently();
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

  it('keeps the second A visit when the first cold A detail finishes late', async () => {
    const old = pendingDetail();
    const newest = detail('current visit');
    newest.graph!.nodes[0]!.position = { x: 233, y: 88 };
    vi.spyOn(apiClient, 'getTaskDetail')
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(detail('other task', 'b'))
      .mockResolvedValueOnce(newest);

    const first = state().openTask('a');
    await state().openTask('b');
    await state().openTask('a');
    old.resolve(detail('obsolete visit'));
    await first;

    expect(state().activeTask?.title).toBe('current visit');
    expect(state().graph?.title).toBe('current visit');
    expect(state().runs.r?.output).toBe('current visit');
    expect(state().userPositions).toEqual({ n: { x: 233, y: 88 } });
    expect(state().layoutPositions).toEqual({ n: { x: 233, y: 88 } });
  });

  it('ignores a failed first A read while the second A visit is still loading', async () => {
    const old = pendingDetail();
    const current = pendingDetail();
    vi.spyOn(apiClient, 'getTaskDetail')
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(detail('other task', 'b'))
      .mockReturnValueOnce(current.promise);

    const first = state().openTask('a');
    await state().openTask('b');
    const second = state().openTask('a');
    old.reject(new Error('obsolete visit failed'));
    await first;
    const stillLoading = state().loadingTask;
    current.resolve(detail('current visit'));
    await second;

    expect(stillLoading).toBe(true);
    expect(state().loadingTask).toBe(false);
    expect(state().graph?.title).toBe('current visit');
  });

  it('ignores a reconnect detail started before the obsolete cold A visit loaded', async () => {
    const opening = pendingDetail();
    const recovery = pendingDetail();
    vi.spyOn(apiClient, 'getTaskDetail')
      .mockReturnValueOnce(opening.promise)
      .mockReturnValueOnce(recovery.promise)
      .mockResolvedValueOnce(detail('other task', 'b'))
      .mockResolvedValueOnce(detail('current visit'));

    const first = state().openTask('a');
    const refreshing = state().syncActiveTaskSilently();
    opening.resolve(detail('first visit'));
    await first;
    await state().openTask('b');
    await state().openTask('a');
    recovery.resolve(detail('obsolete reconnect'));
    await refreshing;

    expect(state().activeTask?.title).toBe('current visit');
    expect(state().graph?.title).toBe('current visit');
    expect(state().runs.r?.output).toBe('current visit');
  });

  it('still clears loading on a current failure and opens the same task on retry', async () => {
    vi.spyOn(apiClient, 'getTaskDetail')
      .mockRejectedValueOnce(new Error('current visit failed'))
      .mockResolvedValueOnce(detail('retry'));

    await state().openTask('a');
    expect(state().loadingTask).toBe(false);
    expect(state().graph).toBeNull();
    await state().openTask('a');
    expect(state().loadingTask).toBe(false);
    expect(state().graph?.title).toBe('retry');
    expect(state().runs.r?.output).toBe('retry');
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
