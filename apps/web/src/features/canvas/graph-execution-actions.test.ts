import { deferred } from '../../test-utils/deferred';
import { describe, expect, it, vi } from 'vitest';
import { GraphSchema, TaskSummarySchema } from '@orkeva/shared';
import { createGraphExecutionActions } from './graph-execution-actions';
const task = (id:string, createdAt:number) => TaskSummarySchema.parse({ id, title:id,projectId:'qa',status:'running',createdAt,updatedAt:createdAt });
const graph = (id:string,createdAt:number,status:'running'|'paused' = 'running') => GraphSchema.parse({ id:id+'g',taskId:id,title:id,repoPath:'/tmp',rootGoal:'qa',nodes:[],edges:[],createdAt,updatedAt:createdAt,status });
function fixture() {
 let visit=1, id='a', created=1;
 let shown=graph(id,created);
 const read=()=>({route:{kind:'task' as const,taskId:id},state:{activeTaskId:id,activeTask:task(id,created),loadingTask:false,getTaskVisit:()=>visit,graph:shown}});
 const change=(next:string,when=1)=>{id=next;created=when;visit++;shown=graph(id,created);};
 const send=vi.fn<Parameters<typeof createGraphExecutionActions>[1]>();
 const report=vi.fn(); const actions=createGraphExecutionActions(read,send,report);
 return {actions,send,report,change,read};
}
describe('graph execution authority',()=>{
 it('coalesces simultaneous actions across entry points and a return visit, but does not block another graph',async()=>{
  const f=fixture(), a=deferred<boolean>(), b=deferred<boolean>();
  f.send.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const first=f.actions.run('pause');
  expect(f.actions.canRun('pause')).toBe(false);expect(f.actions.canRun('stop')).toBe(false);
  await f.actions.run('stop');
  f.change('b');const second=f.actions.run('stop');
  f.change('a');expect(f.actions.canRun('pause')).toBe(false);await f.actions.run('pause');
  a.resolve(false);await first;b.resolve(false);await second;
  expect(f.report).not.toHaveBeenCalled();expect(f.send).toHaveBeenCalledTimes(2);expect(f.actions.canRun('pause')).toBe(true);
 });
 it('rejects a weak response only for the exact still-current visit and allows deliberate retry',async()=>{
  const f=fixture();f.send.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await f.actions.run('pause');expect(f.report).toHaveBeenCalledTimes(1);
  expect(f.actions.canRun('pause')).toBe(true);await f.actions.run('pause');expect(f.report).toHaveBeenCalledTimes(1);
 });
 it('same id replacement is independent and an old origin loses authority',async()=>{
  const f=fixture(),hold=deferred<boolean>();f.send.mockReturnValueOnce(hold.promise).mockResolvedValueOnce(true);
  const first=f.actions.run('pause');const old=f.send.mock.calls[0]![2];f.change('a',2);
  expect(old()).toBe(false);expect(f.actions.canRun('pause')).toBe(true);await f.actions.run('pause');
  hold.resolve(false);await first;expect(f.report).not.toHaveBeenCalled();
 });
});
