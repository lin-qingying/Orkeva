import { GraphSchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as canvasLayout from '../features/canvas/layout';
import { currentExplicitAutoLayout, currentExplicitAutoLayoutFit } from '../features/canvas/explicit-auto-layout';
import { apiClient } from '../services/api-client';
import { useGraphStore } from './graphStore';
import { useLayoutStore } from './layoutStore';

const graph = useGraphStore.getState;
const operation = () => currentExplicitAutoLayout(graph());
const fit = () => currentExplicitAutoLayoutFit(graph());
const arranged = { a: { x: 36, y: 36 }, b: { x: 36, y: 218 } };
const batch = [
  { nodeId: 'a', ...arranged.a, userPositioned: false },
  { nodeId: 'b', ...arranged.b, userPositioned: false },
];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, nope) => { resolve = ok; reject = nope; });
  return { promise, resolve, reject };
}

function start(taskId = 'task-a', createdAt = 10) {
  const loaded = GraphSchema.parse({ id: 'graph-' + taskId, taskId, title:'Graph',rootGoal:'Synthetic',repoPath:'',
    createdAt,updatedAt:createdAt,edges:[],nodes:[
      {id:'a',type:'plan',title:'First',prompt:'',position:{x:900,y:200},userPositioned:true},
      {id:'b',type:'plan',title:'Second',prompt:'',position:{x:1100,y:400},userPositioned:true},
    ] });
  useLayoutStore.getState().setRoute({kind:'task',taskId});
  useGraphStore.setState({activeTaskId:taskId,graph:loaded,loadingTask:false,
    layoutPositions:Object.fromEntries(loaded.nodes.map(node=>[node.id,node.position])),
    userPositions:Object.fromEntries(loaded.nodes.map(node=>[node.id,node.position]))});
  return loaded;
}
const flush = () => graph().flushPersistedPositions();
const drag = (id: string, pos:{x:number;y:number}) => {
  graph().setNodeUserPosition(id,pos,true); graph().setNodeUserPosition(id,pos,false); flush();
};

