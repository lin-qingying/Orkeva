import { GraphSchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLayoutStore } from '../../stores/layoutStore';
import { useGraphStore } from '../../stores/graphStore';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { captureEdgeHistoryVisit, cutEdgeWithUndo, executeEdgeCut, recordCreatedEdgeUndo } from './cut-edge-with-undo';

const sessionFetch = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock('../../services/local-session', () => ({ sessionFetch }));
const state = useGraphStore.getState;

function show(locked = true) {
  const graph = GraphSchema.parse({
    id: 'graph', taskId: 'task', title: 'Graph', repoPath: '', rootGoal: '', createdAt: 4, updatedAt: 4,
    nodes: [
      { id: 'document', title: 'Source', prompt: '', type: 'artifact', position: { x: 0, y: 0 } },
      { id: 'review', title: 'Review', prompt: '', type: 'review', position: { x: 0, y: 0 },
        ...(locked ? { reviewDocumentBindingRevision: 1, reviewDocumentInput: {
          contract: 'review-document-revision-v1', port: 'required-document', edgeId: 'old',
          sourceNodeId: 'document', revisionId: 'chosen', revisionVersion: 1, materialIdentity: 'a'.repeat(64),
        } } : {}),
      },
    ],
    edges: [{ id: 'old', source: 'document', target: 'review', payloadMode: 'full', enabled: false, label: 'Original label' }],
  });
  useLayoutStore.getState().setRoute({ kind: 'task', taskId: 'task' });
  useGraphStore.setState({ graph, activeTaskId: 'task', loadingTask: false, selectedEdgeId: 'old', undoStack: [], redoStack: [] });
  return graph;
}

const reply = (body: object, status = 200) => sessionFetch.mockResolvedValueOnce(Response.json(body, { status }));
const restored = (id: string) => ({ edge: { id, source: 'document', target: 'review', payloadMode: 'full', edgeKind: 'context', enabled: false, label: 'Original label' } });
const createBody = JSON.stringify({ source: 'document', target: 'review', payloadMode: 'full', edgeKind: 'context', label: 'Original label', enabled: false, expectedGraph: { graphId: 'graph', graphCreatedAt: 4 } });
const paths = () => sessionFetch.mock.calls.map(([url, options]) => [url, options?.method, options?.body]);
const cut = (locked = true) => {
  const g = show(locked);
  return cutEdgeWithUndo('task', 'old', g.edges[0]!, 'Cut', false);
};

