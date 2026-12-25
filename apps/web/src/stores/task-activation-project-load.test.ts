import { TaskDetailResponseSchema, type Project } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useGraphStore } from './graphStore';
import { useProjectStore } from './projectStore';

const detail = (id: string, createdAt: number) => TaskDetailResponseSchema.parse({
  task: { id, projectId: null, title: id, status: 'idle', createdAt, updatedAt: createdAt },
  project: null, graph: null, runs: {}, messages: [], chatRevision: 0,
});
const state = useGraphStore.getState;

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
