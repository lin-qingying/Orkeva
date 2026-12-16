import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileNodeContext, type GraphRepository } from '@orkeva/core';
import { AppSettingsSchema, GraphSchema, ProjectSchema, TaskSummarySchema, type Graph } from '@orkeva/shared';
import type { WaveScheduler } from '../engine/wave-scheduler.js';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { createTaskRoutes } from '../routes/tasks.js';
import type { ChatOrchestratorService } from '../services/chat-orchestrator.js';
import { GraphService } from '../services/graph-service.js';
import type { TaskService } from '../services/task-service.js';

const taskA = 'task-a';
const taskB = 'task-b';
const graphA = 'graph-a';
const graphB = 'graph-b';
const cleanups: Array<() => void> = [];
afterEach(() => { for (const close of cleanups.splice(0).reverse()) close(); });

function makeGraph(taskId: string, graphId: string, repoPath: string, createdAt = 4): Graph {
  return GraphSchema.parse({
    id: graphId, taskId, repoPath, title: 'Fixture', rootGoal: 'Preserve engine state',
    status: 'paused', createdAt, updatedAt: createdAt + 1, planningError: 'Earlier fixture diagnostic',
    nodes: [
      { id: 'n1', position: { x: 10, y: 20 }, userPositioned: false, latestRunId: 'out-' + graphId },
      { id: 'n2', position: { x: 20, y: 40 }, userPositioned: true },
      { id: 'n3', position: { x: 30, y: 60 } },
    ].map(node => ({
      ...node, type: 'explore', nodeKind: 'process', title: 'Fixture card', prompt: 'Original engine input', status: 'completed',
    })),
    edges: [{ id: 'edge', source: 'n1', target: 'n2', preview: 'Original preview' }],
  });
}

function withoutLayout(graph: Graph) {
  const { updatedAt: _t, nodes, ...rest } = graph;
  return {
    ...rest,
    nodes: nodes.map(({ position: _p, userPositioned: _u, ...node }) => node),
  };
}

function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-layout-txn-')));
  cleanups.push(() => fs.rmSync(base, { recursive: true, force: true }));
  const repoPath = path.join(base, 'fixture');
  fs.mkdirSync(repoPath);
  vi.stubEnv('ORKEVA_DATA_DIR', path.join(base, 'sqlite'));
  const { db, dbPath } = openSqliteDatabase();
  vi.unstubAllEnvs();
  let closed = false;
  const close = () => { if (!closed) { closed = true; db.close(); } };
  cleanups.push(close);
  const graphs = new SqliteGraphRepository(db);
  const projects = new SqliteProjectRepository(db);
  const tasks = new SqliteTaskRepository(db);
  projects.save(ProjectSchema.parse({ id: 'project', name: 'Fixture', repoPath, createdAt: 1, updatedAt: 2 }));
  for (const [taskId, graphId] of [[taskA, graphA], [taskB, graphB]] as const) {
    tasks.save(TaskSummarySchema.parse({
      id: taskId, projectId: 'project', title: 'Fixture task', status: 'paused', hasGraph: true,
      nodeCount: 3, createdAt: 1, updatedAt: 2,
    }));
    tasks.appendMessage({
      id: 'chat-' + taskId, taskId, role: 'user', content: 'Fixture only', attachments: [],
      toolSteps: [], actionCards: [], eventKind: 'message', createdAt: 3,
    });
    const graph = makeGraph(taskId, graphId, repoPath);
    graphs.saveGraph(graph);
    graphs.saveRun(graphId, {
      id: 'out-' + graphId, nodeId: 'n1', status: 'completed', compiledContext: compileNodeContext(graph, 'n1'),
      steps: [], output: 'Recorded fixture run', startedAt: 1, endedAt: 2,
      usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
    });
  }
  const emit = vi.fn();
  const createService = (repo: GraphRepository = graphs) =>
    new GraphService(repo, tasks, { emit }, {} as WaveScheduler, () => AppSettingsSchema.parse({}));
  const service = createService();
  const middleware = createTaskRoutes({} as TaskService, {} as ChatOrchestratorService, service);
  const app = new Hono().route('/api/tasks', middleware);
  app.onError((err, c) => c.json({ error: err.message }, 500));
  const request = (positions: readonly { nodeId: string; x: number; y: number; userPositioned?: boolean }[]) =>
    app.request('/api/tasks/' + taskA + '/graph/positions', {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ positions }),
    });
  db.exec('CREATE TEMP TABLE position_writes(kind TEXT, name TEXT, id TEXT)');
  for (const table of ['graphs', 'nodes', 'edges', 'runs', 'tasks', 'chat_messages', 'projects']) {
    for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
      db.exec(
        'CREATE TEMP TRIGGER position_' + table + '_' + op + ' AFTER ' + op + ' ON main.' + table +
        " BEGIN INSERT INTO position_writes VALUES ('" + op + "', '" + table + "', " +
        (op === 'DELETE' ? 'old.id' : 'new.id') + '); END;',
      );
    }
  }
  return {
    db, dbPath, close, graphs, tasks, service, createService, request, emit, repoPath,
    writes: () => db.prepare('SELECT kind,name,id FROM temp.position_writes ORDER BY rowid').all(),
    resetWrites: () => db.exec('DELETE FROM temp.position_writes'),
    readA: () => graphs.getByTaskId(taskA)!,
    flagType: (id: string) => (db.prepare(
      "SELECT json_type(data_json, '$.userPositioned') AS flag FROM nodes WHERE graph_id=? AND id=?",
    ).get(graphA, id) as { flag: string | null }).flag,
  };
}

