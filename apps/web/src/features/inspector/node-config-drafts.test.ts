import { afterEach, describe, expect, it, vi } from 'vitest';
import { GraphSchema, NodeSchema, TaskSummarySchema } from '@orkeva/shared';
import { captureCanvasTaskVisit } from '../canvas/canvas-task-visit';
import { createNodeConfigFields } from './node-config-fields';
import { nodeConfigOwnerFor } from './node-config-drafts';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { apiClient } from '../../services/api-client';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
let next = 1;
// Isolated title/prompt tests explicitly model already-confirmed execution configuration.
const confirmedExecution = async () => () => true;
function fixture() {
  const token = next++;
  const node = NodeSchema.parse({ id: 'node', type: 'code', title: 'Original', prompt: 'Prompt', position: {x:0,y:0} });
  const other = { ...node, id: 'other', title: 'Other' };
  const task = TaskSummarySchema.parse({ id:'task'+token, title:'Task', projectId:null, status:'idle', createdAt:token, updatedAt:token });
  const graph = GraphSchema.parse({ id:'graph'+token, taskId:task.id, title:'Task', repoPath:'', rootGoal:'', nodes:[node,other], edges:[], createdAt:token, updatedAt:token });
  useLayoutStore.getState().setRoute({kind:'task',taskId:task.id});
  useGraphStore.setState({activeTask:task,activeTaskId:task.id,graph,loadingTask:false,selectedNodeId:node.id});
  const owner = nodeConfigOwnerFor(node)!;
  const current = () => useGraphStore.getState().graph!.nodes[0]!;
  const publish = (patch: Partial<typeof node>) => useGraphStore.setState(state=>({graph:{...state.graph!,nodes:[{...current(),...patch},other]}}));
  return { node, other, graph, task, owner, current, publish };
}
afterEach(()=>{vi.restoreAllMocks();useGraphStore.getState().clearActiveTask();useLayoutStore.getState().setRoute({kind:'new_task',projectId:null});});
describe('node configuration field receipts and explicit dependent runs',()=>{
  it('joins the blur receipt, runs once and narrowly reconciles only the confirmed field',async()=>{
    const f=fixture(), patch=deferred<{node:typeof f.node}>();
    const api=vi.spyOn(apiClient,'updateNode').mockReturnValueOnce(patch.promise);
    const launch=vi.fn().mockResolvedValue(true);
    f.owner.setField('title','New title');
    const blur=f.owner.controllers.title.commit('blur');
    const first=f.owner.run(launch, confirmedExecution), repeated=f.owner.run(launch, confirmedExecution);
    expect(api).toHaveBeenCalledTimes(1);expect(f.owner.getSnapshot().busy).toBe(true);
    f.publish({tokensUsed:64});
    patch.resolve({node:{...f.node,title:'New title'}});
    await Promise.all([blur,first,repeated]);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(f.current()).toMatchObject({title:'New title',tokensUsed:64});
    expect(f.owner.getSnapshot()).toEqual({drafts:{title:null,prompt:null},busy:false});
  });
  it('preserves focused independent editing and rejects stale same-field authority acknowledgement',async()=>{
    const f=fixture(), patch=deferred<{node:typeof f.node}>();
    vi.spyOn(apiClient,'updateNode').mockReturnValueOnce(patch.promise);
    f.owner.setField('title','Mine'); const save=f.owner.controllers.title.commit();
    f.owner.setField('prompt','Independent raw  ');
    f.publish({title:'External',prompt:'External prompt'});
    patch.resolve({node:{...f.node,title:'Mine'}});expect(await save).toBe(false);
    expect(f.current().title).toBe('External');
    expect(f.owner.getSnapshot().drafts).toEqual({title:{phase:'failed',text:'Mine'},prompt:{phase:'editing',text:'Independent raw  '}});
  });
  it('does not re-run after editing or selecting another node and returning while a save was pending',async()=>{
    const f=fixture(), patch=deferred<{node:typeof f.node}>();
    vi.spyOn(apiClient,'updateNode').mockReturnValueOnce(patch.promise);
    const launch=vi.fn(); f.owner.setField('title','Mine'); const run=f.owner.run(launch, confirmedExecution);
    f.owner.setField('prompt','Later prompt');
    useGraphStore.setState({selectedNodeId:f.other.id});
    useGraphStore.setState({selectedNodeId:f.node.id});
    patch.resolve({node:{...f.node,title:'Mine'}});await run;
    expect(launch).not.toHaveBeenCalled();
    expect(f.owner.getSnapshot().drafts.prompt).toEqual({phase:'editing',text:'Later prompt'});
  });
  it('keeps failed fields explicit and does not run or duplicate on incidental blur',async()=>{
    const f=fixture(), launch=vi.fn();
    const api=vi.spyOn(apiClient,'updateNode').mockRejectedValueOnce(Error('503')).mockResolvedValueOnce({node:{...f.node,title:'Mine'}});
    f.owner.setField('title','Mine'); await f.owner.controllers.title.commit();
    await f.owner.run(launch, confirmedExecution); await f.owner.controllers.title.commit('blur');
    expect(api).toHaveBeenCalledTimes(1);expect(launch).not.toHaveBeenCalled();
    await f.owner.controllers.title.commit('explicit'); expect(f.current().title).toBe('Mine');
    expect(api).toHaveBeenCalledTimes(2);
  });
  it('invalidates pending field ownership if the same node ID is removed and reinserted',async()=>{
    const f=fixture(), patch=deferred<{node:typeof f.node}>();
    vi.spyOn(apiClient,'updateNode').mockReturnValueOnce(patch.promise);
    f.owner.setField('title','Retired');const save=f.owner.controllers.title.commit();
    useGraphStore.setState({graph:{...f.graph,nodes:[f.other]}});
    useGraphStore.setState({graph:{...f.graph,nodes:[{...f.node,title:'Replacement'},f.other]}});
    const replacement=nodeConfigOwnerFor({...f.node,title:'Replacement'})!;
    expect(replacement).not.toBe(f.owner);
    patch.resolve({node:{...f.node,title:'Retired'}});expect(await save).toBe(false);
    expect(f.current().title).toBe('Replacement');expect(replacement.getSnapshot().drafts.title).toBeNull();
  });
  it('keeps a draft for the same task incarnation on return but ignores its old visit HTTP response',async()=>{
    const f=fixture(), patch=deferred<{node:typeof f.node}>();
    const api=vi.spyOn(apiClient,'updateNode').mockReturnValueOnce(patch.promise)
      .mockResolvedValueOnce({node:{...f.node,prompt:'Retained'}});
    f.owner.setField('prompt','Retained');
    const old=f.owner.controllers.prompt.commit('blur');
    useGraphStore.getState().clearActiveTask();
    useLayoutStore.getState().setRoute({kind:'new_task',projectId:null});
    useLayoutStore.getState().setRoute({kind:'task',taskId:f.task.id});
    useGraphStore.setState({activeTaskId:f.task.id,activeTask:f.task,graph:f.graph,selectedNodeId:f.node.id,loadingTask:false});
    expect(nodeConfigOwnerFor(f.node)).toBe(f.owner);
    patch.resolve({node:{...f.node,prompt:'Retained'}});
    expect(await old).toBe(false);
    expect(f.current().prompt).toBe('Prompt');
    expect(f.owner.getSnapshot().drafts.prompt).toMatchObject({phase:'failed',text:'Retained'});
    await f.owner.controllers.prompt.commit('explicit');
    expect(f.current().prompt).toBe('Retained'); expect(api).toHaveBeenCalledTimes(2);
  });

  it('retired graph or task incarnations cannot receive a previous node acknowledgement',async()=>{
    const f=fixture(), patch=deferred<{node:typeof f.node}>();
    vi.spyOn(apiClient,'updateNode').mockReturnValueOnce(patch.promise);
    f.owner.setField('title','Retired graph');const run=f.owner.controllers.title.commit();
    const replacement={...f.graph,createdAt:f.graph.createdAt+10};
    useGraphStore.setState({graph:replacement});
    const fresh=nodeConfigOwnerFor(f.node)!; expect(fresh).not.toBe(f.owner);
    patch.resolve({node:{...f.node,title:'Retired graph'}}); expect(await run).toBe(false);
    expect(f.current().title).toBe(f.node.title);
  });

  it('joins the execution fields owner in the same start lease, including exactly one dirty budget write', async () => {
    const f = fixture(), execution = createNodeConfigFields(captureCanvasTaskVisit(useGraphStore.getState())!, f.node);
    const receipt = deferred<{node:typeof f.node}>();
    const api = vi.spyOn(apiClient, 'updateNode').mockReturnValueOnce(receipt.promise);
    const launch = vi.fn().mockResolvedValue(false);
    execution.budgetTokens.change('26000');
    const first = f.owner.run(launch, execution.prepareExecutionConfig);
    const repeat = f.owner.run(launch, execution.prepareExecutionConfig);
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    expect(launch).not.toHaveBeenCalled();
    expect(api.mock.calls[0]?.[2]).toEqual({budgetTokens:26000});
    receipt.resolve({node:{...f.node,config:{...f.node.config,budgetTokens:26000}}});
    await Promise.all([first,repeat]); expect(launch).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid or superseded execution configuration before any actual run', async () => {
    const f = fixture(), execution = createNodeConfigFields(captureCanvasTaskVisit(useGraphStore.getState())!, f.node);
    const receipt = deferred<{node:typeof f.node}>();
    const api = vi.spyOn(apiClient, 'updateNode').mockReturnValueOnce(receipt.promise);
    const launch = vi.fn();
    execution.budgetTokens.change('',true);
    await f.owner.run(launch, execution.prepareExecutionConfig);
    expect(api).not.toHaveBeenCalled();expect(launch).not.toHaveBeenCalled();
    execution.budgetTokens.change('26000');
    const start = f.owner.run(launch, execution.prepareExecutionConfig);
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(1));
    execution.budgetTokens.change('27000');
    receipt.resolve({node:{...f.node,config:{...f.node.config,budgetTokens:26000}}});
    await start;
    expect(execution.budgetTokens.getDraft()).toMatchObject({phase:'editing',text:'27000'});
    expect(launch).not.toHaveBeenCalled();
  });

  it('rechecks the other confirmed snapshot after independent title settlement', async () => {
    const f = fixture(), execution = createNodeConfigFields(captureCanvasTaskVisit(useGraphStore.getState())!, f.node);
    const receipt = deferred<{node:typeof f.node}>();
    vi.spyOn(apiClient, 'updateNode').mockReturnValueOnce(receipt.promise);
    const launch = vi.fn();
    f.owner.setField('title','New title');
    let prepared = false;
    const start = f.owner.run(launch, async () => {
      const guard = await execution.prepareExecutionConfig();
      prepared = true;
      return guard;
    });
    await vi.waitFor(() => expect(prepared).toBe(true));
    f.publish({ config: { ...f.node.config, reasoningEffort:'high' } });
    receipt.resolve({node:{...f.node,title:'New title'}});
    await start;
    expect(launch).not.toHaveBeenCalled();
    expect(f.current()).toMatchObject({title:'New title',config:{reasoningEffort:'high'}});
  });

});
