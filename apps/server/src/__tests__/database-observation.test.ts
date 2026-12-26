import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  databaseObservationState, databaseQueryFingerprint, databaseTargetFingerprint,
  DatabaseObservationSchema, GraphSchema, ownedDatabaseObservation, ToolNodeSnapshotSchema, type Graph, type ToolNodeSnapshot,
} from '@orkeva/shared';
import { createTaskRoutes } from '../routes/tasks.js';
import { executeDatabaseToolNode } from '../infrastructure/tools/live-tool-runtime.js';

vi.mock('../infrastructure/tools/live-tool-runtime.js', () => ({
  executeDatabaseToolNode: vi.fn(), executeHttpClientToolNode: vi.fn(), probeBrowserToolNode: vi.fn(),
}));
const execute = vi.mocked(executeDatabaseToolNode);
const makeGraph = () => GraphSchema.parse({ id: 'graph', taskId: 'task', createdAt: 1, updatedAt: 1, repoPath: '/synthetic/never-access',
  title: '', rootGoal: '', status: 'idle', edges: [], nodes: [{ id:'db', title:'Inert database', type:'tool', nodeKind:'tool', prompt:'',
    position:{x:0,y:0}, toolConfig:{toolKind:'database',dbPath:'inventory/archive.db',sql:'SELECT 1;'} }] });