describe('SQLite layout-only persistence', () => {
  it('writes exactly the changed nodes and the graph timestamp through the canvas route', async () => {
    const f = fixture();
    const before = f.readA();
    const otherGraph = f.graphs.getByTaskId(taskB);
    const historicRuns = f.graphs.listRuns(graphA);
    const task = f.tasks.getById(taskA);
    const response = await f.request([
      { nodeId: 'n1', x: 100, y: 200, userPositioned: true },
      { nodeId: 'n1', x: 21.6, y: -14.8 },
      { nodeId: 'n2', x: 2.4, y: 3.9, userPositioned: false },
      { nodeId: 'unknown', x: 9, y: 9 },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(f.writes()).toEqual([
      { kind: 'UPDATE', name: 'nodes', id: 'n1' },
      { kind: 'UPDATE', name: 'nodes', id: 'n2' },
      { kind: 'UPDATE', name: 'graphs', id: graphA },
    ]);
    const after = f.readA();
    expect(after.nodes[0]).toMatchObject({ position: { x: 22, y: -15 }, userPositioned: true });
    expect(after.nodes[1]).toMatchObject({ position: { x: 2, y: 4 }, userPositioned: false });
    expect(after.nodes[2]).toEqual(before.nodes[2]);
    expect(f.flagType('n1')).toBe('true');
    expect(f.flagType('n2')).toBe('false');
    expect(f.flagType('n3')).toBeNull();
    expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(withoutLayout(after)).toEqual(withoutLayout(before));
    expect(f.service.getGraph(taskA)).toEqual(after);
    expect(f.graphs.getByTaskId(taskB)).toEqual(otherGraph);
    expect(f.tasks.getById(taskA)).toEqual(task);
    expect(f.graphs.listRuns(graphA)).toEqual(historicRuns);
    expect(f.emit).not.toHaveBeenCalled();

    f.close();
    const reopened = new DatabaseSync(f.dbPath);
    try {
      const fresh = new SqliteGraphRepository(reopened);
      expect(fresh.getByTaskId(taskA)).toEqual(after);
      expect(fresh.getByTaskId(taskB)).toEqual(otherGraph);
      expect(fresh.listRuns(graphA)).toEqual(historicRuns);
    } finally {
      reopened.close();
    }
  });

  it('leaves rows and timestamps untouched after duplicate coordinates, rounding no-ops or unknown IDs', async () => {
    const f = fixture();
    const initial = f.readA();
    for (const positions of [
      [{ nodeId: 'n1', x: 100, y: 200, userPositioned: false }, { nodeId: 'n1', x: 9.6, y: 20.4 }],
      [{ nodeId: 'n2', x: 20, y: 40 }],
      [{ nodeId: 'missing', x: 1, y: 2, userPositioned: true }],
      [],
    ]) {
      expect((await f.request(positions)).status).toBe(200);
      expect(f.writes()).toEqual([]);
      expect(f.readA()).toEqual(initial);
    }
  });

  it('preserves the current on-disk non-position fields and optional flag despite stale cached layout', async () => {
    const f = fixture();
    const cached = f.service.getGraph(taskA)!;
    const priorGraph = f.graphs.getByTaskId(taskB);
    const another = new DatabaseSync(f.dbPath);
    try {
      another.prepare(
        "UPDATE nodes SET data_json=json_set(data_json, '$.prompt', ?, '$.position.x', ?, '$.userPositioned', json('true')) WHERE graph_id=? AND id=?",
      ).run('Newer fixture instruction', 543, graphA, 'n1');
    } finally {
      another.close();
    }
    expect(cached.nodes[0]?.position.x).toBe(10);
    // Request the original cached coordinates, which no longer match the current row.
    expect((await f.request([{ nodeId: 'n1', x: 10, y: 20 }])).status).toBe(200);
    expect(f.readA().nodes[0]).toMatchObject({
      prompt: 'Newer fixture instruction', position: { x: 10, y: 20 }, userPositioned: true,
    });
    expect(cached.nodes[0]?.userPositioned).toBe(true);
    expect(f.flagType('n1')).toBe('true');
    expect(f.graphs.getByTaskId(taskB)).toEqual(priorGraph);
    expect(f.writes()).toEqual([
      { kind: 'UPDATE', name: 'nodes', id: 'n1' }, { kind: 'UPDATE', name: 'graphs', id: graphA },
    ]);
  });

  it.each(['different graph ID', 'recreated graph ID'] as const)('does not update or resurrect an old cached graph after %s', async (how) => {
    const f = fixture();
    const cached = f.service.getGraph(taskA)!;
    f.graphs.deleteByTaskId(taskA);
    const id = how === 'different graph ID' ? 'fresh-graph' : graphA;
    const newGraph = makeGraph(taskA, id, f.repoPath, 90);
    newGraph.nodes[0]!.position.x = 1234;
    f.graphs.saveGraph(newGraph);
    f.resetWrites();
    expect((await f.request([{ nodeId: 'n1', x: 99, y: 99 }])).status).toBe(200);
    expect(f.writes()).toEqual([]);
    expect(f.readA().nodes[0]?.position.x).toBe(1234);
    expect(f.readA().id).toBe(id);
    expect(cached.nodes[0]?.position.x).toBe(10);
    expect(f.service.getGraph(taskA)).toEqual(f.readA());
  });

  it('never reinserts a node removed after caching or moves a same-id node in a different graph', async () => {
    const f = fixture();
    const cached = f.service.getGraph(taskA)!;
    const otherGraph = f.graphs.getByTaskId(taskB);
    f.db.prepare('DELETE FROM nodes WHERE graph_id=? AND id=?').run(graphA, 'n3');
    f.resetWrites();
    expect((await f.request([
      { nodeId: 'n3', x: 45, y: 61 },
      { nodeId: 'n1', x: 60, y: 70 },
    ])).status).toBe(200);
    expect(f.readA().nodes.some(node => node.id === 'n3')).toBe(false);
    expect(f.readA().nodes[0]?.position).toEqual({ x: 60, y: 70 });
    expect(f.graphs.getByTaskId(taskB)).toEqual(otherGraph);
    expect(cached.nodes.find(node => node.id === 'n3')?.position).toEqual({ x: 30, y: 60 });
    expect(f.service.getGraph(taskA)).toEqual(f.readA());
    expect(f.writes()).toEqual([
      { kind: 'UPDATE', name: 'nodes', id: 'n1' }, { kind: 'UPDATE', name: 'graphs', id: graphA },
    ]);
  });

  it.each(['node', 'graph'] as const)('rolls back SQLite writes and publishes no cache change when the %s trigger aborts', async (where) => {
    const f = fixture();
    const cached = f.service.getGraph(taskA)!;
    const before = structuredClone(cached);
    const rule = where === 'node' ? " ON main.nodes WHEN old.id = 'n2' " : ' ON main.graphs ';
    f.db.exec(
      'CREATE TEMP TRIGGER position_fail BEFORE UPDATE' + rule +
      "BEGIN SELECT RAISE(ABORT, 'Fixture transaction failed'); END;",
    );
    const plan = [{ nodeId: 'n1', x: 1, y: 2 }, { nodeId: 'n2', x: 3, y: 4, userPositioned: false }];
    const failed = await f.request(plan);
    expect(failed.status).toBe(500);
    expect(await failed.text()).toContain('Fixture transaction failed');
    expect(f.writes()).toEqual([]);
    expect(f.readA()).toEqual(before);
    expect(f.db.isTransaction).toBe(false);
    const independentReader = new DatabaseSync(f.dbPath);
    try {
      expect(new SqliteGraphRepository(independentReader).getByTaskId(taskA)).toEqual(before);
    } finally {
      independentReader.close();
    }
    expect(cached).toEqual(before);
    expect(f.service.getGraph(taskA)).toBe(cached);
    f.db.exec('DROP TRIGGER position_fail');
    expect((await f.request(plan)).status).toBe(200);
    expect(f.writes()).toHaveLength(3);
    expect(cached.nodes[0]?.position).toEqual({ x: 1, y: 2 });
  });

  it('leaves the cache unchanged when another SQLite connection owns the write lock', async () => {
    const f = fixture();
    const cached = f.service.getGraph(taskA)!;
    const before = structuredClone(cached);
    const writer = new DatabaseSync(f.dbPath);
    f.db.exec('PRAGMA busy_timeout = 0');
    writer.exec('BEGIN IMMEDIATE');
    try {
      const failed = await f.request([{ nodeId: 'n1', x: 1, y: 2 }]);
      expect(failed.status).toBe(500);
      expect(await failed.text()).toMatch(/locked|busy/i);
      expect(f.db.isTransaction).toBe(false);
      expect(cached).toEqual(before);
      expect(new SqliteGraphRepository(writer).getByTaskId(taskA)).toEqual(before);
      expect(f.writes()).toEqual([]);
    } finally {
      writer.exec('ROLLBACK');
      writer.close();
    }
    expect((await f.request([{ nodeId: 'n1', x: 1, y: 2 }])).status).toBe(200);
    expect(f.writes()).toHaveLength(2);
  });

  it('keeps legacy repository doubles usable and stages layout before committing the cache', () => {
    const f = fixture();
    const legacy = f.readA();
    const original = structuredClone(legacy);
    const saveGraph = vi.fn<GraphRepository['saveGraph']>();
    const fallback: GraphRepository = {
      saveGraph, getByTaskId: () => legacy,
      listRuns: () => ({}), saveRun: vi.fn(), deleteByTaskId: vi.fn(),
    };
    const service = f.createService(fallback);
    saveGraph.mockImplementationOnce(candidate => {
      expect(legacy).toEqual(original);
      expect(candidate.nodes[0]).toMatchObject({ position: { x: 5, y: 7 }, userPositioned: true });
      throw Error('Failed fixture storage');
    });
    const positions = [
      { nodeId: 'n1', x: 55, y: 90, userPositioned: true },
      { nodeId: 'n1', x: 4.6, y: 6.7 },
    ];
    expect(() => service.updateNodePositions(taskA, positions)).toThrow('Failed fixture storage');
    expect(legacy).toEqual(original);
    expect(service.updateNodePositions(taskA, positions)).toBe(true);
    expect(legacy.nodes[0]).toMatchObject({ position: { x: 5, y: 7 }, userPositioned: true });
    expect(service.updateNodePositions(taskA, positions)).toBe(false);
    expect(saveGraph).toHaveBeenCalledTimes(2);
  });
});
