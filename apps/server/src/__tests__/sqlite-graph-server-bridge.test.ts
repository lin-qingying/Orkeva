import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  AppSettingsSchema,
  GraphSchema,
  GraphSubscriptionFrameSchema,
  TaskDetailResponseSchema,
  TaskGraphSnapshotResponseSchema,
  TaskSummarySchema,
  WsServerEventSchema,
  type Graph,
} from '@orkeva/shared';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type WebSocketServer } from 'ws';
import type { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository, type SqliteGraphSnapshot } from '../infrastructure/db/graph-repo.js';
import { openSqliteDatabase, type GraphWatermark } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { ProjectService } from '../services/project-service.js';
import { TaskService } from '../services/task-service.js';
import { WsHub } from '../ws/hub.js';

type RouterDeps = NonNullable<Parameters<typeof createTaskRoutes>[3]>;
const cleanup: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) close();
});

class LocalPeer extends EventEmitter {
  public readyState: number = WebSocket.OPEN;
  public readonly sent: unknown[] = [];
  public onSent?: (frame: unknown) => void;
  public failSend = false;

  public send(message: string) {
    if (this.failSend) throw new Error('Synthetic transport send failure');
    const frame: unknown = JSON.parse(message);
    this.sent.push(frame);
    this.onSent?.(frame);
  }

  public subscribe(taskId: string | null, requestId?: string) {
    this.emit('message', Buffer.from(JSON.stringify({ type: 'subscribe', taskId, requestId })));
  }

  public terminate() {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }
}

const controlFrames = (peer: LocalPeer) => peer.sent.flatMap(frame => {
  const parsed = GraphSubscriptionFrameSchema.safeParse(frame);
  return parsed.success ? [parsed.data] : [];
});

function task(id: string) {
  return TaskSummarySchema.parse({ id, projectId: null, title: 'Synthetic ' + id, status: 'idle', createdAt: 1, updatedAt: 1 });
}

function graph(id: string, width = 460, title = 'Old graph', edgeId = 'old-edge'): Graph {
  return GraphSchema.parse({
    id: 'graph-' + id, taskId: id, title, repoPath: '/synthetic', rootGoal: 'Synthetic goal',
    status: 'idle', createdAt: 100, updatedAt: 100,
    nodes: [
      { id: 'group', type: 'group', nodeKind: 'group', title: 'Synthetic group', prompt: '', position: { x: 18, y: 25 }, userPositioned: true, groupSize: { width, height: 300 } },
      { id: 'sibling', type: 'code', title: 'Synthetic sibling', prompt: '', position: { x: 100, y: 160 }, userPositioned: true },
    ],
    edges: [{ id: edgeId, source: 'group', target: 'sibling' }],
  });
}

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-graph-server-bridge-'));
  cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  vi.stubEnv('ORKEVA_DATA_DIR', dir);
  let db: DatabaseSync;
  let viewer: DatabaseSync;
  let dbPath: string;
  try {
    ({ db, dbPath } = openSqliteDatabase());
    viewer = openSqliteDatabase().db;
  } finally {
    vi.unstubAllEnvs();
  }
  cleanup.push(() => { viewer.close(); db.close(); });
  const wss = new EventEmitter();
  const hub = new WsHub();
  hub.attach(wss as unknown as WebSocketServer);
  const connect = () => {
    const peer = new LocalPeer();
    wss.emit('connection', peer);
    cleanup.push(() => peer.terminate());
    return peer;
  };
  const publish = (watermark: GraphWatermark) => hub.publishGraphVersion(watermark);
  const graphs = new SqliteGraphRepository(db, publish);
  const reader = new SqliteGraphRepository(viewer);
  const tasks = new SqliteTaskRepository(db, publish);
  const scheduler = { stop: () => true } as unknown as WaveScheduler;
  const graphService = new GraphService(graphs, tasks, hub, scheduler, () => AppSettingsSchema.parse({}));
  const taskService = new TaskService(tasks, graphs, {} as ProjectService, graphService, hub);
  let read = (id: string) => reader.getGraphSnapshot(id);
  const app = new Hono().route('/api/tasks', createTaskRoutes(taskService, {} as ChatOrchestratorService, graphService, {
    ...({} as RouterDeps),
    defaultDbPath: dbPath,
    readGraphSnapshot: (id) => read(id),
  }));
  app.onError((err, c) => c.json({ error: err.message }, 500));
  const snapshot = async (id: string) => {
    const result = await app.request('/api/tasks/' + id + '/graph-snapshot');
    expect(result.status).toBe(200);
    const payload: unknown = await result.json();
    expect(Object.keys(payload as object).sort()).toEqual(['generation', 'graph', 'revision']);
    return TaskGraphSnapshotResponseSchema.parse(payload);
  };
  const patch = (suffix: string, payload: unknown) => app.request('/api/tasks/' + suffix, {
    method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });
  const seed = (id: string) => { tasks.save(task(id)); graphs.saveGraph(graph(id)); };
  return {
    db, viewer, hub, graphs, tasks, graphService, reader, connect, app, patch, seed, snapshot,
    useSnapshotReader: (next: (id: string) => SqliteGraphSnapshot) => { read = next; },
  };
}

