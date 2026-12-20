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
