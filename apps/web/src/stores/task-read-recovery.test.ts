import { TaskDetailResponseSchema, TaskSummarySchema, type TaskDetailResponse, type TaskSummary } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useTaskStore } from './taskStore';
import { useGraphStore } from './graphStore';
import { useLayoutStore } from './layoutStore';

const list = useTaskStore.getState;
const graph = useGraphStore.getState;
const task = (id: string, updatedAt = 1) => TaskSummarySchema.parse({
  id, title: id, projectId: null, status: 'idle', createdAt: 1, updatedAt,
});
const detail = (id: string, title = id) => TaskDetailResponseSchema.parse({
  task: {...task(id), title}, project: null, graph: null, runs: {}, messages: [], chatRevision: 0,
});
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const enter = (id: string) => useLayoutStore.getState().setRoute({ kind: 'task', taskId: id });
afterEach(() => {
  vi.restoreAllMocks();
  useTaskStore.setState({tasks: [], archivedTasks: [], loading: false, loadStatus:'idle', hasConfirmedList:false});
  graph().clearActiveTask();
  useLayoutStore.getState().setRoute({kind:'new_task',projectId:null});
});

describe('task collection read authority', () => {
  it('distinguishes unknown/error from a confirmed empty list, retry and background refresh', async () => {
    const pending = deferred<{ tasks: TaskSummary[] }>();
    const api = vi.spyOn(apiClient,'listTasks').mockRejectedValueOnce(new Error('503')).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ tasks: [task('a')] }).mockRejectedValueOnce(new Error('offline'));
    await list().loadTasks();
    expect(list()).toMatchObject({loadStatus:'error',hasConfirmedList:false,tasks:[]});
    const retry = list().loadTasks();
    expect(list()).toMatchObject({loadStatus:'retrying',hasConfirmedList:false,loading:true});
    pending.resolve({tasks:[]}); await retry;
    expect(list()).toMatchObject({loadStatus:'ready',hasConfirmedList:true,tasks:[]});
    const refresh = list().loadTasks();
    expect(list().loadStatus).toBe('refreshing'); await refresh;
    await list().loadTasks();
    expect(list()).toMatchObject({loadStatus:'error',hasConfirmedList:true,tasks:[task('a')]});
    expect(api).toHaveBeenCalledTimes(4);
  });

  it('rejects a late failure and keeps newer authoritative rows through a delayed retry', async () => {
    const old = deferred<{tasks:TaskSummary[]}>(), current = deferred<{tasks:TaskSummary[]}>();
    vi.spyOn(apiClient,'listTasks').mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const older = list().loadTasks(), newer = list().loadTasks();
    list().upsertTaskFromEvent(task('created',3));
    current.resolve({tasks:[task('a')]}); await newer;
    old.reject(new Error('old 503')); await older;
    expect(list()).toMatchObject({loadStatus:'ready',hasConfirmedList:true,tasks:[task('created',3),task('a')]});
  });
});

describe('task detail read recovery', () => {
  it('only retries the visible error visit once and never exposes a failed cold read as ready', async () => {
    enter('a');
    const pending=deferred<TaskDetailResponse>();
    const api=vi.spyOn(apiClient,'getTaskDetail').mockRejectedValueOnce(new Error('503')).mockReturnValueOnce(pending.promise);
    await graph().activateTask(task('a')); const visit=graph().getTaskVisit();
    expect(graph()).toMatchObject({taskReadStatus:'error',activeTask:null,loadingTask:false});
    graph().retryTaskRead('a',visit); graph().retryTaskRead('a',visit);
    expect(graph()).toMatchObject({taskReadStatus:'loading',loadingTask:true});
    expect(api).toHaveBeenCalledTimes(2);
    pending.resolve(detail('a')); await vi.waitFor(()=>expect(graph().taskReadStatus).toBe('ready'));
    expect(graph().activeTask).toEqual(detail('a').task);
  });

  it('preserves confirmed detail in a refresh error, retries the same visit, and ignores older errors after navigation', async () => {
    enter('a');
    const pending=deferred<TaskDetailResponse>(), stale=deferred<TaskDetailResponse>();
    const api=vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(detail('a'))
      .mockRejectedValueOnce(new Error('503')).mockReturnValueOnce(pending.promise).mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(detail('b'));
    await graph().activateTask(task('a')); const visit=graph().getTaskVisit();
    await graph().syncActiveTaskSilently();
    expect(graph()).toMatchObject({taskReadStatus:'ready',taskRefreshStatus:'error',activeTask:detail('a').task,loadingTask:false});
    graph().retryTaskRead('a',visit); graph().retryTaskRead('a',visit);
    expect(graph()).toMatchObject({taskReadStatus:'ready',taskRefreshStatus:'retrying',activeTask:detail('a').task});
    pending.resolve(detail('a','Updated')); await vi.waitFor(()=>expect(graph().taskRefreshStatus).toBe('idle'));
    expect(graph().getTaskVisit()).toBe(visit);
    const old=graph().syncActiveTaskSilently(); enter('b'); await graph().activateTask(task('b'));
    stale.reject(new Error('old 503')); await old;
    expect(graph()).toMatchObject({taskReadStatus:'ready',taskRefreshStatus:'idle',activeTask:detail('b').task});
    graph().retryTaskRead('a',visit); expect(api).toHaveBeenCalledTimes(5);
  });

  it('does not publish a stale background failure over a newer confirmed refresh', async () => {
    enter('a');
    const stale=deferred<TaskDetailResponse>();
    vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(detail('a')).mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(detail('a','New'));
    await graph().activateTask(task('a'));
    const old=graph().syncActiveTaskSilently(); await graph().syncActiveTaskSilently();
    stale.reject(new Error('old 503')); await old;
    expect(graph()).toMatchObject({taskReadStatus:'ready',taskRefreshStatus:'idle',activeTask:{title:'New'}});
  });

  it('clears loading and error on departure, and invalid detail identity settles as a local error', async () => {
    enter('a'); const api=vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(detail('a')).mockResolvedValueOnce(detail('other'));
    await graph().activateTask(task('a')); await graph().syncActiveTaskSilently();
    expect(graph()).toMatchObject({taskReadStatus:'ready',taskRefreshStatus:'error',activeTask:detail('a').task});
    graph().clearActiveTask(); expect(graph()).toMatchObject({taskReadStatus:'idle',taskRefreshStatus:'idle',loadingTask:false});
    expect(api).toHaveBeenCalledTimes(2);
  });
});
