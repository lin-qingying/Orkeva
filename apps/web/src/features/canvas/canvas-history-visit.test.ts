import { GraphSchema } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useGraphStore, type CanvasUndoEntry } from '../../stores/graphStore';
import {
  captureCanvasTaskSession, captureCanvasTaskVisit, isCurrentCanvasTaskVisit,
} from './canvas-task-visit';

const state = useGraphStore.getState;
const graphFor = (taskId: string, createdAt = 10) => GraphSchema.parse({
  id: 'graph-' + taskId, taskId, title: 'Fixture', repoPath: '', rootGoal: '', createdAt, updatedAt: 11,
  nodes: [], edges: [],
});
function show(taskId: string, createdAt?: number) {
  const graph = graphFor(taskId, createdAt);
  useGraphStore.setState({ activeTaskId: taskId, graph, loadingTask: false });
  return graph;
}
function leaveFor(taskId: string) {
  state().clearActiveTask();
  show(taskId);
}
function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((ok, bad) => { resolve = ok; reject = bad; });
  return { promise, resolve, reject };
}
function entry(label: string, undo = vi.fn(async (): Promise<void> => {}), redo = vi.fn(async (): Promise<void> => {})): CanvasUndoEntry {
  return { label, undo, redo };
}

afterEach(() => state().clearActiveTask());

describe('canvas history is scoped to its original task, graph and visit', () => {
  it('rejects late registrations in B and a reopened identical A', () => {
    show('a');
    const origin = captureCanvasTaskVisit(state())!;
    leaveFor('b');
    state().pushUndoEntry(entry('B action'));
    state().pushUndoEntry(entry('late A action'), origin);
    expect(state().undoStack.map(item => item.label)).toEqual(['B action']);
    leaveFor('a');
    expect(isCurrentCanvasTaskVisit(origin, state())).toBe(false);
    state().pushUndoEntry(entry('late A action'), origin);
    expect(state().undoStack).toEqual([]);
  });

  it('keeps Undo/Redo exactly once on an intact visit, blocking duplicates and opposite-direction interleaving', async () => {
    const graph = show('a');
    const wait = deferred();
    const undoA = vi.fn(() => wait.promise);
    const redoA = vi.fn(async () => {});
    const undoB = vi.fn(async () => {});
    const redoB = vi.fn(async () => {});
    state().pushUndoEntry(entry('A', undoA, redoA));
    state().pushUndoEntry(entry('B', undoB, redoB));
    expect(await state().undoCanvas()).toBe('B');
    expect(state().canMoveCanvasHistory('undo')).toBe(true);
    expect(state().canMoveCanvasHistory('redo')).toBe(true);
    const pending = state().undoCanvas();
    expect(state().canMoveCanvasHistory('undo')).toBe(false);
    expect(state().canMoveCanvasHistory('redo')).toBe(false);
    expect(await state().undoCanvas()).toBeNull();
    expect(await state().redoCanvas()).toBeNull();
    expect(undoA).toHaveBeenCalledOnce();
    expect(redoB).not.toHaveBeenCalled();
    // Ordinary data changes do not turn the same durable graph into a new visit.
    useGraphStore.setState({ graph: { ...graph, updatedAt: 120 } });
    wait.resolve();
    expect(await pending).toBe('A');
    expect(await state().redoCanvas()).toBe('A');
    expect(await state().redoCanvas()).toBe('B');
    expect(redoA).toHaveBeenCalledOnce();
    expect(redoB).toHaveBeenCalledOnce();
    expect(undoB).toHaveBeenCalledOnce();
    expect(state().undoStack.map(item => item.label)).toEqual(['A', 'B']);
    expect(state().redoStack).toEqual([]);
  });

  it('does not replace, import or reorder a newer branch recorded during Undo or Redo', async () => {
    show('a');
    const undoWait = deferred();
    const redoWait = deferred();
    state().pushUndoEntry(entry('older'));
    state().pushUndoEntry(entry('old Undo', vi.fn(() => undoWait.promise)));
    const undo = state().undoCanvas();
    state().pushUndoEntry(entry('newer Undo branch'));
    undoWait.resolve();
    expect(await undo).toBeNull();
    expect(state().undoStack.map(item => item.label)).toEqual(['older', 'newer Undo branch']);
    expect(state().redoStack).toEqual([]);

    state().pushUndoEntry(entry('old Redo', vi.fn(async () => {}), vi.fn(() => redoWait.promise)));
    expect(await state().undoCanvas()).toBe('old Redo');
    const redo = state().redoCanvas();
    state().pushUndoEntry(entry('newer Redo branch'));
    redoWait.resolve();
    expect(await redo).toBeNull();
    expect(state().undoStack.map(item => item.label)).toEqual(['older', 'newer Undo branch', 'newer Redo branch']);
    expect(state().redoStack).toEqual([]);
  });

  it('allows a new visit to run history while A is pending, then discards A without unlocking B', async () => {
    show('a');
    const waitA = deferred();
    const waitB = deferred();
    state().pushUndoEntry(entry('A only', vi.fn(() => waitA.promise)));
    const undoA = state().undoCanvas();
    leaveFor('b');
    const undo = vi.fn(() => waitB.promise);
    state().pushUndoEntry(entry('B only', undo));
    const undoB = state().undoCanvas();
    waitA.resolve();
    expect(await undoA).toBeNull();
    expect(await state().undoCanvas()).toBeNull();
    expect(undo).toHaveBeenCalledOnce();
    expect(state().undoStack.map(item => item.label)).toEqual(['B only']);
    expect(state().redoStack).toEqual([]);
    waitB.resolve();
    expect(await undoB).toBe('B only');
    expect(state().redoStack.map(item => item.label)).toEqual(['B only']);
  });

  it('never runs a retained entry against a replaced graph within the same task visit', async () => {
    show('a');
    const undo = vi.fn(async () => {});
    const origin = captureCanvasTaskVisit(state())!;
    state().pushUndoEntry(entry('old graph', undo));
    const graph = show('a', origin.graphCreatedAt + 1);
    expect(captureCanvasTaskSession(state())?.visit).toBe(origin.visit);
    expect(graph.id).toBe(origin.graphId);
    expect(state().canMoveCanvasHistory('undo')).toBe(false);
    expect(await state().undoCanvas()).toBeNull();
    expect(undo).not.toHaveBeenCalled();
    expect(state().undoStack).toEqual([]);
    state().pushUndoEntry(entry('new graph'));
    expect(await state().undoCanvas()).toBe('new graph');
  });

  it('suppresses a rejection in an old visit without hiding eligible current-visit failures or retries', async () => {
    show('a');
    const old = deferred();
    state().pushUndoEntry(entry('old', vi.fn(() => old.promise)));
    const pending = state().undoCanvas();
    leaveFor('a');
    const retry = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('Retryable')).mockResolvedValueOnce();
    state().pushUndoEntry(entry('current', retry));
    old.reject(new Error('Previous visit failed'));
    expect(await pending).toBeNull();
    await expect(state().undoCanvas()).rejects.toThrow('Retryable');
    expect(state().undoStack.map(item => item.label)).toEqual(['current']);
    expect(await state().undoCanvas()).toBe('current');
    expect(retry).toHaveBeenCalledTimes(2);
  });
});
