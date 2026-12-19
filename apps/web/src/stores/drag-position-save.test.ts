import { GraphSchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as canvasLayout from '../features/canvas/layout';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';
import { useGraphStore } from './graphStore';
import { useLayoutStore } from './layoutStore';

const { sessionFetch, hasLocalSession } = vi.hoisted(() => ({
  sessionFetch: vi.fn<typeof fetch>(), hasLocalSession: vi.fn(() => true),
}));
vi.mock('../services/local-session', () => ({ sessionFetch, hasLocalSession }));
const graph = useGraphStore.getState;
const notifications = () => useNotificationStore.getState().items;
const fail = () => Response.json({ error: 'private synthetic disk information' }, { status: 500 });
function defer() {
  let resolve!: (r: Response) => void;
  let reject!: (e: Error) => void;
  sessionFetch.mockReturnValueOnce(new Promise<Response>((ok, nope) => { resolve = ok; reject = nope; }));
  return { resolve, reject };
}
const tick = () => vi.advanceTimersByTimeAsync(0);
const positions = () => sessionFetch.mock.calls.map(([url, request]) => ({ url, method: request?.method, body: JSON.parse(String(request?.body)) }));
const move = (id: string, x: number, y: number, dragging = true) => graph().setNodeUserPosition(id, { x, y }, dragging);
const flush = () => graph().flushPersistedPositions();
const drop = (id: string, x: number, y: number) => { move(id, x, y); move(id, x, y, false); };

function start(taskId = 'a', createdAt = 4) {
  const loaded = GraphSchema.parse({
    id: 'graph-' + taskId, taskId, title: 'Canvas', rootGoal: '', repoPath: '', createdAt, updatedAt: 5, edges: [],
    nodes: [
      { id: 'g', type: 'group', title: 'Group', prompt: '', position: { x: 100, y: 100 }, userPositioned: true },
      { id: 'h', type: 'plan', title: 'Other', prompt: '', position: { x: 300, y: 200 }, userPositioned: true },
    ],
  });
  useLayoutStore.getState().setRoute({ kind: 'task', taskId });
  useGraphStore.setState({
    graph: loaded, activeTaskId: taskId,
    userPositions: { g: loaded.nodes[0]!.position, h: loaded.nodes[1]!.position },
    layoutPositions: { g: loaded.nodes[0]!.position, h: loaded.nodes[1]!.position },
  });
  return loaded;
}

function peerMove(nodeId: string, x: number, y: number) {
  const node = graph().graph!.nodes.find(n => n.id === nodeId)!;
  graph().applyEvent({
    type: 'graph.patched', graphId: 'graph-a', taskId: 'a', timestamp: 1,
    upsertNodes: [{ ...node, position: { x, y }, userPositioned: true }],
  });
}

describe('ordinary drag-position save feedback', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionFetch.mockReset();
    hasLocalSession.mockReturnValue(true);
    useNotificationStore.setState({ items: [] });
    start();
  });
  afterEach(() => {
    graph().clearActiveTask();
    useNotificationStore.setState({ items: [] });
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('tells the truth after a failed write without another read/write or silently restoring an earlier position', async () => {
    const saving = defer();
    move('g', 157.7, 161.4);
    move('g', 157.7, 161.4, false);
    flush();
    saving.resolve(fail());
    await tick();

    expect(notifications()).toEqual([expect.objectContaining({ kind: 'error', announce: true,
      message: expect.stringMatching(/未能确认|could not confirm/i) })]);
    expect(notifications()[0]?.message).not.toContain('private synthetic');
    expect(graph().layoutPositions.g).toEqual({ x: 157.7, y: 161.4 });
    expect(graph().graph?.nodes[0]?.position).toEqual({ x: 100, y: 100 });
    expect(positions()).toEqual([{
      url: '/api/tasks/a/graph/positions', method: 'PATCH',
      body: { positions: [{ nodeId: 'g', x: 157.7, y: 161.4, userPositioned: true }] },
    }]);
  });

  it('reports a rejected response only as unconfirmed and allows a manual retry without a new alert on success', async () => {
    const uncertain = defer();
    drop('g', 165, 175); flush();
    uncertain.reject(new TypeError('synthetic connection loss'));
    await tick();
    expect(notifications()).toHaveLength(1);
    const retried = defer();
    drop('g', 205, 225); flush();
    retried.resolve(Response.json({ ok: true }));
    await tick();
    expect(notifications()).toHaveLength(1);
    expect(sessionFetch).toHaveBeenCalledTimes(2);
    expect(graph().layoutPositions.g).toEqual({ x: 205, y: 225 });
  });

  it('invalidates the old notice when a new move is in progress, before its final request', async () => {
    const older = defer();
    drop('g', 180, 200); flush();
    move('g', 240, 255);
    expect(sessionFetch).toHaveBeenCalledTimes(1);
    older.resolve(fail());
    await tick();
    expect(notifications()).toEqual([]);
    const newer = defer();
    move('g', 240, 255, false); flush();
    newer.resolve(fail());
    await tick();
    expect(notifications()).toHaveLength(1);
    expect(sessionFetch).toHaveBeenCalledTimes(2);
  });

  it('reports once for the remaining relevant node of a multi-node batch, without ignoring a peer edit', async () => {
    const saving = defer();
    drop('g', 180, 195);
    drop('h', 390, 280);
    flush();
    peerMove('g', 290, 330);
    saving.resolve(fail());
    await tick();
    expect(positions()).toEqual([{
      url: '/api/tasks/a/graph/positions', method: 'PATCH',
      body: { positions: [{ nodeId: 'g', x: 180, y: 195, userPositioned: true }, { nodeId: 'h', x: 390, y: 280, userPositioned: true }] },
    }]);
    expect(notifications()).toHaveLength(1);
    expect(graph().layoutPositions.g).toEqual({ x: 290, y: 330 });
    expect(graph().layoutPositions.h).toEqual({ x: 390, y: 280 });
  });

  it('does not report after a peer confirms the displayed position, or after another position was observed and replaced', async () => {
    const older = defer();
    drop('g', 170, 196); flush();
    peerMove('g', 170, 196);
    older.resolve(fail());
    await tick();
    expect(notifications()).toEqual([]);
    const pending = defer();
    drop('g', 225, 245); flush();
    peerMove('g', 270, 280);
    peerMove('g', 170, 196);
    pending.resolve(fail());
    await tick();
    expect(notifications()).toEqual([]);
    expect(graph().layoutPositions.g).toEqual({ x: 170, y: 196 });
    expect(sessionFetch).toHaveBeenCalledTimes(2);
  });

  it.each(['no travel', 'resize position', 'keyboard-only unchanged path', 'Auto Layout'])('does not give drag feedback on %s', async (kind) => {
    const failed = defer();
    if (kind === 'Auto Layout') {
      vi.spyOn(canvasLayout, 'computeElkLayout').mockResolvedValueOnce({ g: { x: 200, y: 280 } });
      await graph().runAutoLayout(true);
    } else {
      if (kind === 'no travel') {
        move('g', 100, 100);
        move('g', 100, 100, false);
      }
      if (kind === 'resize position') graph().setNodeUserPosition('g', { x: 185, y: 285 });
      if (kind === 'keyboard-only unchanged path') move('g', 140, 140, false);
      flush();
    }
    failed.resolve(fail());
    await tick();
    expect(notifications()).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(1); // Preserve even the legacy no-op/arrangement write.
  });

  it('does not transfer queued feedback to a same-ID node recreated before the original flush', async () => {
    const pending = defer();
    drop('g', 180, 200);
    const node = graph().graph!.nodes[0]!;
    graph().applyEvent({ type: 'graph.patched', graphId: 'graph-a', taskId: 'a', timestamp: 1, removeNodeIds: ['g'] });
    graph().applyEvent({ type: 'graph.patched', graphId: 'graph-a', taskId: 'a', timestamp: 2, upsertNodes: [{ ...node, position: { x: 4, y: 8 } }] });
    flush();
    pending.resolve(fail());
    await tick();
    expect(notifications()).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(1); // Legacy flush behavior is unchanged.
  });

  it('does not infer success from apparent equality with a position last read before earlier saves', async () => {
    const accepted = defer();
    move('g', 180, 100);
    move('g', 180, 100, false);
    flush();
    accepted.resolve(Response.json({ ok: true }));
    await tick();
    expect(graph().graph?.nodes[0]?.position).toEqual({ x: 100, y: 100 });
    expect(graph().layoutPositions.g).toEqual({ x: 180, y: 100 });
    expect(notifications()).toEqual([]);

    const failed = defer();
    move('g', 100, 100);
    move('g', 100, 100, false);
    flush();
    failed.resolve(fail());
    await tick();
    expect(notifications()).toHaveLength(1);
    expect(graph().layoutPositions.g).toEqual({ x: 100, y: 100 });
    expect(sessionFetch).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])('gives the existing final write ownership after the 450ms mid-drag batch (final succeeds = %s)', async (finalSuccess) => {
    const middle = defer();
    const final = defer();
    move('g', 180, 200);
    await vi.advanceTimersByTimeAsync(451);
    expect(sessionFetch).toHaveBeenCalledTimes(1);
    move('g', 180, 200, false);
    flush();
    expect(sessionFetch).toHaveBeenCalledTimes(2);
    if (finalSuccess) {
      final.resolve(Response.json({ ok: true }));
      await tick();
      middle.resolve(fail());
    } else {
      middle.resolve(Response.json({ ok: true }));
      await tick();
      final.resolve(fail());
    }
    await tick();
    expect(notifications()).toHaveLength(finalSuccess ? 0 : 1);
    expect(positions()[0]).toEqual(positions()[1]); // Deliberately keep both legacy requests.
    expect(graph().layoutPositions.g).toEqual({ x: 180, y: 200 });
  });

  it.each([true, false])('waits for release when the interim failure arrives early (final succeeds = %s)', async (finalSuccess) => {
    const middle = defer();
    const final = defer();
    move('g', 180, 200);
    await vi.advanceTimersByTimeAsync(451);
    middle.resolve(fail());
    await tick();
    expect(sessionFetch).toHaveBeenCalledTimes(1);
    expect(notifications()).toEqual([]);

    move('g', 180, 200, false);
    flush();
    final.resolve(finalSuccess ? Response.json({ ok: true }) : fail());
    await tick();
    expect(notifications()).toHaveLength(finalSuccess ? 0 : 1);
    expect(sessionFetch).toHaveBeenCalledTimes(2);
    expect(positions()[0]).toEqual(positions()[1]);
    expect(graph().layoutPositions.g).toEqual({ x: 180, y: 200 });
  });

  it('still reports a released node in a batch with an unrelated held gesture, and does not clear its alert', async () => {
    const mixed = defer();
    move('g', 190, 200);
    drop('h', 300, 280);
    flush();
    mixed.resolve(fail());
    await tick();
    expect(notifications()).toHaveLength(1);
    const otherNotice = notifications()[0]?.id;
    expect(positions()[0]?.body.positions).toHaveLength(2);

    const final = defer();
    move('g', 190, 200, false);
    flush();
    final.resolve(Response.json({ ok: true }));
    await tick();
    expect(notifications().map((item) => item.id)).toEqual([otherNotice]);
    expect(positions()[1]?.body.positions).toEqual([{ nodeId: 'g', x: 190, y: 200, userPositioned: true }]);
  });

  it.each(['different task', 'same ID reentry', 'project route', 'reset', 'delete and re-add', 'session expired', 'abort'])('does not report an obsolete or already handled failure: %s', async (kind) => {
    const pending = defer();
    drop('g', 180, 200); flush();
    if (kind === 'different task') start('b');
    if (kind === 'same ID reentry') { graph().clearActiveTask(); start(); }
    if (kind === 'project route') {
      useLayoutStore.getState().setRoute({ kind: 'project', projectId: 'p' });
      useLayoutStore.getState().setRoute({ kind: 'task', taskId: 'a' });
    }
    if (kind === 'reset') start('a', 9);
    if (kind === 'delete and re-add') {
      const node = graph().graph!.nodes[0]!;
      graph().applyEvent({ type: 'graph.patched', graphId: 'graph-a', taskId: 'a', timestamp: 1, removeNodeIds: ['g'] });
      graph().applyEvent({ type: 'graph.patched', graphId: 'graph-a', taskId: 'a', timestamp: 2, upsertNodes: [node] });
    }
    if (kind === 'session expired') hasLocalSession.mockReturnValue(false);
    if (kind === 'abort') pending.reject(new DOMException('already handled', 'AbortError'));
    else pending.resolve(fail());
    await tick();
    expect(notifications()).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(1);
  });
});
