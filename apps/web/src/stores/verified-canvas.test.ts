import { afterEach, describe, expect, it, vi } from 'vitest';
import { graphPlanInput, TaskDetailResponseSchema, type TaskGraphSnapshotResponse } from '@orkeva/shared';
import { apiClient } from '../services/api-client';
import * as layout from '../features/canvas/layout';
import { GraphBootstrap } from './graphBootstrap';
import { useGraphStore } from './graphStore';

const state = useGraphStore.getState;
function detail(id = 'a', width = 460) {
  return TaskDetailResponseSchema.parse({
    task: { id, title: id, status: 'idle', createdAt: 1, updatedAt: 1, projectId: null },
    project: null, messages: [], chatRevision: 0,
    graph: { id: 'g-' + id, taskId: id, title: 'canvas', rootGoal: '', repoPath: '', createdAt: 1, updatedAt: 1,
      nodes: [{ id: 'frame', type: 'group', title: 'Frame', prompt: '', position: { x: 10, y: 15 },
        userPositioned: true, groupSize: { width, height: 300 } }], edges: [] },
    runs: {},
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(ok => { resolve = ok; });
  return { promise, resolve };
}
const tick = () => Promise.resolve();
let dispose: (() => void) | undefined;
function fixture() {
  const socket = {}, requests: Array<{taskId: string; requestId: string}> = [];
  const reads: ReturnType<typeof deferred<TaskGraphSnapshotResponse | null>>[] = [];
  const core: GraphBootstrap<object> = new GraphBootstrap<object>({
    clock: { setTimeout: (cb, ms) => setTimeout(cb, ms) as unknown as number, clearTimeout },
    subscribe: (_socket, request) => { requests.push(request); },
    read: () => { const d = deferred<TaskGraphSnapshotResponse | null>(); reads.push(d); return d.promise; },
    onState: update => state().acceptCanvas(core, update),
  });
  const off = state().bindCanvas(core);
  dispose = () => { core.openTask(null); off(); };
  core.attachSocket(socket);
  return { core, socket, reads,
    ready() {
      const { taskId, requestId } = requests.at(-1)!;
      core.receive(socket, { type: 'task.subscription.ready', taskId, requestId });
    },
    notice(revision: number, generation = 1) {
      core.receive(socket, { type: 'graph.version.changed', taskId: 'a', revision, generation });
    },
    async answer(width: number, revision: number, generation = 1) {
      reads.at(-1)!.resolve({ graph: detail('a', width).graph, revision, generation });
      await tick();
    },
  };
}
afterEach(() => {
  dispose?.(); dispose = undefined;
  state().clearActiveTask();
  vi.restoreAllMocks(); vi.useRealTimers();
});
describe('local verified canvas with the real bootstrap and workspace store', () => {
  it('waits for the correlated read; neither legacy graph producer can rewind the first or second snapshot', async () => {
    const legacy = deferred<ReturnType<typeof detail>>();
    vi.spyOn(apiClient, 'getTaskDetail').mockReturnValue(legacy.promise);
    const writes = vi.spyOn(apiClient, 'updateNodePositions').mockResolvedValue({ ok: true });
    const f = fixture();
    const opening = state().openTask('a');
    state().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'g-a', timestamp: 2,
      upsertNodes: detail('a', 460).graph!.nodes });
    await state().runAutoLayout(true);
    expect(state().graph).toBe(null);
    expect(writes).not.toHaveBeenCalled();
    f.ready(); await f.answer(720, 2);
    legacy.resolve(detail()); await opening;
    expect(state().activeTask?.id).toBe('a');
    expect(state().graph?.nodes[0]?.groupSize?.width).toBe(720);
    const lease = state().canvasLease;
    f.notice(3);
    expect(state().graph).toBe(null);
    await state().syncActiveTaskSilently();
    expect(state().graph).toBe(null);
    await f.answer(900, 3);
    expect(state().canvasLease).toBe(lease);
    expect(state().graph?.nodes[0]?.groupSize?.width).toBe(900);
    expect(writes).not.toHaveBeenCalled();
  });
  it('keeps a warm read-only presentation and the same composer request, without re-admitting commands', async () => {
    vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValue(detail());
    const writes = vi.spyOn(apiClient, 'updateNodePositions').mockResolvedValue({ ok: true });
    const f = fixture(); await state().openTask('a');
    expect(state().canvasPresentation).toBe(null); // no cold fallback
    f.ready(); await f.answer(720, 1);
    const req = { mode: 'append' as const, parentNodeId: 'frame', defaultType: 'code' as const, defaultPayloadMode: 'summary' as const };
    state().openNodeComposer(req);
    f.notice(2);
    expect(state().graph).toBe(null);
    expect(state().canvasPresentation?.nodes[0]?.groupSize?.width).toBe(720);
    expect(state().nodeComposerRequest).toBe(req);
    state().setNodeUserPosition('frame', { x: 1, y: 2 });
    state().flushPersistedPositions();
    expect(writes).not.toHaveBeenCalled();
    await f.answer(900, 2);
    expect(state().nodeComposerRequest).toBe(req);
    expect(state().canvasPresentation).toBe(null);
    f.core.detachSocket(f.socket);
    expect([state().canvasPresentation,state().nodeComposerRequest,state().canvasLease]).toEqual([null,null,null]);
  });
  it('keeps valid member display apart from the reviewed plan and drops overlays on reconnect/recreation', async () => {
    vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValue(detail());
    const f = fixture(); await state().openTask('a'); f.ready(); await f.answer(720, 1);
    const lease = state().canvasLease;
    const fingerprint = graphPlanInput(state().durableCanvasGraph!);
    state().applyEvent({ type: 'node.state', taskId: 'a', graphId: 'g-a', nodeId: 'frame', status: 'running', timestamp: 1 });
    expect(state().graph?.nodes[0]?.status).toBe('running');
    expect(graphPlanInput(state().durableCanvasGraph!)).toBe(fingerprint);
    f.notice(2); await f.answer(900, 2);
    expect(state().graph?.nodes[0]?.status).toBe('running');
    expect(state().graph?.nodes[0]?.groupSize?.width).toBe(900);
    f.core.detachSocket(f.socket);
    expect(state().canvasLease).toBe(null);
    f.core.attachSocket(f.socket); f.ready(); await f.answer(900, 2);
    expect(state().canvasLease).not.toBe(lease);
    expect(state().graph?.nodes[0]?.status).toBe('pending');
    const freshLease = state().canvasLease;
    state().selectNode('frame');
    f.notice(3); f.reads.at(-1)!.resolve({ graph: null, revision: 3, generation: 1 }); await tick();
    expect([state().graph, state().selectedNodeId]).toEqual([null, null]);
    f.notice(4, 2); await f.answer(720, 4, 2);
    expect(state().canvasLease).not.toBe(freshLease);
    expect(state().selectedNodeId).toBe(null);
  });
  it('never sends a layout computed across an invalidation, and sends a completed drag once with no late replay', async () => {
    vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValue(detail());
    const writes = vi.spyOn(apiClient, 'updateNodePositions').mockResolvedValue({ ok: true });
    const elk = deferred<Record<string,{ x: number; y: number }>>();
    vi.spyOn(layout, 'computeElkLayout').mockReturnValueOnce(elk.promise);
    const f = fixture(); await state().openTask('a'); f.ready(); await f.answer(720, 1);
    const arranging = state().runAutoLayout(true);
    f.notice(2); await f.answer(900, 2);
    elk.resolve({ frame: { x: 150, y: 50 } }); await arranging;
    expect(writes).not.toHaveBeenCalled();
    state().setNodeUserPosition('frame', { x: 17, y: 29 });
    state().flushPersistedPositions();
    f.notice(3); await f.answer(900, 3);
    state().flushPersistedPositions();
    expect(writes.mock.calls).toEqual([['a', [{ nodeId: 'frame', x: 17, y: 29, userPositioned: true }]]]);
  });
  it('finishes an explicitly admitted layout once across an unrelated same-generation read', async () => {
    vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValue(detail());
    const writes = vi.spyOn(apiClient, 'updateNodePositions').mockResolvedValue({ ok: true });
    const elk = deferred<Record<string,{ x: number; y: number }>>();
    vi.spyOn(layout, 'computeElkLayout').mockReturnValueOnce(elk.promise);
    const f = fixture(); await state().openTask('a'); f.ready(); await f.answer(720, 1);
    const arranging = state().runAutoLayout(true);
    f.notice(2);
    elk.resolve({ frame: { x: 20, y: 30 } }); await tick();
    expect(writes).not.toHaveBeenCalled();
    await f.answer(720, 2); await arranging;
    expect(writes.mock.calls).toEqual([['a', [{ nodeId: 'frame', x: 20, y: 30, userPositioned: false }]]]);
  });
  it('keeps opted-in late cold reads and legacy run/chat catch-up scoped to the actual visit', async () => {
    const old = deferred<ReturnType<typeof detail>>();
    const api = vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce(detail('b')).mockResolvedValueOnce(detail('a'));
    const f = fixture();
    const first = state().openTask('a'); f.ready(); const oldRead = f.reads.at(-1)!;
    await state().openTask('b'); await state().openTask('a'); f.ready(); await f.answer(900, 3);
    oldRead.resolve({ graph: detail('a', 460).graph, revision: 1, generation: 1 });
    old.resolve({ ...detail(), task: { ...detail().task, title: 'obsolete visit' } }); await first;
    expect([state().activeTask?.title,state().graph?.nodes[0]?.groupSize?.width]).toEqual(['a',900]);
    const d = deferred<ReturnType<typeof detail>>(); api.mockReturnValueOnce(d.promise);
    const sync = state().syncActiveTaskSilently();
    state().applyEvent({ type: 'chat.delta', taskId: 'a', messageId: 'm', delta: 'draft', timestamp: 1 });
    const run = { id: 'r', nodeId: 'frame', status: 'running' as const, steps: [], output: 'live', startedAt: 1,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      compiledContext: { nodeId: 'frame', rootGoal: '', slices: [], totalTokens: 0, budgetTokens: 10, compiledAt: 1 } };
    state().applyEvent({ type: 'graph.patched', taskId: 'a', graphId: 'g-a', upsertRuns: [run], timestamp: 1 });
    d.resolve(detail()); await sync;
    expect([state().streamingMessages.m?.text,state().runs.r?.output,state().graph?.nodes[0]?.groupSize?.width]).toEqual(['draft','live',900]);
  });
});
