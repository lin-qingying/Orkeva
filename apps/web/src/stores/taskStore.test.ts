import { TaskSummarySchema, type TaskSummary } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useTaskStore } from './taskStore';

const task = (id: string, updatedAt: number) => TaskSummarySchema.parse({
  id, title: id, projectId: null, status: 'idle', createdAt: 0, updatedAt,
});

describe('authenticated task list refresh', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useTaskStore.setState({ tasks: [], archivedTasks: [], loading: false });
  });

  it('updates the background summary while preserving a newer active task event', async () => {
    const { upsertTaskFromEvent, loadTasks } = useTaskStore.getState();
    upsertTaskFromEvent(task('a', 1));
    upsertTaskFromEvent(task('b', 1));
    vi.spyOn(apiClient, 'listTasks').mockResolvedValue({ tasks: [task('a', 2), task('b', 1)] });
    const pending = loadTasks();
    upsertTaskFromEvent(task('b', 3));
    await pending;
    expect(useTaskStore.getState().tasks).toEqual([task('b', 3), task('a', 2)]);
  });

  it('keeps the latest refresh when two reads finish in reverse order', async () => {
    const { loadTasks } = useTaskStore.getState();
    let complete!: (result: { tasks: TaskSummary[] }) => void;
    vi.spyOn(apiClient, 'listTasks')
      .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
      .mockResolvedValueOnce({ tasks: [task('a', 4)] });
    const older = loadTasks();
    await loadTasks();
    complete({ tasks: [task('a', 1)] });
    await older;
    expect(useTaskStore.getState().tasks).toEqual([task('a', 4)]);
  });
});

describe('task archiving', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useTaskStore.setState({ tasks: [], archivedTasks: [], loading: false });
  });

  it('moves an archived task out of the active list and back on restore', async () => {
    const active = task('a', 5);
    useTaskStore.setState({ tasks: [active], archivedTasks: [] });
    vi.spyOn(apiClient, 'updateTask').mockResolvedValueOnce({
      task: TaskSummarySchema.parse({ ...active, archived: true }),
    });

    await useTaskStore.getState().updateTask('a', { archived: true });
    expect(useTaskStore.getState().tasks).toEqual([]);
    expect(useTaskStore.getState().archivedTasks.map((t) => t.id)).toEqual(['a']);

    vi.spyOn(apiClient, 'updateTask').mockResolvedValueOnce({ task: active });
    await useTaskStore.getState().updateTask('a', { archived: false });
    expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['a']);
    expect(useTaskStore.getState().archivedTasks).toEqual([]);
  });

  it('loads archived tasks through the archived query', async () => {
    const archived = TaskSummarySchema.parse({
      ...task('b', 3),
      archived: true,
    });
    const spy = vi.spyOn(apiClient, 'listTasks').mockResolvedValue({ tasks: [archived] });

    await useTaskStore.getState().loadArchivedTasks();

    expect(spy).toHaveBeenCalledWith(undefined, { archived: true });
    expect(useTaskStore.getState().archivedTasks).toEqual([archived]);
    expect(useTaskStore.getState().tasks).toEqual([]);
  });
});