const snapshot = (status: 'ok' | 'error' = 'ok'): ToolNodeSnapshot => ({
  status, ports:[], logTail:[], consoleErrors:[], networkErrors:[], ...(status==='ok'?{tables:[{name:'archive_only',columns:[]}]}:{error:'Synthetic failure'}),
});
const owner = { taskId:'task', graphId:'graph', graphCreatedAt:1, nodeId:'db' };
const endpoint = '/task/nodes/db';
const DatabaseReceiptSchema = z.object({
  snapshot: ToolNodeSnapshotSchema.extend({ databaseObservation: DatabaseObservationSchema }),
}).strict();
async function readDatabaseReceipt(response: Response) {
  expect(response.status).toBe(200);
  return DatabaseReceiptSchema.parse(await response.json()).snapshot;
}
function fixture() {
  let graph = makeGraph();
  const state = {
    getGraph: vi.fn(() => graph), requireWorkspace: vi.fn(), getNodeWorkspace: vi.fn(async () => '/synthetic/never-access'),
    updateNode: vi.fn((_task: string, _node: string, patch: {toolConfig?:Graph['nodes'][number]['toolConfig']}) => {
      const node = graph.nodes[0]!;if(patch.toolConfig)node.toolConfig=patch.toolConfig;return node;
    }),
    updateToolSnapshot: vi.fn((_task: string,_node: string,snap:ToolNodeSnapshot)=>{graph.nodes[0]!.toolSnapshot=snap;return graph.nodes[0];}),
  };
  execute.mockReset();execute.mockReturnValue(snapshot());
  const app = createTaskRoutes({} as never, {} as never, state as never, {defaultDbPath:'/hidden/server/db'} as never);
  const run = (body: object) => app.request(endpoint+'/tool/run', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const update = (body: object) => app.request(endpoint, {method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  return { graph:()=>graph, state, run, update, replace:()=>{graph=makeGraph();graph.createdAt=2;} };
}

describe('SQLite observation ownership without SQLite execution',()=>{
  it('binds the capture to the original target/query and owner, not a mutable config or raw path/SQL',async()=>{
    const f=fixture(), path=' inventory/archive.db ', sql="SELECT 'private-secret';";
    const result=await readDatabaseReceipt(await f.run({dbPath:path,sql}));
    const target=await databaseTargetFingerprint(path,f.graph().repoPath), query=await databaseQueryFingerprint(sql);
    expect(result.databaseObservation).toMatchObject({...owner,target,query});
    expect(JSON.stringify(result.databaseObservation)).not.toMatch(/private-secret|archive\.db|never-access|hidden\/server/);
    expect(databaseObservationState(result,owner,target,query)).toMatchObject({sameTarget:true,sameQuery:true,canPreviewTable:true});
    const otherTarget=await databaseTargetFingerprint('inventory/current.db',f.graph().repoPath);
    const otherQuery=await databaseQueryFingerprint('SELECT 2;');
    expect(databaseObservationState(result,owner,otherTarget,query)).toMatchObject({sameTarget:false,canPreviewTable:false,sameQuery:false});
    expect(databaseObservationState(result,owner,target,otherQuery)).toMatchObject({sameTarget:true,canPreviewTable:true,sameQuery:false});
    expect(databaseObservationState(result,{...owner,graphCreatedAt:2},target,query).canPreviewTable).toBe(false);
    expect(databaseObservationState({ ...result, databaseObservation:undefined },owner,target,query).canPreviewTable).toBe(false);
    expect(await databaseTargetFingerprint(undefined,f.graph().repoPath)).toBe(await databaseTargetFingerprint('  ',f.graph().repoPath));
    expect(await databaseTargetFingerprint(path,'/new-workspace')).not.toBe(target);
    expect(await databaseTargetFingerprint(path,f.graph().repoPath,'/fork','fork')).not.toBe(target);
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it('rejects stale table-derived PATCH and POST for another path or capture before any mutation or execution',async()=>{
    const f=fixture();
    const first=await readDatabaseReceipt(await f.run({}));
    const o=first.databaseObservation;
    const expectedDatabase={graphId:'graph',graphCreatedAt:1,target:o.target,observationId:o.id};
    const patch={toolKind:'database',dbPath:'inventory/current.db',sql:'SELECT * FROM archive_only;'};
    expect((await f.update({toolConfig:patch,expectedDatabase})).status).toBe(409);
    expect((await f.run({...patch,expectedDatabase})).status).toBe(409);
    expect(f.state.updateNode).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
    const correct={...patch,dbPath:'inventory/archive.db'};
    expect((await f.update({toolConfig:correct,expectedDatabase})).status).toBe(200);
    expect((await f.run({...correct,expectedDatabase})).status).toBe(200);
    const latest=f.graph().nodes[0]!.toolSnapshot;
    expect(latest?.databaseObservation?.id).not.toBe(o.id);
    expect((await f.run({...correct,expectedDatabase})).status).toBe(409);
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it('a newer run or replaced graph wins an asynchronous workspace race and a failure has fresh provenance',async()=>{
    const f=fixture();let resolve!: (path: string)=>void, entered!:()=>void;
    const started=new Promise<void>(ok=>{entered=ok;});
    f.state.getNodeWorkspace.mockImplementationOnce(()=>new Promise(ok=>{resolve=ok;entered();}));
    const a=f.run({dbPath:'inventory/archive.db'});await started;
    execute.mockReturnValueOnce(snapshot('error'));
    const b=await f.run({dbPath:'inventory/current.db'});
    const captured=await readDatabaseReceipt(b);
    expect(captured.status).toBe('error');
    expect(ownedDatabaseObservation(captured,owner)?.target).toBe(await databaseTargetFingerprint('inventory/current.db',f.graph().repoPath));
    expect(databaseObservationState(captured,owner,captured.databaseObservation?.target,captured.databaseObservation?.query).canPreviewTable).toBe(false);
    resolve('/synthetic/never-access');expect((await a).status).toBe(409);
    expect(execute).toHaveBeenCalledTimes(1);
    const begin=new Promise<void>(ok=>{entered=ok;});
    f.state.getNodeWorkspace.mockImplementationOnce(()=>new Promise(ok=>{resolve=ok;entered();}));
    const c=f.run({dbPath:'inventory/archive.db'});await begin;f.replace();resolve('/synthetic/never-access');
    expect((await c).status).toBe(409);expect(execute).toHaveBeenCalledTimes(1);
  });
});
