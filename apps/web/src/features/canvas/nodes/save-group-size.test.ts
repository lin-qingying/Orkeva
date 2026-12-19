import { GraphSchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from '../../../stores/graphStore';
import { useLayoutStore } from '../../../stores/layoutStore';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import { saveGroupSize, supersedeGroupSizeNotice } from './save-group-size';

const { sessionFetch, hasLocalSession } = vi.hoisted(() => ({
  sessionFetch: vi.fn<typeof fetch>(), hasLocalSession: vi.fn(() => true),
}));
vi.mock('../../../services/local-session', () => ({ sessionFetch, hasLocalSession }));

const message = 'Could not confirm the group size was saved. Drag a resize handle again to retry.';
const initial = { width: 460, height: 300 };
const target = { width: 720, height: 420 };
const snapshot = (taskId = 'a', createdAt = 4) => GraphSchema.parse({
  id: 'graph-' + taskId, taskId, title: 'Canvas', rootGoal: '', repoPath: '', createdAt, updatedAt: 5, edges: [],
  nodes: [
    { id: 'g', type: 'group', title: 'Group', prompt: '', position: { x: 3, y: 3 }, groupSize: initial },
    { id: 'h', type: 'group', title: 'Other group', prompt: '', position: { x: 30, y: 30 }, groupSize: initial },
  ],
});
const show = (taskId = 'a', createdAt = 4) => {
  useLayoutStore.getState().setRoute({ kind: 'task', taskId });
  useGraphStore.setState({ activeTaskId: taskId, graph: snapshot(taskId, createdAt) });
};
function deferredResponse() {
  let resolve!: (v: Response) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Response>((ok, fail) => { resolve = ok; reject = fail; });
  sessionFetch.mockReturnValueOnce(promise);
  return { resolve, reject };
}
const fail = () => Response.json({ error: 'Private synthetic disk detail (not for UI)' }, { status: 500 });
const success = () => Response.json({ node: {} });
const requests = () => sessionFetch.mock.calls.map(([path, options]) => [path, options?.method, options?.body]);
const notices = () => useNotificationStore.getState().items.map(({ message: text, kind }) => ({ text, kind }));
const resize = (groupSize = target, nodeId = 'g') => saveGroupSize('a', nodeId, groupSize, message);
const replaceSize = (width: number, nodeId = 'g') => {
  const current = useGraphStore.getState();
  const node = current.graph!.nodes.find(n => n.id === nodeId)!;
  current.applyEvent({
    type: 'graph.patched', graphId: 'graph-a', taskId: 'a', timestamp: 1,
    upsertNodes: [{ ...node, groupSize: { ...initial, width } }],
  });
};

describe('group size save confirmation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    sessionFetch.mockReset();
    hasLocalSession.mockReturnValue(true);
    useNotificationStore.setState({ items: [] });
    show();
  });
  afterEach(() => {
    useGraphStore.getState().clearActiveTask();
    useNotificationStore.setState({ items: [] });
    vi.useRealTimers();
  });

  it('reports an unconfirmed resize once, without changing the graph or retrying the request', async () => {
    const theGraph = useGraphStore.getState().graph;
    const pending = deferredResponse();
    const saving = resize();
    pending.resolve(fail());
    await saving;
    expect(notices()).toEqual([{ kind: 'error', text: message }]);
    expect(useNotificationStore.getState().items[0]).toMatchObject({ announce: true });
    expect(useNotificationStore.getState().items[0]?.canvasReadOnly).toBeUndefined();
    expect(useGraphStore.getState().graph).toBe(theGraph);
    expect(requests()).toEqual([['/api/tasks/a/nodes/g', 'PATCH', JSON.stringify({ groupSize: target })]]);
  });

  it('uses uncertain wording for a network error but remains silent for an already handled abort or success', async () => {
    const first = deferredResponse(), second = deferredResponse(), third = deferredResponse();
    const net = resize(), abort = resize(), accepted = resize();
    first.reject(new TypeError('fetch rejected'));
    second.reject(new DOMException('aborted', 'AbortError'));
    third.resolve(success());
    await Promise.all([net, abort, accepted]);
    expect(notices()).toEqual([]);
    const uncertain = deferredResponse();
    const later = resize();
    uncertain.reject(new TypeError('response unavailable'));
    await later;
    expect(notices()).toEqual([{ kind: 'error', text: message }]);
    useNotificationStore.setState({ items: [] });
    const latestAbort = deferredResponse();
    const last = resize();
    latestAbort.reject(new DOMException('aborted', 'AbortError'));
    await last;
    expect(notices()).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(5);
  });

  it('reports only the newer local rejection regardless of which request settles first', async () => {
    const older = deferredResponse(), newer = deferredResponse();
    const oldSave = resize(), newSave = resize({ width: 900, height: 500 });
    newer.resolve(fail());
    await newSave;
    older.resolve(fail());
    await oldSave;
    expect(notices()).toEqual([{ kind: 'error', text: message }]);
    expect(sessionFetch).toHaveBeenCalledTimes(2);
  });

  it('invalidates the old notice once the current node is resized, with no new PATCH before release', async () => {
    const pending = deferredResponse();
    const saving = resize();
    supersedeGroupSizeNotice('a', useGraphStore.getState().graph!.nodes[0]!);
    pending.resolve(fail());
    await saving;
    expect(notices()).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(1);
    deferredResponse().resolve(success());
    await resize({ width: 900, height: 500 });
    expect(sessionFetch).toHaveBeenCalledTimes(2);
    expect(notices()).toEqual([]);
  });

  it('does not let stale same-ID node activities clear the current notice', async () => {
    const pending = deferredResponse();
    const saving = resize();
    supersedeGroupSizeNotice('b', snapshot('b').nodes[0]!);
    supersedeGroupSizeNotice('a', snapshot('a').nodes[0]!);
    pending.resolve(fail());
    await saving;
    expect(notices()).toEqual([{ kind: 'error', text: message }]);
  });

  it('preserves an observed committed size and ignores old errors even if the same size later reappears', async () => {
    const failed = deferredResponse();
    const saving = resize();
    replaceSize(900);
    failed.resolve(fail());
    await saving;
    expect(useGraphStore.getState().graph?.nodes[0]?.groupSize?.width).toBe(900);
    expect(notices()).toEqual([]);
    const delayed = deferredResponse();
    const second = resize();
    replaceSize(460);
    replaceSize(900);
    delayed.resolve(fail());
    await second;
    expect(notices()).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(2);
  });

  it('still reports a present failure after an unrelated group received a valid size update', async () => {
    const pending = deferredResponse();
    const saving = resize();
    replaceSize(900, 'h');
    pending.resolve(fail());
    await saving;
    expect(notices()).toEqual([{ kind: 'error', text: message }]);
    expect(useGraphStore.getState().graph?.nodes[1]?.groupSize?.width).toBe(900);
  });

  it.each(['other task', 'same task reentry', 'project view', 'reset', 'deletion', 'pairing expired'])('suppresses an obsolete error after %s', async (change) => {
    const pending = deferredResponse();
    const saving = resize();
    if (change === 'other task') show('b');
    if (change === 'same task reentry') {
      useGraphStore.getState().clearActiveTask();
      show();
    }
    if (change === 'project view') {
      useLayoutStore.getState().setRoute({ kind: 'project', projectId: 'p' });
      useLayoutStore.getState().setRoute({ kind: 'task', taskId: 'a' });
    }
    if (change === 'reset') show('a', 42);
    if (change === 'deletion') {
      useGraphStore.getState().applyEvent({
        type: 'graph.patched', taskId: 'a', graphId: 'graph-a', timestamp: 23, removeNodeIds: ['g'],
      });
    }
    if (change === 'pairing expired') hasLocalSession.mockReturnValue(false);
    pending.resolve(fail());
    await saving;
    expect(notices()).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledExactlyOnceWith('/api/tasks/a/nodes/g', expect.objectContaining({ method: 'PATCH' }));
  });
});
