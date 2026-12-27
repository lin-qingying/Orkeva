import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphSchema, NodeSchema, TaskSummarySchema, type GraphNode } from '@orkeva/shared';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { captureCanvasTaskVisit } from '../canvas/canvas-task-visit';
import { createNodeConfigFields } from './node-config-fields';
const before = useGraphStore.getState(), layoutBefore = useLayoutStore.getState();
const node = NodeSchema.parse({ id: 'node', type: 'code', nodeKind: 'process', title: 'Fixture', prompt: 'Synthetic', position: {x:0,y:0}, userPositioned:true, config:{model:'p/original',automaticModelRef:'p/original'} });
const other = NodeSchema.parse({ ...node, id: 'other' });
const graph = GraphSchema.parse({ id:'graph',taskId:'task',title:'Fixture',repoPath:'/synthetic',rootGoal:'Synthetic',nodes:[node,other],edges:[],createdAt:10,updatedAt:10 });
const read = () => useGraphStore.getState().graph!.nodes[0]!.config;
const setup = () => createNodeConfigFields(captureCanvasTaskVisit(useGraphStore.getState())!, node);
const receipt = (patch: Partial<GraphNode['config']>) => ({node:{...node,config:{...node.config,...patch}}});
const tick = () => new Promise(resolve=>setTimeout(resolve,0));
function deferredReceipt<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  useGraphStore.setState({graph,activeTaskId:'task',loadingTask:false,selectedNodeId:node.id});
  useLayoutStore.setState({route:{kind:'task',taskId:'task'}});
});
afterEach(() => {
  vi.restoreAllMocks(); useGraphStore.setState(before); useLayoutStore.setState(layoutBefore);
});
describe('inspector config field ownership', () => {
  it('requires explicit model AND lock acknowledgement and retires the automatic assignment only after confirmation', async () => {
    const update = vi.spyOn(apiClient,'updateNode').mockResolvedValueOnce(receipt({model:'p/manual'}))
      .mockResolvedValueOnce(receipt({model:'p/manual',modelLockedByUser:true,automaticModelRef:undefined}));
    const fields = setup();
    fields.model.choose('p/manual'); await tick();
    expect(update).toHaveBeenCalledExactlyOnceWith('task','node',{model:'p/manual',modelLockedByUser:true});
    expect(read().model).toBe('p/original');
    expect(fields.model.getDraft()?.phase).toBe('failed');
    expect(fields.hasDirtyDraft()).toBe(true);
    await fields.model.commit('explicit');
    expect(read()).toMatchObject({model:'p/manual',modelLockedByUser:true,automaticModelRef:undefined});
    expect(fields.hasDirtyDraft()).toBe(false);
  });
  it('does not adopt defaults from weak 200 replies or overwrite other fields', async () => {
    const update = vi.spyOn(apiClient,'updateNode')
      .mockResolvedValueOnce({node:{id:'node',config:{budgetTokens:24000}}} as any)
      .mockResolvedValueOnce(receipt({budgetTokens:24000}))
      .mockResolvedValueOnce(receipt({inheritGoal:false}));
    const fields=setup();
    fields.budgetTokens.change('4e',true); await fields.budgetTokens.commit('explicit');
    expect(update).not.toHaveBeenCalled();
    fields.budgetTokens.change('24000'); await fields.budgetTokens.commit('explicit');
    expect(fields.budgetTokens.getDraft()?.phase).toBe('failed');
    await fields.budgetTokens.commit('explicit');
    fields.inheritGoal.choose(false); await tick();
    expect(read()).toMatchObject({budgetTokens:24000,inheritGoal:false});
  });
  it('does not overwrite a conflicting field that changed away and back while the request was pending', async () => {
    const deferred=deferredReceipt<Awaited<ReturnType<typeof apiClient.updateNode>>>();
    vi.spyOn(apiClient,'updateNode').mockReturnValue(deferred.promise);
    const fields=setup();
    fields.budgetTokens.change('25000'); const save=fields.budgetTokens.commit('explicit'); await tick();
    const publishBudget=(budgetTokens:number)=>useGraphStore.setState(s=>({ graph:{...s.graph!, nodes:s.graph!.nodes.map(n=>n.id==='node'
      ? {...n,config:{...n.config,budgetTokens}} : n)} }));
    publishBudget(32000); publishBudget(node.config.budgetTokens);
    deferred.resolve(receipt({budgetTokens:25000}));await save;
    expect(read().budgetTokens).toBe(node.config.budgetTokens);
    expect(fields.budgetTokens.getDraft()?.phase).toBe('failed');
  });
  it('narrow ACK fences a stale task-detail read already in flight', async () => {
    const task=TaskSummarySchema.parse({id:'task',title:'Fixture',status:'idle',projectId:null,createdAt:1,updatedAt:1});
    const detail={task,project:null,graph,messages:[],chatRevision:0,runs:{}};
    const stale=deferredReceipt<typeof detail>();
    vi.spyOn(apiClient,'getTaskDetail').mockResolvedValueOnce(detail).mockReturnValueOnce(stale.promise);
    vi.spyOn(apiClient,'updateNode').mockResolvedValueOnce(receipt({budgetTokens:24000}));
    await useGraphStore.getState().openTask(task.id,task.createdAt);
    useGraphStore.getState().selectNode(node.id);
    const refresh=useGraphStore.getState().syncActiveTaskSilently();
    const fields=setup();fields.budgetTokens.change('24000');await fields.budgetTokens.commit('explicit');
    stale.resolve(detail);await refresh;
    expect(read().budgetTokens).toBe(24000);
  });
  it('Run joins a pending field, blocks a rejected/invalid field and guards against new edits', async () => {
    const fields=setup();
    fields.budgetTokens.change('4e',true);
    expect(fields.isBlockedForRun()).toBe(true);
    expect(await fields.prepareExecutionConfig()).toBeNull();
    const deferred=deferredReceipt<Awaited<ReturnType<typeof apiClient.updateNode>>>();
    const update=vi.spyOn(apiClient,'updateNode').mockReturnValueOnce(deferred.promise)
      .mockRejectedValueOnce(new Error('rejected'));
    fields.budgetTokens.change('24000');const save=fields.budgetTokens.commit('explicit');
    const run=fields.prepareExecutionConfig();await tick();
    expect(update).toHaveBeenCalledTimes(1);
    deferred.resolve(receipt({budgetTokens:24000}));await save;
    const guard=await run;expect(guard?.()).toBe(true);
    fields.budgetTokens.change('25000');
    expect(guard?.()).toBe(false);
    expect(await fields.prepareExecutionConfig()).toBeNull();
    expect(fields.isBlockedForRun()).toBe(true);
    expect(await fields.prepareExecutionConfig()).toBeNull();
    expect(update).toHaveBeenCalledTimes(2);
  });
  it('retired graph incarnation cannot receive an old field receipt or issue a queued second write', async () => {
    const deferred=deferredReceipt<Awaited<ReturnType<typeof apiClient.updateNode>>>();
    const update=vi.spyOn(apiClient,'updateNode').mockReturnValue(deferred.promise);
    const fields=setup();
    fields.budgetTokens.change('24000'); const first=fields.budgetTokens.commit('explicit'); await tick();
    fields.budgetTokens.change('25000'); const second=fields.budgetTokens.commit('explicit');
    useGraphStore.setState({graph:{...graph,createdAt:100}});
    deferred.resolve(receipt({budgetTokens:24000})); await Promise.all([first,second]);
    expect(update).toHaveBeenCalledTimes(1);
    expect(read().budgetTokens).toBe(node.config.budgetTokens);
  });
});