describe('ordered task mutations', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useTaskStore.setState({ tasks: [], archivedTasks: [], loading: false });
  });

  it('serializes multiple entry-point renames without blocking another task', async () => {
    const a = task('queue-a', 10), b = task('queue-b', 10);
    useTaskStore.setState({ tasks: [a, b] });
    let release!: (value: { task: TaskSummary }) => void;
    const calls: string[] = [];
    const ack = { ...a, title: 'First', updatedAt: 11 };
    const spy = vi.spyOn(apiClient, 'updateTask').mockImplementation((id, patch) => {
      calls.push(id + ':' + patch.title);
      if (id === a.id && patch.title === 'First') return new Promise(resolve => { release = resolve; });
      return Promise.resolve({ task: { ...(id === a.id ? a : b), ...patch, updatedAt: 12 } });
    });
    const first = useTaskStore.getState().updateTask(a.id, { title: 'First' });
    const second = useTaskStore.getState().updateTask(a.id, { title: 'Second' });
    const other = useTaskStore.getState().updateTask(b.id, { title: 'Other' });
    await other;
    expect(calls).toEqual([a.id + ':First', b.id + ':Other']);
    release({ task: ack });
    await Promise.all([first, second]);
    expect(spy).toHaveBeenCalledTimes(3);
    expect(useTaskStore.getState().tasks.find(t => t.id === a.id)?.title).toBe('Second');
    // Delayed socket and same-timestamp older receipt cannot undo confirmed metadata.
    useTaskStore.getState().upsertTaskFromEvent({ ...ack, updatedAt: 12 });
    expect(useTaskStore.getState().tasks.find(t => t.id === a.id)?.title).toBe('Second');
  });

  it('rejects a weak or wrong-identity receipt and allows the queued retry', async () => {
    const entry = task('queue-retry', 10);
    useTaskStore.setState({ tasks: [entry] });
    const mock = vi.spyOn(apiClient, 'updateTask')
      .mockResolvedValueOnce({ task: { ...entry, title: 'First', createdAt: 999 } })
      .mockResolvedValueOnce({ task: { ...entry, title: 'Retry', updatedAt: 11 } });
    const first = useTaskStore.getState().updateTask(entry.id, { title: 'First' });
    const retry = useTaskStore.getState().updateTask(entry.id, { title: 'Retry' });
    await expect(first).rejects.toThrow('not confirmed');
    await expect(retry).resolves.toMatchObject({ title: 'Retry' });
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('rejects commands captured for an older occurrence before issuing any request', async () => {
    const old = task('queue-replaced', 10), replacement = { ...old, createdAt: 11, updatedAt: 12 };
    useTaskStore.setState({ tasks: [replacement] });
    const update = vi.spyOn(apiClient, 'updateTask');
    const remove = vi.spyOn(apiClient, 'deleteTask');
    await expect(useTaskStore.getState().updateTask(old.id, { title: 'Old draft' }, old)).rejects.toThrow('no longer available');
    await expect(useTaskStore.getState().deleteTask(old.id, old)).rejects.toThrow('no longer available');
    expect(update).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(useTaskStore.getState().tasks).toEqual([replacement]);
  });

  it('does not accept an acknowledgement once its record was replaced while the request was pending', async () => {
    const old = task('queue-late-replacement', 10), replacement = { ...old, createdAt: 12, updatedAt: 13 };
    useTaskStore.setState({ tasks: [old] });
    let release!: (value: { task: TaskSummary }) => void;
    vi.spyOn(apiClient, 'updateTask').mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const pending = useTaskStore.getState().updateTask(old.id, { archived: true }, old);
    await Promise.resolve();
    useTaskStore.setState({ tasks: [replacement] });
    release({ task: { ...old, archived: true, updatedAt: 11 } });
    await expect(pending).rejects.toThrow('no longer available');
    expect(useTaskStore.getState().tasks).toEqual([replacement]);
    expect(useTaskStore.getState().archivedTasks).toEqual([]);
  });

  it('does not repeat an already confirmed archive or resurrect a deleted record', async () => {
    const entry = task('queue-archive-delete', 20);
    useTaskStore.setState({ tasks: [entry] });
    const archived = { ...entry, archived: true, updatedAt: 21 };
    const update = vi.spyOn(apiClient, 'updateTask').mockResolvedValue({ task: archived });
    await Promise.all([
      useTaskStore.getState().updateTask(entry.id, { archived: true }),
      useTaskStore.getState().updateTask(entry.id, { archived: true }),
    ]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(useTaskStore.getState().archivedTasks).toEqual([archived]);
    vi.spyOn(apiClient, 'deleteTask').mockResolvedValue({ ok: true });
    await useTaskStore.getState().deleteTask(entry.id);
    expect(useTaskStore.getState().upsertTaskFromEvent(archived)).toBeNull();
    expect(useTaskStore.getState().tasks).toEqual([]);
    expect(useTaskStore.getState().archivedTasks).toEqual([]);
    vi.spyOn(apiClient, 'listTasks').mockResolvedValue({ tasks: [archived] });
    await useTaskStore.getState().loadArchivedTasks();
    expect(useTaskStore.getState().archivedTasks).toEqual([]);
  });
});
