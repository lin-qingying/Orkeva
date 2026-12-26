import { ProjectSchema, TaskSummarySchema, type TaskSummary } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useProjectStore } from './projectStore';
import { confirmTaskMove, useTaskStore } from './taskStore';

const a = ProjectSchema.parse({ id: 'move-a', name: 'A', repoPath: '/synthetic/a', createdAt: 1, updatedAt: 1 });
const b = ProjectSchema.parse({ id: 'move-b', name: 'B', repoPath: '/synthetic/b', createdAt: 1, updatedAt: 1 });
const task = TaskSummarySchema.parse({ id: 'move-task', title: 'Original', projectId: a.id, status: 'idle', createdAt: 100, updatedAt: 200 });
const tasks = () => useTaskStore.getState();
const project = (value: { projects: typeof a[] }) => useProjectStore.setState(value);
const hold = () => {
  let resolve!: (value: { task: TaskSummary }) => void;
  const promise = new Promise<{ task: TaskSummary }>(done => { resolve = done; });
  return { promise, resolve };
};
const moved = { ...task, projectId: b.id, updatedAt: 400 };
beforeEach(() => { useTaskStore.setState({ tasks: [task], archivedTasks: [] }); project({ projects: [a,b] }); });
afterEach(() => { vi.restoreAllMocks(); useTaskStore.setState({ tasks: [], archivedTasks: [] }); project({ projects: [] }); });

describe('authoritative task moves', () => {
  it('distinguishes an acknowledged movement, an already-held destination and the latest project name', async () => {
    const spy=vi.spyOn(apiClient,'updateTask').mockResolvedValueOnce({task:moved});
    const unchanged=await tasks().moveTask(task,a);
    expect(unchanged).toMatchObject({kind:'unchanged',destination:a});
    expect(spy).not.toHaveBeenCalled();
    const result=await tasks().moveTask(task,b);
    expect(result).toMatchObject({kind:'accepted',task:moved,destination:b});
    const renamed={...b,name:'Renamed B',updatedAt:501};
    project({projects:[a,renamed]});
    expect(confirmTaskMove(result,task,b)).toMatchObject({kind:'accepted',destination:renamed});
    expect(await tasks().moveTask(task,b)).toMatchObject({kind:'unchanged',destination:renamed});
    expect(spy).toHaveBeenCalledExactlyOnceWith(task.id,{projectId:b.id});
  });
  it('does not overwrite a newer task update with an older successful HTTP receipt', async () => {
    const pending=hold(),spy=vi.spyOn(apiClient,'updateTask').mockReturnValueOnce(pending.promise);
    const request=tasks().moveTask(task,b);await Promise.resolve();
    const newer={...task,title:'Newer server title',pinned:true,updatedAt:500};
    tasks().upsertTaskFromEvent(newer);pending.resolve({task:moved});
    expect(await request).toEqual({kind:'superseded',reason:'different-project'});
    expect(tasks().tasks).toEqual([newer]);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it('reports the already-authoritative destination when a later task event agrees with our receipt',async()=>{
    const pending=hold();vi.spyOn(apiClient,'updateTask').mockReturnValueOnce(pending.promise);
    const request=tasks().moveTask(task,b);await Promise.resolve();
    const newer={...moved,title:'Newer B title',updatedAt:500};
    tasks().upsertTaskFromEvent(newer);pending.resolve({task:moved});
    expect(await request).toMatchObject({kind:'unchanged',task:newer,destination:b});
    expect(tasks().tasks).toEqual([newer]);
  });
  it.each(['removed','archived','replaced'])('does not confirm a move for a %s task',async mode=>{
    const pending=hold(),spy=vi.spyOn(apiClient,'updateTask').mockReturnValueOnce(pending.promise);
    const request=tasks().moveTask(task,b);await Promise.resolve();
    if(mode==='removed')useTaskStore.setState({tasks:[]});
    else tasks().upsertTaskFromEvent({...task,updatedAt:500,
      ...(mode==='archived'?{archived:true}:{createdAt:101,title:'Replacement'})});
    pending.resolve({task:moved});
    expect(await request).toEqual({kind:'superseded',reason:'task-unavailable'});
    expect(tasks().tasks.some(t=>t.projectId===b.id)).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);
  });
  it.each(['removed','replaced'])('blocks a queued intent when its destination is %s before dispatch',async mode=>{
    const pending=hold(),spy=vi.spyOn(apiClient,'updateTask').mockReturnValueOnce(pending.promise);
    const rename=tasks().updateTask(task.id,{title:'First'},task);
    const request=tasks().moveTask(task,b);await Promise.resolve();
    project({projects:mode==='removed'?[a]:[a,{...b,createdAt:2}]});
    pending.resolve({task:{...task,title:'First',updatedAt:300}});await rename;
    expect(await request).toEqual({kind:'superseded',reason:'destination-unavailable'});
    expect(spy).toHaveBeenCalledExactlyOnceWith(task.id,{title:'First'});
    expect(tasks().tasks[0]).toMatchObject({title:'First',projectId:a.id});
  });
  it('rejects an old destination at the reporting boundary after initial receipt', async()=>{
    vi.spyOn(apiClient,'updateTask').mockResolvedValueOnce({task:moved});
    const result=await tasks().moveTask(task,b);
    project({projects:[a]});
    expect(confirmTaskMove(result,task,b)).toEqual({kind:'superseded',reason:'destination-unavailable'});
  });
  it('does not report success for failed/wrong-project receipts or retry automatically',async()=>{
    const spy=vi.spyOn(apiClient,'updateTask').mockRejectedValueOnce(new Error('Synthetic 503')).mockResolvedValueOnce({task});
    expect(await tasks().moveTask(task,b)).toEqual({kind:'failed'});
    expect(await tasks().moveTask(task,b)).toEqual({kind:'failed'});
    expect(tasks().tasks).toEqual([task]);expect(spy).toHaveBeenCalledTimes(2);
  });
});