describe('explicit auto-layout transaction', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    graph().clearActiveTask();
    start();
    vi.spyOn(canvasLayout,'computeElkLayout').mockResolvedValue(arranged);
  });
  afterEach(() => {
    graph().clearActiveTask();
    useGraphStore.setState({explicitAutoLayout:null,explicitAutoLayoutFit:null});
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(['rejection','weak receipt'] as const)('keeps one visible arrangement and offers an explicit same-batch retry after %s', async failure => {
    const pending=deferred<{ok:boolean}>();
    const save=vi.spyOn(apiClient,'updateNodePositions').mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ok:true});
    const running=graph().runExplicitAutoLayout();
    expect(operation()?.phase).toBe('arranging');
    await vi.waitFor(()=>expect(operation()?.phase).toBe('saving'));
    expect(graph().canRunExplicitAutoLayout()).toBe(false);
    const firstFit=fit();
    expect(firstFit?.positions).toEqual(arranged);
    expect(graph().consumeExplicitAutoLayoutFit(firstFit!)).toBe(true);
    expect(graph().consumeExplicitAutoLayoutFit(firstFit!)).toBe(false);
    await graph().runExplicitAutoLayout();
    expect(save).toHaveBeenCalledTimes(1);
    if(failure==='rejection') pending.reject(new Error('private synthetic failure'));
    else pending.resolve({ok:false});
    await running;
    expect(operation()?.phase).toBe('save-error');
    expect(graph().layoutPositions).toEqual(arranged);
    expect(graph().canRunExplicitAutoLayout()).toBe(true);
    await graph().retryExplicitAutoLayoutSave();
    expect(save.mock.calls).toEqual([['task-a',batch],['task-a',batch]]);
    expect(operation()).toBeNull();
    expect(fit()).toBeNull(); // Saving again cannot pan the camera a second time.
    expect(canvasLayout.computeElkLayout).toHaveBeenCalledTimes(1);
  });

  it('a new drag while ELK is calculating cancels the stale reset and keeps its own ordinary write', async () => {
    const calculating=deferred<typeof arranged>();
    vi.mocked(canvasLayout.computeElkLayout).mockReturnValueOnce(calculating.promise);
    const save=vi.spyOn(apiClient,'updateNodePositions').mockResolvedValue({ok:true});
    const running=graph().runExplicitAutoLayout();
    drag('a',{x:930,y:230});
    calculating.resolve(arranged);
    await running;
    expect(operation()).toBeNull();
    expect(fit()).toBeNull();
    expect(graph().layoutPositions.a).toEqual({x:930,y:230});
    expect(save.mock.calls).toEqual([['task-a',[{nodeId:'a',x:930,y:230,userPositioned:true}]]]);
  });

  it('orders a reset after an older drag and newer drag after it; retry only saves remaining owned nodes', async () => {
    const older=deferred<{ok:boolean}>(), reset=deferred<{ok:boolean}>(), newer=deferred<{ok:boolean}>();
    const save=vi.spyOn(apiClient,'updateNodePositions').mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(reset.promise).mockReturnValueOnce(newer.promise).mockResolvedValueOnce({ok:true});
    drag('a',{x:930,y:230});
    const running=graph().runExplicitAutoLayout();
    await vi.waitFor(()=>expect(operation()?.phase).toBe('saving'));
    expect(save).toHaveBeenCalledTimes(1);
    older.resolve({ok:true});
    await vi.waitFor(()=>expect(save).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[1]).toEqual(['task-a',batch]);
    drag('a',{x:55,y:70});
    expect(fit()).toBeNull();
    expect(save).toHaveBeenCalledTimes(2);
    reset.reject(new Error('synthetic disk offline'));
    await running;
    await vi.waitFor(()=>expect(save).toHaveBeenCalledTimes(3));
    expect(save.mock.calls[2]).toEqual(['task-a',[{nodeId:'a',x:55,y:70,userPositioned:true}]]);
    newer.resolve({ok:true});
    await vi.advanceTimersByTimeAsync(0);
    expect(operation()?.phase).toBe('save-error');
    await graph().retryExplicitAutoLayoutSave();
    expect(save.mock.calls[3]).toEqual(['task-a',[batch[1]]]);
    expect(graph().layoutPositions).toEqual({a:{x:55,y:70},b:arranged.b});
    expect(operation()).toBeNull();
  });

  it('an already arranged but queued reset saves only unaffected nodes if a newer drag intervenes', async () => {
    const older=deferred<{ok:boolean}>();
    const save=vi.spyOn(apiClient,'updateNodePositions').mockReturnValueOnce(older.promise).mockResolvedValue({ok:true});
    drag('a',{x:930,y:230});
    const running=graph().runExplicitAutoLayout();
    await vi.waitFor(()=>expect(operation()?.phase).toBe('saving'));
    drag('a',{x:55,y:70});
    older.resolve({ok:true});
    await running;
    await vi.waitFor(()=>expect(save).toHaveBeenCalledTimes(3));
    expect(save.mock.calls[1]).toEqual(['task-a',[batch[1]]]);
    expect(save.mock.calls[2]).toEqual(['task-a',[{nodeId:'a',x:55,y:70,userPositioned:true}]]);
    expect(graph().layoutPositions.a).toEqual({x:55,y:70});
  });

  it('separate graph instances can arrange while old save is held, and old visit cannot fit or restore feedback', async () => {
    const pending=deferred<{ok:boolean}>();
    const save=vi.spyOn(apiClient,'updateNodePositions').mockReturnValueOnce(pending.promise).mockResolvedValue({ok:true});
    const first=graph().runExplicitAutoLayout();
    await vi.waitFor(()=>expect(save).toHaveBeenCalledTimes(1));
    const oldFit=fit()!;
    graph().clearActiveTask(); start('task-b');
    const second=graph().runExplicitAutoLayout();
    await second;
    const newerFit=fit();
    expect(newerFit?.origin.taskId).toBe('task-b');
    pending.reject(new Error('old task 503'));
    await first;
    expect(operation()).toBeNull();
    expect(fit()).toBe(newerFit);
    expect(graph().consumeExplicitAutoLayoutFit(oldFit)).toBe(false);
    expect(graph().consumeExplicitAutoLayoutFit(newerFit!)).toBe(true);
    graph().clearActiveTask(); start();
    expect(fit()).toBeNull();
    expect(operation()).toBeNull();
  });

  it('cancels on peer position change or topology replacement during computation, and suppresses a user-pan fit', async () => {
    const delayed=deferred<typeof arranged>();
    const save=vi.spyOn(apiClient,'updateNodePositions').mockResolvedValue({ok:true});
    vi.mocked(canvasLayout.computeElkLayout).mockReturnValueOnce(delayed.promise);
    const launching=graph().runExplicitAutoLayout();
    const before=graph().graph!.nodes[0]!;
    graph().applyEvent({type:'graph.patched',graphId:'graph-task-a',taskId:'task-a',timestamp:0,
      upsertNodes:[{...before,position:{x:345,y:678},userPositioned:true}]});
    delayed.resolve(arranged); await launching;
    expect(save).not.toHaveBeenCalled();
    expect(graph().layoutPositions.a).toEqual({x:345,y:678});
    expect(operation()).toBeNull();
    const delayedAgain=deferred<typeof arranged>();
    vi.mocked(canvasLayout.computeElkLayout).mockReturnValueOnce(delayedAgain.promise);
    const after=graph().runExplicitAutoLayout();
    graph().cancelExplicitAutoLayoutFit();
    delayedAgain.resolve(arranged); await after;
    expect(save).toHaveBeenCalledTimes(1);
    expect(fit()).toBeNull();
  });

  it('retires a route departure even if the same task stays loaded, but not same-task reactivation', async () => {
    const delayed=deferred<typeof arranged>();
    const save=vi.spyOn(apiClient,'updateNodePositions').mockResolvedValue({ok:true});
    vi.mocked(canvasLayout.computeElkLayout).mockReturnValueOnce(delayed.promise);
    const running=graph().runExplicitAutoLayout();
    useLayoutStore.getState().setRoute({kind:'task',taskId:'task-a'});
    expect(operation()?.phase).toBe('arranging');
    useLayoutStore.getState().setRoute({kind:'new_task',projectId:'synthetic'});
    useLayoutStore.getState().setRoute({kind:'task',taskId:'task-a'});
    delayed.resolve(arranged);
    await running;
    expect(save).not.toHaveBeenCalled();
    expect(operation()).toBeNull();
    expect(fit()).toBeNull();
  });

  it('reports an invalid or failed calculation without moving nodes or saving unverifiable data; Auto layout can retry', async () => {
    const save=vi.spyOn(apiClient,'updateNodePositions').mockResolvedValue({ok:true});
    const before=graph().layoutPositions;
    vi.mocked(canvasLayout.computeElkLayout).mockResolvedValueOnce({ a:{x:NaN,y:5}, b:arranged.b });
    await graph().runExplicitAutoLayout();
    expect(operation()?.phase).toBe('arrange-error');
    expect(graph().layoutPositions).toBe(before);
    expect(save).not.toHaveBeenCalled();
    expect(graph().canRunExplicitAutoLayout()).toBe(true);
    await graph().runExplicitAutoLayout();
    expect(save).toHaveBeenCalledExactlyOnceWith('task-a',batch);
    expect(operation()).toBeNull();
  });

  it('legacy automatic reset is still silent and non-camera; its rejected receipt never becomes a user retry', async () => {
    const save=vi.spyOn(apiClient,'updateNodePositions').mockRejectedValue(new Error('offline'));
    await graph().runAutoLayout(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledExactlyOnceWith('task-a',batch);
    expect(operation()).toBeNull();
    expect(fit()).toBeNull();
  });
});
