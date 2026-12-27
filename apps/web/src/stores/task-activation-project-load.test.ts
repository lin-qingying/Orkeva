import { ChatMessageSchema, TaskDetailResponseSchema, type Project } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useGraphStore } from './graphStore';
import { useProjectStore } from './projectStore';

const detail = (id: string, createdAt: number) => TaskDetailResponseSchema.parse({
  task: { id, projectId: null, title: id, status: 'idle', createdAt, updatedAt: createdAt },
  project: null, graph: null, runs: {}, messages: [], chatRevision: 0,
});
const state = useGraphStore.getState;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('selecting tasks and retrying the project list', () => {
  afterEach(() => {
    state().clearActiveTask();
    useProjectStore.setState({ projects: [], loading: false, loadStatus: 'idle' });
    vi.restoreAllMocks();
  });

  it('coalesces selection during the opening visit and preserves an already loaded workspace', async () => {
    const a = detail('a', 1);
    let finish!: (value: typeof a) => void;
    const request = new Promise<typeof a>(resolve => { finish = resolve; });
    const get = vi.spyOn(apiClient, 'getTaskDetail').mockReturnValueOnce(request);
    const first = state().activateTask(a.task);
    const visit = state().getTaskVisit();
    await state().activateTask(a.task);
    finish(a); await first;
    const moved = { ...a.task, projectId: 'other-project', title: 'renamed' };
    await state().activateTask(moved);
    expect(get).toHaveBeenCalledTimes(1);
    expect(state().getTaskVisit()).toBe(visit);

    const b = detail('a', 2);
    get.mockResolvedValue(b);
    await state().activateTask(b.task);
    await state().openTask('a'); // deliberate reload
    expect(get).toHaveBeenCalledTimes(3);
    expect(state().activeTask?.createdAt).toBe(2);
  });

  it('retires a replaced active incarnation before detail hydration and rejects late reads/events', async () => {
    const old = detail('incarnation-retired', 10);
    const next = detail('incarnation-retired', 20);
    const stale = { ...old, chatRevision: 999 };
    const pending = deferred<typeof next>();
    const oldHistory = deferred<{ messages: ReturnType<typeof ChatMessageSchema.parse>[]; revision: number }>();
    const get = vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValueOnce(old).mockReturnValueOnce(pending.promise);
    vi.spyOn(apiClient, 'getChatHistory').mockReturnValueOnce(oldHistory.promise);
    await state().activateTask(old.task);
    state().setForceCanvasTask(old.task.id);
    state().setPlanningPending(old.task.id);
    const priorVisit = state().getTaskVisit();
    const read = state().syncChatHistory();
    state().applyEvent({ type: 'task.updated', timestamp: 20, task: next.task });
    expect(get).toHaveBeenCalledTimes(2);
    expect(state().getTaskVisit()).not.toBe(priorVisit);
    expect(state().activeTask).toBeNull();
    expect(state().loadingTask).toBe(true);
    expect(state().forceCanvasTaskId).toBeNull();
    expect(state().planningPendingTaskId).toBeNull();
    state().applyEvent({ type: 'task.updated', timestamp: 99, task: old.task });
    state().applyEvent({ type: 'chat.delta', taskId: old.task.id, messageId: 'old-socket', delta: 'old', timestamp: 10 });
    expect(state().activeTask).toBeNull();
    expect(state().streamingMessages).toEqual({});
    pending.resolve(next);
    await vi.waitFor(() => expect(state().activeTask?.createdAt).toBe(20));
    oldHistory.resolve({ messages: [ChatMessageSchema.parse({ id: 'old', taskId: old.task.id, role: 'assistant', content: 'old', createdAt: 10 })], revision: 999 });
    await read;
    expect(state().messages).toEqual([]);
    expect(state().chatRevision).toBe(0);
    state().applyEvent({ type: 'task.updated', timestamp: 100, task: old.task });
    get.mockResolvedValueOnce(stale);
    await state().syncActiveTaskSilently();
    expect(state().activeTask?.createdAt).toBe(20);
    expect(state().chatRevision).toBe(0);
  });

  it('keeps the replacement non-actionable when detail acknowledges the retired record and retries the exact new identity', async () => {
    const old = detail('incarnation-mismatch', 30);
    const next = detail('incarnation-mismatch', 40);
    const get = vi.spyOn(apiClient, 'getTaskDetail').mockResolvedValueOnce(old).mockResolvedValueOnce(old).mockResolvedValueOnce(next);
    await state().activateTask(old.task);
    state().applyEvent({ type: 'task.updated', timestamp: 40, task: next.task });
    await vi.waitFor(() => expect(state().loadingTask).toBe(false));
    expect(state().activeTask).toBeNull();
    expect(state().graph).toBeNull();
    state().applyEvent({ type: 'task.updated', timestamp: 100, task: old.task });
    expect(state().activeTask).toBeNull();
    await state().activateTask(next.task);
    expect(get).toHaveBeenCalledTimes(3);
    expect(state().activeTask?.createdAt).toBe(40);
  });

  it('retries a failed task read even when the route did not change', async () => {
    const a = detail('a', 1);
    const get = vi.spyOn(apiClient, 'getTaskDetail').mockRejectedValueOnce(new Error()).mockResolvedValueOnce(a);
    await state().activateTask(a.task); await state().activateTask(a.task);
    expect(get).toHaveBeenCalledTimes(2);
    expect(state().activeTask).toEqual(a.task);
  });

  it('keeps failed reads distinct from successful empty reads and shares one retry', async () => {
    const store = useProjectStore.getState;
    const get = vi.spyOn(apiClient, 'listProjects').mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({ projects: [] });
    await store().loadProjects();
    expect(store().loadStatus).toBe('error');
    const retry = store().loadProjects();
    expect(store().loadProjects()).toBe(retry);
    await retry;
    expect(store().loadStatus).toBe('ready');
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('keeps the last confirmed project list available through a read failure and retry', async () => {
    const last = { id: 'confirmed', name: 'Confirmed project' } as Project;
    const store = useProjectStore.getState;
    const pending = deferred<{ projects: Project[] }>();
    const get = vi.spyOn(apiClient, 'listProjects').mockResolvedValueOnce({ projects: [last] })
      .mockRejectedValueOnce(new Error('503')).mockReturnValueOnce(pending.promise);
    await store().loadProjects();
    expect(store().projects).toEqual([last]);
    await store().loadProjects();
    expect(store().loadStatus).toBe('error');
    expect(store().projects).toEqual([last]);
    const retry = store().loadProjects();
    expect(store().loadStatus).toBe('loading');
    expect(store().projects).toEqual([last]);
    pending.resolve({ projects: [last] }); await retry;
    expect(store().loadStatus).toBe('ready');
    expect(store().projects).toEqual([last]);
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('keeps confirmed local changes when a slower list returns', async () => {
    const old = { id: 'edited', name: 'Old' } as Project;
    const removed = { id: 'removed' } as Project;
    const edited = { ...old, name: 'New' };
    const added = { id: 'new' } as Project;
    const remote = { id: 'remote' } as Project;
    useProjectStore.setState({ projects: [old, removed] });
    vi.spyOn(apiClient, 'listProjects').mockResolvedValue({ projects: [old, removed, remote] });
    const read = useProjectStore.getState().loadProjects();
    useProjectStore.setState({ projects: [added, edited] });
    await read;
    expect(useProjectStore.getState().projects).toEqual([added, edited, remote]);
  });
});
