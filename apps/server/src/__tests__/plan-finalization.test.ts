import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '@orkeva/core';
import { AppSettingsSchema, GraphSchema, ProjectSchema, TaskSummarySchema } from '@orkeva/shared';
import type { Artifact, Graph, GraphNode, WsServerEvent } from '@orkeva/shared';
import { NodeRunner } from '../engine/node-runner.js';
import { reviewedRevision } from '../engine/plan-approval.js';
import { LocalAssetStore } from '../infrastructure/assets/asset-store.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { CheckpointManager } from '../infrastructure/git/checkpoint-manager.js';
import { gitCheckpointTool } from '../infrastructure/tools/git-tools.js';
import { writeFileTool } from '../infrastructure/tools/edit-tools.js';
import type { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { WaveScheduler } from '../engine/wave-scheduler.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import type { TaskService } from '../services/task-service.js';
import { GraphService } from '../services/graph-service.js';

let base: string;
let repoPath: string;
const cleanup: Array<() => void> = [];
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-reviewed-finish-')));
  repoPath = path.join(base, 'repo');
  fs.mkdirSync(repoPath);
});
afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
  fs.rmSync(base, { recursive: true, force: true });
});

function connectDb() {
  vi.stubEnv('ORKEVA_DATA_DIR', path.join(base, 'db'));
  const { db } = openSqliteDatabase();
  vi.unstubAllEnvs();
  let closed = false;
  const close = () => { if (!closed) { closed = true; db.close(); } };
  cleanup.push(close);
  return {
    close,
    graphs: new SqliteGraphRepository(db),
    tasks: new SqliteTaskRepository(db),
    projects: new SqliteProjectRepository(db),
  };
}

function makeNode(id: string, status: GraphNode['status'] = 'pending', type: GraphNode['type'] = 'explore') {
  return {
    id, title: id, prompt: id, type, status, nodeKind: 'process',
    position: { x: 0, y: 0 }, config: { toolPermissions: 'read-only' },
  };
}
function makeGraph(nodes: unknown[], edges: Array<[string,string]> = [], status: Graph['status'] = 'idle') {
  return GraphSchema.parse({
    id: 'graph', taskId: 'task', rootGoal: '旧目标', title: '恢复回归', repoPath, status, nodes,
    edges: edges.map(([source,target],i) => ({ id: 'e'+i, source, target })),
    createdAt: 1, updatedAt: 1,
  });
}
function saves(conn: ReturnType<typeof connectDb>, graph: Graph) {
  conn.projects.save(ProjectSchema.parse({ id: 'project', name: 'Synthetic', repoPath, createdAt: 1, updatedAt: 1 }));
  conn.tasks.save(TaskSummarySchema.parse({ id: 'task', projectId: 'project', title: 'Test', status: graph.status, createdAt: 1, updatedAt: 1 }));
  conn.graphs.saveGraph(graph);
}
function createApp(conn: ReturnType<typeof connectDb>, runner: NodeRunner, events: WsServerEvent[] = [], checkpoints?: CheckpointManager) {
  const settings = () => AppSettingsSchema.parse({ canvas: { executionMode: 'plan_first' }, guardrails: { autoGitCheckpoint: Boolean(checkpoints) } });
  const bus = { emit: (event: WsServerEvent) => { events.push(structuredClone(event)); } };
  const sch = new WaveScheduler(runner, conn.graphs, conn.tasks, bus, settings, conn.projects);
  const svc = new GraphService(conn.graphs, conn.tasks, bus, sch, settings, undefined, checkpoints, conn.projects);
  const app = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, svc);
  const request = (suffix: string, method = 'POST', body: unknown = {}) =>
    app.request('/task/' + suffix, { method, body: JSON.stringify(body) });
  return { svc, sch, request, events, graph: () => svc.getGraph('task')! };
}
function controlledPause() {
  let arrive!: () => void;
  let resume!: () => void;
  const arrived = new Promise<void>(resolve => { arrive=resolve; });
  const finished = new Promise<void>(resolve => { resume=resolve; });
  return {arrived,wait:async()=>{arrive();await finished;},resume};
}
const document = {
  ...makeNode('input','completed','artifact'), nodeKind:'artifact',
  artifactEntity:{
    kind:'document',activeVersion:1,content:'reviewed input',
    revisions:[{id:'original',version:1,createdAt:1,editedBy:'user',summary:'First',content:'reviewed input'}],
  },
};
const model = {id:'fixture',limit:{}};
const usage = {promptTokens:0,completionTokens:0,totalTokens:0};
const target = {provider:{id:'local'},model};
function editInput(app: ReturnType<typeof createApp>) {
  return app.request('nodes/input/artifact-content','PATCH',{content:'new reviewed content'});
}