describe('local SQLite graph version bridge (in-process Hono / already-connected synthetic peers)', () => {
  it('directs READY only to the opted-in peer after registration; preserves legacy patch delivery and task filtering', () => {
    const f = fixture();
    const a = f.connect(), b = f.connect(), legacy = f.connect(), idle = f.connect();
    legacy.subscribe('a');
    b.subscribe('b', 'b-1');
    a.onSent = frame => {
      if (GraphSubscriptionFrameSchema.safeParse(frame).data?.type === 'task.subscription.ready') f.seed('a');
    };
    a.subscribe('a', 'a-1');
    expect(controlFrames(a)).toEqual([
      { type: 'task.subscription.ready', taskId: 'a', requestId: 'a-1' },
      { type: 'graph.version.changed', taskId: 'a', revision: 1, generation: 1 },
    ]);
    expect(controlFrames(b)).toEqual([{ type: 'task.subscription.ready', taskId: 'b', requestId: 'b-1' }]);
    expect(legacy.sent).toEqual([]);
    expect(idle.sent).toEqual([]);
    const ordinary = WsServerEventSchema.parse({ type: 'graph.patched', taskId: 'a', graphId: 'graph-a', timestamp: 100 });
    f.hub.emit(ordinary);
    expect(legacy.sent).toEqual([ordinary]);
    expect(a.sent.at(-1)).toEqual(ordinary);
    a.subscribe(null, 'unsub');
    f.graphs.saveGraph(graph('a', 720));
    expect(controlFrames(a)).toHaveLength(2);
    expect(controlFrames(b)).toHaveLength(1);
  });

  it('publishes the actual immutable commit before a later task summary write fails, without falsely succeeding', async () => {
    const f = fixture();
    f.seed('a');
    const peer = f.connect();
    peer.subscribe('a', 'open');
    let whenDelivered: SqliteGraphSnapshot | undefined;
    peer.onSent = frame => {
      if (GraphSubscriptionFrameSchema.safeParse(frame).data?.type === 'graph.version.changed') {
        expect(f.db.isTransaction).toBe(false);
        whenDelivered = f.reader.getGraphSnapshot('a');
      }
    };
    const initial = await f.snapshot('a');
    const oldRoute = await f.app.request('/api/tasks/a');
    const oldDetail = await oldRoute.json();
    expect(TaskDetailResponseSchema.parse(oldDetail).graph?.nodes[0]?.groupSize?.width).toBe(460);
    expect(oldDetail).not.toHaveProperty('revision');
    expect(oldDetail).not.toHaveProperty('graph.revision');
    vi.spyOn(f.tasks, 'save').mockImplementationOnce(() => { throw new Error('Synthetic task summary failure'); });
    const response = await f.patch('a/nodes/group', { groupSize: { width: 720, height: 420 } });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Synthetic task summary failure' });
    const updated = await f.snapshot('a');
    expect(updated.graph?.nodes[0]?.groupSize?.width).toBe(720);
    expect(updated.revision).toBe(initial.revision + 1);
    expect(whenDelivered).toMatchObject(updated);
    expect(peer.sent.slice(1)).toEqual([
      { type: 'graph.version.changed', taskId: 'a', revision: updated.revision, generation: updated.generation },
    ]);
  });

  it('position-only writes publish without a graph payload; identical, empty and rolled-back writes stay quiet', async () => {
    const f = fixture();
    f.seed('a');
    const peer = f.connect();
    peer.subscribe('a', 'positions');
    const positioned = [{ nodeId: 'group', x: 19, y: 26, userPositioned: false }];
    expect((await f.patch('a/graph/positions', { positions: positioned })).status).toBe(200);
    const updated = await f.snapshot('a');
    expect(updated.graph?.nodes[0]).toMatchObject({ position: { x: 19, y: 26 }, userPositioned: false });
    expect(peer.sent.slice(1)).toEqual([
      { type: 'graph.version.changed', taskId: 'a', revision: 2, generation: 1 },
    ]);
    expect((await f.patch('a/graph/positions', { positions: positioned })).status).toBe(200);
    expect(f.graphs.updateNodePositions(graph('a'), [], 100)?.changed).toBe(false);
    f.graphs.saveGraph(updated.graph!);
    f.db.exec("CREATE TEMP TRIGGER bridge_abort BEFORE UPDATE ON graph_watermarks BEGIN SELECT RAISE(ABORT, 'Synthetic rollback'); END");
    const failed = await f.patch('a/graph/positions', { positions: [{ nodeId: 'group', x: 99, y: 99 }] });
    expect(failed.status).toBe(500);
    expect(await f.snapshot('a')).toEqual(updated);
    expect(peer.sent).toHaveLength(2);
  });

  it('keeps version and graph together through HTTP interleaving on two real connections', async () => {
    const f = fixture();
    f.seed('a');
    const client = f.connect();
    client.subscribe('a', 'open');
    const before = await f.snapshot('a');
    let cut = false;
    const seam = {
      get isTransaction() { return f.viewer.isTransaction; },
      exec: f.viewer.exec.bind(f.viewer),
      prepare(sql: string) {
        const statement = f.viewer.prepare(sql);
        if (sql !== 'SELECT * FROM graphs WHERE task_id = ?') return statement;
        return { get(id: string) {
          const row = statement.get(id);
          if (!cut) {
            cut = true;
            expect(f.viewer.isTransaction).toBe(true);
            f.graphs.saveGraph(graph('a', 900, 'New graph', 'new-edge'));
          }
          return row;
        } };
      },
    } as unknown as DatabaseSync;
    f.useSnapshotReader(id => new SqliteGraphRepository(seam).getGraphSnapshot(id));
    expect(await f.snapshot('a')).toEqual(before);
    const after = await f.snapshot('a');
    expect(after).toMatchObject({ revision: 2, generation: 1, graph: { title: 'New graph', edges: [{ id: 'new-edge' }] } });
    expect(after.graph?.nodes[0]?.groupSize?.width).toBe(900);
    expect(client.sent.at(-1)).toEqual({ type: 'graph.version.changed', taskId: 'a', revision: 2, generation: 1 });
  });

  it('reads a verified empty task but not a deleted task; one retirement signal and a higher generation on same-ID recreation', async () => {
    const f = fixture();
    f.tasks.save(task('empty'));
    expect(await f.snapshot('empty')).toEqual({ graph: null, revision: 0, generation: 0 });
    f.seed('a');
    const client = f.connect();
    client.subscribe('a', 'delete-sequence');
    expect((await f.app.request('/api/tasks/a', { method: 'DELETE' })).status).toBe(200);
    const absent = await f.app.request('/api/tasks/a/graph-snapshot');
    expect(absent.status).toBe(404);
    expect(await absent.json()).toEqual({ error: 'Task not found' });
    expect(client.sent.slice(1)).toEqual([{ type: 'graph.version.changed', taskId: 'a', revision: 2, generation: 1 }]);
    f.tasks.save(task('a'));
    expect(await f.snapshot('a')).toEqual({ graph: null, revision: 2, generation: 1 });
    f.graphs.saveGraph(graph('a', 900));
    expect(await f.snapshot('a')).toMatchObject({ revision: 3, generation: 2, graph: { id: 'graph-a' } });
    expect(f.tasks.delete('a')).toBe(true); // direct cascade instead of TaskService order
    expect(client.sent.slice(1)).toEqual([
      { type: 'graph.version.changed', taskId: 'a', revision: 2, generation: 1 },
      { type: 'graph.version.changed', taskId: 'a', revision: 3, generation: 2 },
      { type: 'graph.version.changed', taskId: 'a', revision: 4, generation: 2 },
    ]);
  });

  it('a lost subscriber does not receive/replay notifications; same-task READY then read catches up', async () => {
    const f = fixture();
    f.seed('a');
    const old = f.connect();
    old.subscribe('a', 'old');
    expect(await f.snapshot('a')).toMatchObject({ revision: 1 });
    old.terminate();
    f.graphs.saveGraph(graph('a', 900));
    const next = f.connect();
    next.subscribe('a', 'after-connection');
    expect(old.sent).toHaveLength(1);
    expect(next.sent).toEqual([{ type: 'task.subscription.ready', taskId: 'a', requestId: 'after-connection' }]);
    const latest = await f.snapshot('a');
    expect(latest.revision).toBe(2);
    expect(latest.graph?.nodes[0]?.groupSize?.width).toBe(900);
  });

  it('one failed delivery does not affect committed state or other opted-in peers', async () => {
    const f = fixture();
    f.seed('a');
    const losing = f.connect(), receiving = f.connect();
    losing.subscribe('a', 'losing');
    receiving.subscribe('a', 'receiving');
    losing.failSend = true;
    f.graphs.saveGraph(graph('a', 720));
    expect(receiving.sent).toEqual([
      { type: 'task.subscription.ready', taskId: 'a', requestId: 'receiving' },
      { type: 'graph.version.changed', taskId: 'a', revision: 2, generation: 1 },
    ]);
    expect(losing.sent).toHaveLength(1);
    expect(await f.snapshot('a')).toMatchObject({ revision: 2 });
  });
});