describe('Undo entries for fixed Review edges', () => {
  beforeEach(() => {
    sessionFetch.mockReset();
    useNotificationStore.setState({ items: [] });
  });
  afterEach(() => {
    state().clearActiveTask();
    useNotificationStore.setState({ items: [] });
  });

  it('sends only each single-use token for locked Undo/Redo, never a guessed edge creation', async () => {
    reply({ ok: true, lockedReviewUndo: 'first' });
    await cut();
    expect(state().undoStack[0]?.edgeHistoryMode).toBe('fixed-review');
    reply({ ok: true, token: 'second' });
    reply({ ok: true, token: 'third' });
    expect(await state().undoCanvas()).toBe('Cut');
    expect(await state().redoCanvas()).toBe('Cut');
    expect(paths()).toEqual([
      ['/api/tasks/task/edges/old?graphId=graph&graphCreatedAt=4', 'DELETE', undefined],
      ['/api/tasks/task/edges/locked-review-undo', 'POST', '{"token":"first"}'],
      ['/api/tasks/task/edges/locked-review-undo', 'POST', '{"token":"second"}'],
    ]);
  });

  it.each([{ ok: true }, { ok: true, lockedReviewUndo: null }])(
    'does not register a generic recreate when a known fixed cut lacks a server token (%j)', async (replyBody) => {
      reply(replyBody);
      await cut();
      expect(state().undoStack).toEqual([]);
      expect(await state().undoCanvas()).toBeNull();
      expect(useNotificationStore.getState().items.at(-1)?.message).toMatch(/cannot safely be undone/);
      expect(sessionFetch).toHaveBeenCalledOnce();
    },
  );

  it('keeps ordinary unlocked Undo/Redo using an ordinary recreated edge', async () => {
    reply({ ok: true });
    await cut(false);
    expect(state().undoStack[0]?.edgeHistoryMode).toBe('unlocked-only');
    reply(restored('recreated'), 201);
    reply({ ok: true });
    expect(await state().undoCanvas()).toBe('Cut');
    expect(await state().redoCanvas()).toBe('Cut');
    expect(paths()).toEqual([
      ['/api/tasks/task/edges/old?graphId=graph&graphCreatedAt=4', 'DELETE', undefined],
      ['/api/tasks/task/edges', 'POST', createBody],
      ['/api/tasks/task/edges/recreated?history=unlocked&graphId=graph&graphCreatedAt=4', 'DELETE', undefined],
    ]);
  });

  it('retires an old Create entry that the server finds is now fixed, without a redo or new edge', async () => {
    const g = show(false);
    recordCreatedEdgeUndo('task', g.edges[0]!, 'Create edge', false, captureEdgeHistoryVisit('task'));
    reply({ code: 'locked-review-edge-changed', error: 'review fixed elsewhere' }, 409);
    await expect(state().undoCanvas()).rejects.toThrow('older Undo or Redo entry is no longer available');
    expect(await state().redoCanvas()).toBeNull();
    expect(state().undoStack).toEqual([]);
    expect(paths()).toEqual([['/api/tasks/task/edges/old?history=unlocked&graphId=graph&graphCreatedAt=4', 'DELETE', undefined]]);
  });

  it('retires an old cut Redo when the server finds that the ordinary restoration is now fixed', async () => {
    reply({ ok: true });
    await cut(false);
    reply(restored('restored-then-fixed'), 201);
    expect(await state().undoCanvas()).toBe('Cut');
    reply({ code: 'locked-review-edge-changed', error: 'review fixed elsewhere' }, 409);
    await expect(state().redoCanvas()).rejects.toThrow('older Undo or Redo entry is no longer available');
    expect(await state().undoCanvas()).toBeNull();
    expect(state().redoStack).toEqual([]);
    expect(paths().at(-1)).toEqual([
      '/api/tasks/task/edges/restored-then-fixed?history=unlocked&graphId=graph&graphCreatedAt=4', 'DELETE', undefined,
    ]);
    expect(sessionFetch).toHaveBeenCalledTimes(3);
  });

  it('preserves ordinary unpinned Create Undo and Redo and uses the new ID on the next Undo', async () => {
    const g = show(false);
    recordCreatedEdgeUndo('task', g.edges[0]!, 'Create edge', false, captureEdgeHistoryVisit('task'));
    reply({ ok: true });
    reply(restored('new-ordinary'), 201);
    reply({ ok: true });
    expect(await state().undoCanvas()).toBe('Create edge');
    expect(await state().redoCanvas()).toBe('Create edge');
    expect(await state().undoCanvas()).toBe('Create edge');
    expect(paths()).toEqual([
      ['/api/tasks/task/edges/old?history=unlocked&graphId=graph&graphCreatedAt=4', 'DELETE', undefined],
      ['/api/tasks/task/edges', 'POST', createBody],
      ['/api/tasks/task/edges/new-ordinary?history=unlocked&graphId=graph&graphCreatedAt=4', 'DELETE', undefined],
    ]);
  });

  it('retires only a definitive stale locked history entry, with no success or replacement operation', async () => {
    const g = show();
    const older = { label: 'Earlier operation', undo: vi.fn(), redo: vi.fn() };
    state().pushUndoEntry(older);
    reply({ ok: true, lockedReviewUndo: 'outdated' });
    await cutEdgeWithUndo('task', 'old', g.edges[0]!, 'Cut', false);
    reply({ code: 'locked-review-edge-changed', error: 'stale' }, 409);
    await expect(state().undoCanvas()).rejects.toThrow('The canvas was not changed');
    expect(state().undoStack).toEqual([older]);
    expect(state().redoStack).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(2);
  });

  it('does not double-use a token or pop a newer history entry while a guarded undo returns', async () => {
    reply({ ok: true, lockedReviewUndo: 'first' });
    await cut();
    let finish!: (result: Response) => void;
    sessionFetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = state().undoCanvas();
    expect(await state().undoCanvas()).toBeNull();
    const newer = { label: 'Newer operation', undo: vi.fn(), redo: vi.fn() };
    state().pushUndoEntry(newer);
    finish(Response.json({ ok: true, token: 'unused-redo' }));
    expect(await pending).toBeNull();
    expect(state().undoStack).toEqual([newer]);
    expect(state().redoStack).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledTimes(2);
  });

  it('requires an actual successful cut before clearing selection or creating history', async () => {
    show(false);
    let finish!: (result: Response) => void;
    sessionFetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = executeEdgeCut('task', 'old', 'Cut', false);
    expect(state().selectedEdgeId).toBe('old');
    expect(await executeEdgeCut('task', 'old', 'Cut', false)).toBe(false);
    expect(sessionFetch).toHaveBeenCalledOnce();
    finish(Response.json({ ok: false }));
    await expect(pending).rejects.toThrow('Could not confirm connection removal');
    expect(state().selectedEdgeId).toBe('old');
    expect(state().undoStack).toEqual([]);
    expect(useNotificationStore.getState().items).toEqual([]);
    reply({ ok: true });
    expect(await executeEdgeCut('task', 'old', 'Cut', false)).toBe(true);
    expect(state().selectedEdgeId).toBeNull();
    expect(state().undoStack).toHaveLength(1);
  });

  it('does not publish old action failure or success after another visit', async () => {
    for (const successful of [true, false]) {
      show(false);
      let finish!: (result: Response) => void;
      sessionFetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      const pending = executeEdgeCut('task', 'old', 'Cut', false);
      state().clearActiveTask();
      show(false);
      finish(Response.json({ ok: successful }));
      expect(await pending).toBe(false);
      expect(state().selectedEdgeId).toBe('old');
      expect(state().undoStack).toEqual([]);
      expect(useNotificationStore.getState().items).toEqual([]);
    }
  });

  it('does not claim Undo success or accept a different restored edge on weak 201', async () => {
    reply({ ok: true });
    await cut(false);
    reply({ edge: { ...restored('wrong').edge, enabled: true } }, 201);
    await expect(state().undoCanvas()).rejects.toThrow('Could not confirm that the connection was fully restored');
    expect(state().undoStack).toHaveLength(1);
    expect(state().redoStack).toEqual([]);
    reply(restored('correct'), 201);
    expect(await state().undoCanvas()).toBe('Cut');
    expect(state().redoStack).toHaveLength(1);
    reply({ ok: false });
    await expect(state().redoCanvas()).rejects.toThrow('Could not confirm connection removal');
    expect(state().redoStack).toHaveLength(1);
  });

  it('distinguishes stale graph history from fixed Review and retires the unusable record', async () => {
    reply({ ok: true });
    await cut(false);
    reply({ code: 'canvas-edge-graph-changed', error: 'graph changed' }, 409);
    await expect(state().undoCanvas()).rejects.toThrow('The graph changed');
    expect(state().undoStack).toEqual([]);
    expect(state().redoStack).toEqual([]);
    show(false);
    reply({ code: 'canvas-edge-graph-changed', error: 'graph changed' }, 409);
    await expect(executeEdgeCut('task', 'old', 'Cut', false)).rejects.toThrow('No connection was removed');
    expect(state().selectedEdgeId).toBe('old');
  });

  it('guards a locked receipt from a previous visit even when reopening the same task and graph', async () => {
    const g = show();
    let finish!: (result: Response) => void;
    sessionFetch.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = cutEdgeWithUndo('task', 'old', g.edges[0]!, 'Cut', true);
    state().clearActiveTask();
    show();
    finish(Response.json({ ok: true, lockedReviewUndo: 'old-visit' }));
    await pending;
    expect(state().undoStack).toEqual([]);
    expect(sessionFetch).toHaveBeenCalledOnce();
  });
});
