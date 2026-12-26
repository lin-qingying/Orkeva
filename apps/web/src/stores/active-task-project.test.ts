import { ProjectSchema, TaskDetailResponseSchema, TaskSummarySchema, type Project, type TaskSummary, type TaskDetailResponse } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient, ApiRequestError } from '../services/api-client';
import { useGraphStore } from './graphStore';
import { useTaskStore } from './taskStore';
import { useProjectStore } from './projectStore';
import { useLayoutStore } from './layoutStore';
import { captureActiveProjectScope, ownsActiveProjectScope } from './active-task-project';

let sequence = 100;
function deferred<T>() { let resolve!: (value: T) => void, reject!: (reason: Error) => void; const promise = new Promise<T>((done,fail) => { resolve = done; reject = fail; }); return {promise,resolve,reject}; }
const graph = useGraphStore.getState;
function fixture() {
  const n = sequence++;
  const A = ProjectSchema.parse({ id:'alpha-'+n,name:'Alpha',repoPath:'/synthetic/alpha',createdAt:n,updatedAt:n });
  const B = ProjectSchema.parse({ id:'beta-'+n,name:'Beta',repoPath:'/synthetic/beta',createdAt:n,updatedAt:n });
  const task = TaskSummarySchema.parse({id:'task-'+n,title:'Task',status:'idle',projectId:A.id,createdAt:n,updatedAt:n});
  const moved = {...task,projectId:B.id,updatedAt:n+1};
  const detail=(value=task,project:Project|null=A)=>TaskDetailResponseSchema.parse({task:value,project,graph:null,runs:{},messages:[],chatRevision:0});
  const enter=()=>useLayoutStore.getState().setRoute({kind:'task',taskId:task.id});
  const list=(projects:Project[])=>useProjectStore.setState({projects,loading:false,loadStatus:'ready'});
  const publish=(record:TaskSummary=moved)=>graph().applyEvent({type:'task.updated',timestamp:record.updatedAt,task:record});
  return {A,B,task,moved,detail,enter,list,publish};
}
afterEach(()=>{
  graph().clearActiveTask();
  useLayoutStore.getState().setRoute({kind:'new_task',projectId:null});
  useProjectStore.setState({projects:[],loading:false,loadStatus:'idle'});
  useTaskStore.setState({tasks:[],archivedTasks:[]});
  vi.restoreAllMocks();
});
describe('the active task has one project authority',()=>{
  it('uses the registered destination immediately without changing the visit, and follows authoritative renames',async()=>{
    const f=fixture();f.list([f.A,f.B]);f.enter();
    vi.spyOn(apiClient,'getTaskDetail').mockResolvedValue(f.detail());
    const get=vi.spyOn(apiClient,'getProject');
    await graph().activateTask(f.task);
    const visit=graph().getTaskVisit(), old=captureActiveProjectScope(graph())!;
    f.publish();
    expect(graph().activeTask).toEqual(f.moved);expect(graph().activeProject).toBe(f.B);
    expect(graph().getTaskVisit()).toBe(visit);expect(get).not.toHaveBeenCalled();
    expect(ownsActiveProjectScope(old,graph(),f.task.id)).toBe(false);
    const renamed={...f.B,name:'Renamed Beta',updatedAt:f.B.updatedAt+2};
    f.list([f.A,renamed]);
    expect(graph().activeProject).toBe(renamed);
  });
  it('a stale task detail or WS record cannot rewind the same task project transition',async()=>{
    const f=fixture();f.list([f.A,f.B]);f.enter();
    const pending=deferred<TaskDetailResponse>();
    vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail()).mockReturnValueOnce(pending.promise);
    await graph().activateTask(f.task);const refresh=graph().syncActiveTaskSilently();
    f.publish();pending.resolve(f.detail());await refresh;
    expect(graph().activeTask).toEqual(f.moved);expect(graph().activeProject).toBe(f.B);
    f.publish(f.task);expect(graph().activeProject).toBe(f.B);
  });
  it('uses the newest project metadata observed while initial task detail was still loading',async()=>{
    const f=fixture();f.list([f.A,f.B]);f.enter();
    const pending=deferred<TaskDetailResponse>();vi.spyOn(apiClient,'getTaskDetail').mockReturnValue(pending.promise);
    const opened=graph().activateTask(f.task);f.publish();
    pending.resolve(f.detail());await opened;
    expect(graph().activeTask).toEqual(f.moved);expect(graph().activeProject).toBe(f.B);
    expect(graph().taskReadStatus).toBe('ready');
  });
  it('separates unknown, failed, absent and confirmed project reads with explicit retry',async()=>{
    const f=fixture();f.list([f.A]);f.enter();vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail());
    const final=deferred<{project:Project}>();
    const get=vi.spyOn(apiClient,'getProject').mockRejectedValueOnce(new ApiRequestError('offline',503))
      .mockRejectedValueOnce(new ApiRequestError('absent',404)).mockReturnValueOnce(final.promise);
    await graph().activateTask(f.task);f.publish();
    expect(graph()).toMatchObject({activeProject:null,activeProjectReadStatus:'loading'});
    await vi.waitFor(()=>expect(graph().activeProjectReadStatus).toBe('error'));
    expect(graph().activeProject).toBeNull();graph().retryActiveProject();
    await vi.waitFor(()=>expect(graph().activeProjectReadStatus).toBe('missing'));
    expect(graph().activeProject).toBeNull();graph().retryActiveProject();graph().retryActiveProject();
    expect(get.mock.calls).toEqual([[f.B.id],[f.B.id],[f.B.id]]);
    final.resolve({project:f.B});await vi.waitFor(()=>expect(graph().activeProjectReadStatus).toBe('ready'));
    expect(graph().activeProject?.id).toBe(f.B.id);expect(useProjectStore.getState().projects.some(p=>p.id===f.B.id)).toBe(true);
  });
  it('ignores an old project GET after A→B→A→B even though IDs and task incarnation match again',async()=>{
    const f=fixture();f.list([f.A]);f.enter();vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail());
    const old=deferred<{project:Project}>(), current=deferred<{project:Project}>();
    const get=vi.spyOn(apiClient,'getProject').mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    await graph().activateTask(f.task);f.publish();
    f.publish({...f.task,updatedAt:f.moved.updatedAt+1});
    f.publish({...f.moved,updatedAt:f.moved.updatedAt+2});
    old.resolve({project:{...f.B,name:'Obsolete Beta'}});
    await Promise.resolve();await Promise.resolve();
    expect(graph()).toMatchObject({activeProject:null,activeProjectReadStatus:'loading'});
    current.resolve({project:f.B});await vi.waitFor(()=>expect(graph().activeProject?.name).toBe(f.B.name));
    expect(get).toHaveBeenCalledTimes(2);
  });
  it('a confirmed collection removal and reused project ID never resurrect the old record via stale task detail',async()=>{
    const f=fixture();f.list([f.A]);f.enter();
    const delayed=deferred<TaskDetailResponse>();
    vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail()).mockReturnValueOnce(delayed.promise);
    await graph().activateTask(f.task);const read=graph().syncActiveTaskSilently();
    f.list([]);expect(graph()).toMatchObject({activeProject:null,activeProjectReadStatus:'missing'});
    delayed.resolve(f.detail());await read;
    expect(graph()).toMatchObject({activeProject:null,activeProjectReadStatus:'missing'});
    const revived={...f.A,name:'Recreated Alpha',repoPath:'/synthetic/new-root',createdAt:f.A.createdAt+20,updatedAt:f.A.updatedAt+20};
    f.list([revived]);expect(graph().activeProject).toBe(revived);
    vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail());
    await graph().syncActiveTaskSilently();expect(graph().activeProject).toBe(revived);
  });
  it('an independently confirmed destination retires the older narrow GET, including late rejection', async () => {
    const f = fixture(); f.list([f.A]); f.enter();
    vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail());
    const pending = deferred<{project:Project}>();
    vi.spyOn(apiClient,'getProject').mockReturnValueOnce(pending.promise);
    await graph().activateTask(f.task);f.publish();
    expect(graph()).toMatchObject({activeProject:null,activeProjectReadStatus:'loading'});
    f.list([f.A,f.B]);expect(graph().activeProject).toBe(f.B);
    pending.reject(new ApiRequestError('late read rejected',503));
    await Promise.resolve();await Promise.resolve();await Promise.resolve();
    expect(graph()).toMatchObject({activeProject:f.B,activeProjectReadStatus:'ready'});
  });

  it('a late successful narrow read with older project identity cannot replace the independently confirmed destination', async () => {
    const f=fixture();f.list([f.A]);f.enter();vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail());
    const pending=deferred<{project:Project}>();vi.spyOn(apiClient,'getProject').mockReturnValueOnce(pending.promise);
    await graph().activateTask(f.task);f.publish();
    const fresh={...f.B,name:'Fresh Beta',repoPath:'/synthetic/fresh-beta',createdAt:f.B.createdAt+30,updatedAt:f.B.updatedAt+30};
    f.list([f.A,fresh]);expect(graph().activeProject).toBe(fresh);
    pending.resolve({project:f.B});await Promise.resolve();await Promise.resolve();
    expect(graph().activeProject).toBe(fresh);
    expect(useProjectStore.getState().projects.find(p=>p.id===f.B.id)).toBe(fresh);
  });

  it('a newer registered list record supersedes an older project read established during that list request', async () => {
    const f=fixture();f.list([f.A]);f.enter();vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(f.detail());
    const pending=deferred<{project:Project}>(), list=deferred<{projects:Project[]}>();
    vi.spyOn(apiClient,'getProject').mockReturnValueOnce(pending.promise);
    vi.spyOn(apiClient,'listProjects').mockReturnValueOnce(list.promise);
    await graph().activateTask(f.task);f.publish();
    const loading=useProjectStore.getState().loadProjects();
    pending.resolve({project:f.B});await vi.waitFor(()=>expect(graph().activeProject?.name).toBe(f.B.name));
    const fresh={...f.B,name:'Latest Beta',updatedAt:f.B.updatedAt+10};
    list.resolve({projects:[f.A,fresh]});await loading;
    expect(graph().activeProject?.name).toBe('Latest Beta');
    expect(useProjectStore.getState().projects.find(p=>p.id===f.B.id)).toBe(fresh);
  });

});
