import { deferred } from '../../test-utils/deferred';
import { EdgeSchema } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import { createNodeDeleteActions } from './node-delete-actions';
import {
  canConfirmNodeDelete, DELETE_SELECTION_COMMAND_ID, resolveDeleteSelection, shouldClearDeletedNodeSelection,
  type NodeDeleteRequest, type PendingNodeDelete,
} from './delete-selection';

type State = Parameters<typeof resolveDeleteSelection>[1];
const task = { kind: 'task', taskId: 'task-1' } as const;
const edge = EdgeSchema.parse({ id: 'edge-1', source: 'node-a', target: 'node-b' });
const graph: NonNullable<State['graph']> = {
  id: 'graph-1', taskId: 'task-1', createdAt: 15, edges: [edge],
  nodes: [
    { id: 'node-a', title: 'First selected work', type: 'plan' },
    { id: 'node-b', title: 'Second selected work', type: 'code' },
    { id: 'root', title: 'Primary goal', type: 'goal' },
  ],
};
const state: State = {
  activeTaskId: 'task-1', selectedNodeId: 'node-a', selectedEdgeId: null,
  graph, loadingTask: false, getTaskVisit: () => 2,
};
const click = { kind: 'node', taskId: 'task-1', nodeId: 'node-a' } satisfies NodeDeleteRequest;

describe('shared Delete selection identity', () => {
  it('retains the persisted ID and resolves keyboard selection to the same exact node as its icon', () => {
    expect(DELETE_SELECTION_COMMAND_ID).toBe('deleteEdge');
    expect(resolveDeleteSelection(task, state)).toEqual({
      ...click, title: 'First selected work', graphId: graph.id, graphCreatedAt: 15, visit: 2,
    });
    expect(resolveDeleteSelection(task, state, click)).toEqual(resolveDeleteSelection(task, state));
    expect(resolveDeleteSelection(task, { ...state, selectedNodeId: null, selectedEdgeId: edge.id }))
      .toMatchObject({ kind: 'edge', edge });
    expect(resolveDeleteSelection(task, { ...state, selectedNodeId: 'root' })).toBeNull();
    expect(resolveDeleteSelection(task, { ...state, selectedNodeId: null })).toBeNull();
  });

  it('never lets malformed or stale explicit inspector args delete a different selection or edge', () => {
    for (const request of [null, {}, [], 'node-a', { kind: 'edge', taskId: 'task-1', nodeId: 'node-a' },
      { ...click, taskId: 'task-2' }, { ...click, nodeId: 'node-b' },
      { ...click, nodeId: ' ' }, { ...click, extra: true }, Object.create(click)]) {
      expect(resolveDeleteSelection(task, state, request)).toBeNull();
      expect(resolveDeleteSelection(task, { ...state, selectedEdgeId: edge.id }, request)).toBeNull();
    }
    expect(resolveDeleteSelection(task, { ...state, selectedEdgeId: edge.id }, click)).toBeNull();
    expect(resolveDeleteSelection(task, { ...state, selectedEdgeId: 'missing-edge' })).toBeNull();
    expect(resolveDeleteSelection(task, { ...state, selectedNodeId: 'node-b' }, click)).toBeNull();
    expect(resolveDeleteSelection(task, { ...state, selectedNodeId: 'root' }, { ...click, nodeId: 'root' })).toBeNull();
  });

  it('keeps the confirmed identity immutable and never clears another selection or visit on late completion', () => {
    const target = resolveDeleteSelection(task, state, click) as PendingNodeDelete;
    const nextSelection = { ...state, selectedNodeId: 'node-b' };
    expect(canConfirmNodeDelete(task, nextSelection, target)).toBe(true);
    expect(target.nodeId).toBe('node-a');
    expect(target.title).toBe('First selected work');
    expect(shouldClearDeletedNodeSelection(task, nextSelection, target)).toBe(false);
    expect(shouldClearDeletedNodeSelection(task, state, target)).toBe(true);
    for (const changed of [{ ...state, activeTaskId: 'another' }, { ...state, loadingTask: true },
      { ...state, getTaskVisit: () => 3 }, { ...state, graph: { ...graph, createdAt: 16 } }]) {
      expect(canConfirmNodeDelete(task, changed, target)).toBe(false);
      expect(shouldClearDeletedNodeSelection(task, changed, target)).toBe(false);
    }
    expect(canConfirmNodeDelete({ kind: 'new_task', projectId: null }, state, target)).toBe(false);
    expect(canConfirmNodeDelete(task, { ...state, graph: { ...graph, nodes: [] } }, target)).toBe(false);
  });

  it('one confirmed node deletion survives return navigation but never clears or reports to another visit', async () => {
    let shown = { ...state, activeTask: { id: 'task-1', createdAt: 4 } };
    const read = () => ({ route: task, state: shown });
    const hold = deferred<{ ok: boolean }>();
    const remove = vi.fn().mockReturnValueOnce(hold.promise);
    const clear = vi.fn(), report = vi.fn();
    const owner = createNodeDeleteActions(read, remove, clear);
    const target = resolveDeleteSelection(task, shown) as PendingNodeDelete;
    const pending = owner.confirm(target, report);
    expect(owner.isPending(target)).toBe(true);
    await owner.confirm(target, report); expect(remove).toHaveBeenCalledTimes(1);
    shown = { ...shown, getTaskVisit: () => 3, selectedNodeId: 'node-b' };
    const revisited = resolveDeleteSelection(task, { ...shown, selectedNodeId: 'node-a' }) as PendingNodeDelete;
    expect(owner.isPending(revisited)).toBe(true);
    await owner.confirm(revisited, report);expect(remove).toHaveBeenCalledTimes(1);
    hold.resolve({ ok: true });await pending;
    expect(clear).not.toHaveBeenCalled();expect(report).not.toHaveBeenCalled();
    expect(owner.isPending(revisited)).toBe(false);
  });

  it('weak receipt does not clear selection and exact retry can succeed', async () => {
    const read = () => ({ route: task, state });
    const remove = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
    const clear = vi.fn(), report = vi.fn();
    const owner = createNodeDeleteActions(read, remove, clear);
    const target = resolveDeleteSelection(task, state) as PendingNodeDelete;
    await owner.confirm(target, report);
    expect(clear).not.toHaveBeenCalled();expect(report).toHaveBeenCalledExactlyOnceWith(target, false);
    await owner.confirm(target, report);expect(clear).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenLastCalledWith(target, true);
  });
});
