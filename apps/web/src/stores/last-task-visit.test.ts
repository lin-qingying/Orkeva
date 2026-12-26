import { TaskDetailResponseSchema } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useGraphStore } from './graphStore';
import { useLayoutStore } from './layoutStore';
import { useTaskStore } from './taskStore';
import { lastVisitedTask, rememberTaskVisit } from './last-task-visit';

const detail = (id: string, createdAt: number) => TaskDetailResponseSchema.parse({
  task: { id, createdAt, updatedAt: createdAt, title: id, projectId: null, status: 'idle' },
  project: null, graph: null, messages: [], runs: {}, chatRevision: 0,
});
const graph = useGraphStore.getState, layout = useLayoutStore.getState;
const a = detail('a', 1), b = detail('b', 2), replacement = detail('b', 3);
const list = (...rows: typeof a.task[]) => useTaskStore.setState({ tasks: rows, loadStatus: 'ready', hasConfirmedList: true });
const storage = (initial: string | null = null) => {
  let saved = initial;
  vi.stubGlobal('localStorage', { getItem: () => saved, setItem: (_: string, v: string) => { saved = v; } });
  return () => saved;
};

afterEach(() => {
  graph().clearActiveTask(); layout().setRoute({ kind: 'new_task', projectId: null });
  list(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe('startup resumes a confirmed visit, never a list position', () => {
  it('preserves minimal identity across list sorting, project moves, title edits and ordinary reloads', () => {
    const saved = storage();
    expect(lastVisitedTask([a.task, b.task])).toBeUndefined();
    rememberTaskVisit(b.task);
    expect(JSON.parse(saved()!)).toEqual({ id: 'b', createdAt: 2 });
    const moved = { ...b.task, title: 'renamed', projectId: 'moved' };
    expect(lastVisitedTask([{ ...a.task, pinned: true }, moved])).toBe(moved);
    for (const rows of [[a.task], [replacement.task], [{ ...b.task, archived: true }]]) {
      expect(lastVisitedTask(rows)).toBeUndefined();
    }
  });

  it('does not guess a task when storage is malformed or blocked', () => {
    for (const raw of ['', 'null', '1', '[]', '{}', '{"id":"a"}', '{"id":"a","createdAt":"1"}']) {
      storage(raw); expect(lastVisitedTask([a.task])).toBeUndefined();
    }
    vi.stubGlobal('localStorage', { getItem() { throw Error(); }, setItem() { throw Error(); } });
    expect(() => rememberTaskVisit(a.task)).not.toThrow();
    expect(lastVisitedTask([a.task])).toBeUndefined();
  });

  it.each(['replaced', 'removed', 'archived'] as const)('rejects a %s candidate between list and detail', async mode => {
    list(a.task, b.task);
    let release!: (data: typeof a) => void;
    vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(new Promise(done => { release = done; }));
    const opening = graph().resumeTask(b.task);
    if (mode === 'removed') list(a.task);
    release(mode === 'replaced' ? replacement : mode === 'archived' ? { ...b, task: { ...b.task, archived: true } } : b);
    await opening;
    expect(layout().route.kind).toBe('new_task');
    expect(graph().activeTask).toBeNull();
  });

  it('allows retry after a transient GET failure but never changes the saved target on retry', async () => {
    list(b.task);
    const api = vi.spyOn(apiClient, 'getTaskDetail').mockRejectedValueOnce(Error('503')).mockResolvedValueOnce(replacement);
    await graph().resumeTask(b.task);
    expect(graph().taskReadStatus).toBe('error');
    graph().retryTaskRead(b.task.id, graph().getTaskVisit());
    await vi.waitFor(() => expect(layout().route.kind).toBe('new_task'));
    expect(graph().activeTask).toBeNull();
    expect(api.mock.calls).toEqual([['b'], ['b']]);
  });

  it.each(['event', 'reconnect'] as const)('also checks %s receipts while the startup detail is pending', async mode => {
    list(b.task);
    let release!: (value: typeof b) => void;
    const api = vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(new Promise(done => { release = done; }))
      .mockResolvedValueOnce(replacement);
    const opening = graph().resumeTask(b.task);
    if (mode === 'event') graph().applyEvent({ type: 'task.updated', timestamp: 3, task: replacement.task });
    else await graph().syncActiveTaskSilently();
    release(b); await opening;
    expect(layout().route.kind).toBe('new_task'); expect(graph().activeTask).toBeNull();
    expect(api).toHaveBeenCalledTimes(mode === 'event' ? 1 : 2);
  });

  it('does not rewind deliberate navigation on a stale resume receipt; explicit opens still adopt replacements', async () => {
    list(a.task, b.task);
    let release!: (value: typeof b) => void;
    vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(new Promise(done => { release = done; }))
      .mockResolvedValueOnce(a).mockResolvedValueOnce(replacement);
    const opening = graph().resumeTask(b.task);
    layout().setRoute({ kind: 'task', taskId: 'a' }); await graph().activateTask(a.task);
    release(replacement); await opening;
    expect(graph().activeTask).toEqual(a.task);
    layout().setRoute({ kind: 'task', taskId: 'b' }); await graph().activateTask(b.task);
    expect(graph().activeTask).toEqual(replacement.task);
  });
});