describe('plan changes during asynchronous finalization', () => {
  it.each(['snapshot','failure'] as const)('archives an already-written file without publishing old plan status after %s', async (phase) => {
    const db=connectDb();
    saves(db,makeGraph([document,{...makeNode('write','pending','code'),config:{toolPermissions:'workspace-write'}}],
      [['input','write']]));
    const file=path.join(repoPath,'note.txt');
    fs.writeFileSync(file,'before\n');
    const checkpoints=new CheckpointManager(path.join(base,'db'));
    const gate=controlledPause();
    const save=checkpoints.saveCheckpoint.bind(checkpoints);
    vi.spyOn(checkpoints,'saveCheckpoint').mockImplementation(async (manifest)=>{
      await gate.wait();
      return save(manifest);
    });
    let round=0;
    const fake={
      resolveTarget:()=>target, streamTurn:async()=>{
        if (++round===1) return {text:'',toolCalls:[
          {id:'write',name:'write_file',argumentsJson:JSON.stringify({path:'note.txt',content:'after\n'})},
        ],usage};
        if(phase==='failure') throw new Error('fixture unavailable');
        return {text:'old plan finish',toolCalls:[],usage};
      },
    } as unknown as MultiProtocolLlmClient;
    const tools=new ToolRegistry().register(writeFileTool).register({
      ...gitCheckpointTool, execute:async()=>({data:{checkpointRef:'synthetic',hasDirtyChanges:false},preview:'fixture'}),
    });
    const events: WsServerEvent[]=[];
    const runner=new NodeRunner(fake,tools,{emit:e=>{events.push(structuredClone(e));}},checkpoints);
    const app=createApp(db,runner,events,checkpoints);
    expect((await app.request('graph/run','POST',{reviewedRevision:reviewedRevision(app.graph())})).status).toBe(200);
    try {
      await gate.arrived;
      expect(fs.readFileSync(file,'utf8')).toBe('after\n');
      expect(app.graph().nodes[1]!.status).toBe('running');
      expect((await editInput(app)).status).toBe(200);
    } finally {
      gate.resume();
    }
    await vi.waitFor(()=>expect(app.sch.hasActiveWave('task')).toBe(false));
    const step=app.graph().nodes[1]!;
    const run=db.graphs.listRuns('graph')[step.latestRunId!];
    expect({wave:app.graph().status,node:step.status,run:run?.status})
      .toEqual({wave:'paused',node:'stale',run:'stale'});
    const terminal=events.filter(e=>e.type==='node.state'&&e.nodeId==='write'&&['completed','failed'].includes(e.status));
    expect(terminal).toHaveLength(0);
    expect(run?.artifact?.filesChanged).toBe(1);
    expect(run?.artifact?.gitCheckpoint).toMatch(/^ck_/);
    expect(run?.artifact?.gitCheckpoint).toBe(step.artifact?.gitCheckpoint);
    expect((await app.request('checkpoints/write/restore')).status).toBe(200);
    expect(fs.readFileSync(file,'utf8')).toBe('before\n');
  });

  it('edits while synthesizing an artifact must retire the obsolete result', async () => {
    const db=connectDb();
    saves(db,makeGraph([document,makeNode('review','pending','review')],[['input','review']]));
    const gate=controlledPause();
    const fake={
      resolveTarget:()=>target, streamTurn:async()=>({text:'obsolete-synthesis',toolCalls:[],usage}),
    } as unknown as MultiProtocolLlmClient;
    const events: WsServerEvent[]=[];
    const runner=new NodeRunner(fake,new ToolRegistry(),{emit:e=>{events.push(structuredClone(e));}});
    const synthesis=runner as unknown as {synthesizeArtifact:(...args:unknown[])=>Promise<Artifact>};
    const synthesize=synthesis.synthesizeArtifact.bind(synthesis);
    vi.spyOn(synthesis,'synthesizeArtifact').mockImplementationOnce(async (...args)=>{
      const artifact=await synthesize(...args);
      await gate.wait();
      return artifact;
    });
    const app=createApp(db,runner,events);
    expect((await app.request('graph/run','POST',{reviewedRevision:reviewedRevision(app.graph())})).status).toBe(200);
    try {
      await gate.arrived;
      expect((await editInput(app)).status).toBe(200);
    } finally {
      gate.resume();
    }
    await vi.waitFor(()=>expect(app.sch.hasActiveWave('task')).toBe(false));
    expect({node:app.graph().nodes[1]!.status,artifact:app.graph().nodes[1]!.artifact?.summary,wave:app.graph().status})
      .toEqual({node:'stale',artifact:undefined,wave:'paused'});
    expect(events.filter(e=>e.type==='artifact.ready')).toHaveLength(0);
  });

  it('an edited plan cannot publish an image that finishes saving afterwards', async () => {
    const db=connectDb();
    const image = makeNode('image','pending','image_gen');
    saves(db,makeGraph([document,{
      ...image,config:{...image.config,model:'local/fixture-image',modelLockedByUser:true},
    }],[['input','image']]));
    const gate=controlledPause();
    const assets=new LocalAssetStore(base);
    vi.spyOn(assets,'saveBuffer').mockImplementation(async ()=>{
      await gate.wait();
      return {assetUrl:'/fixture.png',fileName:'fixture.png',absPath:path.join(base,'fixture.png'),mimeType:'image/png'};
    });
    const fake={
      resolveTarget:()=>({
        ...target,model:{...model,id:'fixture-image',modalities:{input:['text'],output:['image']}},
      }),
      generateImage:async()=>({buffer:Buffer.from([1]),mimeType:'image/png',revisedPrompt:'obsolete-image'}),
    } as unknown as MultiProtocolLlmClient;
    const events: WsServerEvent[]=[];
    const runner=new NodeRunner(fake,new ToolRegistry(),{emit:e=>{events.push(structuredClone(e));}},undefined,assets);
    const app=createApp(db,runner,events);
    expect((await app.request('graph/run','POST',{reviewedRevision:reviewedRevision(app.graph())})).status).toBe(200);
    try {
      await gate.arrived;
      expect((await editInput(app)).status).toBe(200);
    } finally {
      gate.resume();
    }
    await vi.waitFor(()=>expect(app.sch.hasActiveWave('task')).toBe(false));
    expect({status:app.graph().nodes[1]!.status,asset:app.graph().nodes[1]!.artifactEntity?.assetUrl,wave:app.graph().status})
      .toEqual({status:'stale',asset:undefined,wave:'paused'});
    expect(events.filter(e=>e.type==='node.state'&&e.status==='completed')).toHaveLength(0);
  });
});
