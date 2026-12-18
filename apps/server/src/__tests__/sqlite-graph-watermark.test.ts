import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compileNodeContext } from '@orkeva/core';
import { GraphSchema, TaskSummarySchema, type Graph } from '@orkeva/shared';
import { SqliteGraphRepository } from '../infrastructure/db/graph-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';

const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

function storage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-graph-watermark-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const connect = () => {
    vi.stubEnv('ORKEVA_DATA_DIR', dir);
    try {
      const { db } = openSqliteDatabase();
      let closed = false;
      const close = () => {
        if (!closed) {
          closed = true;
          db.close();
        }
      };
      cleanups.push(close);
      return { db, close, graphs: new SqliteGraphRepository(db), tasks: new SqliteTaskRepository(db) };
    } finally {
      vi.unstubAllEnvs();
    }
  };
  return { ...connect(), connect };
}

function task(id: string) {
  return TaskSummarySchema.parse({
    id, projectId: null, title: 'Fixture', status: 'idle', createdAt: 10, updatedAt: 10,
  });
}

function graph(id: string, x = 460, title = 'Old title', status: Graph['nodes'][number]['status'] = 'pending') {
  return GraphSchema.parse({
    id: 'graph_' + id, taskId: id, repoPath: '/synthetic', title, rootGoal: 'Fixture',
    status: 'idle', createdAt: 100, updatedAt: 100,
    nodes: ['n1', 'n2'].map((nodeId, i) => ({
      id: nodeId, position: { x: i === 0 ? x : 70, y: 300 }, userPositioned: true,
      type: 'explore', nodeKind: 'process', title: 'Fixture', prompt: 'Fixture', status,
    })),
    edges: [
      { id: 'z-edge', source: 'n1', target: 'n2' },
      { id: 'a-edge', source: 'n2', target: 'n1' },
    ],
  });
}

function saveRun(f: ReturnType<typeof storage>, g: Graph, status: 'running' | 'completed' = 'completed') {
  const id = 'run-' + g.taskId;
  f.graphs.saveRun(g.id, {
    id, nodeId: 'n1', status, compiledContext: compileNodeContext(g, 'n1'),
    steps: [], output: 'Synthetic output',
    startedAt: 100, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
  });
  return id;
}

describe('SQLite-only persisted graph snapshots', () => {
  it('advances for equal-time durable mutations, not for identical saves or an edge reorder', () => {
    const f = storage();
    f.tasks.save(task('a'));
    expect(f.graphs.getGraphSnapshot('a')).toEqual({ taskExists: true, graph: null, revision: 0, generation: 0 });
    const first = graph('a');
    f.graphs.saveGraph(first);
    const before = f.graphs.getGraphSnapshot('a');
    expect(before).toMatchObject({ revision: 1, generation: 1 });
    expect(before.graph?.edges.map(edge => edge.id)).toEqual(['a-edge', 'z-edge']);
    const reorder = { ...first, edges: [...first.edges].reverse() };
    f.graphs.saveGraph(reorder);
    expect(f.graphs.getGraphSnapshot('a')).toEqual(before);
    f.graphs.saveGraph(graph('a', 720, 'New title'));
    const after = f.graphs.getGraphSnapshot('a');
    expect(after).toMatchObject({ revision: 2, generation: 1, graph: { title: 'New title', updatedAt: 100 } });
    expect(after.graph?.nodes[0]?.position.x).toBe(720);
    expect(f.graphs.getByTaskId('a')).not.toHaveProperty('revision');
    expect(f.graphs.getByTaskId('a')).not.toHaveProperty('generation');
    expect(f.tasks.getById('a')).not.toHaveProperty('revision');
  });

  it('ticks once for a position batch and not for no-op/empty/missing/wrong-incarnation updates', () => {
    const f = storage(), initial = graph('a');
    f.tasks.save(task('a'));
    f.graphs.saveGraph(initial);
    const before = f.graphs.getGraphSnapshot('a');
    const noOp = f.graphs.updateNodePositions(initial, [
      { nodeId: 'n1', x: 460, y: 300, userPositioned: true }, { nodeId: 'missing', x: 3, y: 5 },
    ], 90);
    expect(noOp?.changed).toBe(false);
    expect(f.graphs.updateNodePositions(initial, [], 90)?.changed).toBe(false);
    expect(f.graphs.updateNodePositions({ ...initial, createdAt: 99 }, [{ nodeId: 'n1', x: 2, y: 3 }], 90)).toBeNull();
    expect(f.graphs.getGraphSnapshot('a')).toEqual(before);
    const updated = f.graphs.updateNodePositions(initial, [
      { nodeId: 'n1', x: 460, y: 300, userPositioned: false }, { nodeId: 'n2', x: 71, y: 299 },
    ], 90);
    expect(updated).toMatchObject({ changed: true, updatedAt: 100 });
    const snapshot = f.graphs.getGraphSnapshot('a');
    expect(snapshot).toMatchObject({ revision: 2, generation: 1 });
    expect(snapshot.graph?.nodes.map(n => [n.position.x, n.position.y, n.userPositioned])).toEqual([
      [460, 300, false], [71, 299, true],
    ]);
  });

  it('rolls back whole graph writes and coordinate batches when the watermark write fails', () => {
    const f = storage(), initial = graph('a');
    f.tasks.save(task('a'));
    f.graphs.saveGraph(initial);
    const before = f.graphs.getGraphSnapshot('a');
    f.db.exec("CREATE TEMP TRIGGER bad_watermark BEFORE UPDATE ON graph_watermarks BEGIN SELECT RAISE(ABORT, 'fixture watermark failure'); END");
    expect(() => f.graphs.saveGraph(graph('a', 720, 'changed'))).toThrow('fixture watermark failure');
    expect(f.graphs.getGraphSnapshot('a')).toEqual(before);
    expect(() => f.graphs.updateNodePositions(initial, [{ nodeId: 'n1', x: 900, y: 400 }], 95))
      .toThrow('fixture watermark failure');
    expect(f.graphs.getGraphSnapshot('a')).toEqual(before);
    expect(f.db.isTransaction).toBe(false);
  });

  it.each(['direct-cascade', 'graph-then-task'] as const)('retains one retirement watermark via %s and recreates at a higher generation', route => {
    const f = storage(), initial = graph('a');
    f.tasks.save(task('a'));
    f.graphs.saveGraph(initial);
    saveRun(f, initial);
    if (route === 'graph-then-task') {
      f.graphs.deleteByTaskId('a');
      expect(f.graphs.getGraphSnapshot('a')).toEqual({ taskExists: true, graph: null, revision: 2, generation: 1 });
      f.graphs.deleteByTaskId('a');
      expect(f.graphs.getGraphSnapshot('a').revision).toBe(2);
    }
    expect(f.tasks.delete('a')).toBe(true);
    expect(f.graphs.getGraphSnapshot('a')).toEqual({ taskExists: false, graph: null, revision: 2, generation: 1 });
    expect(f.graphs.getByTaskId('a')).toBeNull();
    expect(f.tasks.delete('a')).toBe(false);
    expect(f.graphs.listRuns(initial.id)).toEqual({});
    f.close();
    const fresh = f.connect();
    expect(fresh.graphs.getGraphSnapshot('a')).toEqual({ taskExists: false, graph: null, revision: 2, generation: 1 });
    fresh.tasks.save(task('a'));
    expect(fresh.graphs.getGraphSnapshot('a')).toEqual({ taskExists: true, graph: null, revision: 2, generation: 1 });
    fresh.graphs.saveGraph({ ...initial, title: 'Recreated' });
    expect(fresh.graphs.getGraphSnapshot('a')).toMatchObject({
      taskExists: true, revision: 3, generation: 2, graph: { id: initial.id, createdAt: initial.createdAt, title: 'Recreated' },
    });
  });

  it('rolls back both deletion routes if their watermark write fails', () => {
    const f = storage(), initial = graph('a');
    f.tasks.save(task('a'));
    f.graphs.saveGraph(initial);
    const run = saveRun(f, initial);
    const before = f.graphs.getGraphSnapshot('a');
    f.db.exec("CREATE TEMP TRIGGER bad_watermark BEFORE UPDATE ON graph_watermarks BEGIN SELECT RAISE(ABORT, 'fixture watermark failure'); END");
    expect(() => f.graphs.deleteByTaskId('a')).toThrow('fixture watermark failure');
    expect(() => f.tasks.delete('a')).toThrow('fixture watermark failure');
    expect(f.graphs.getGraphSnapshot('a')).toEqual(before);
    expect(f.graphs.listRuns(initial.id)).toHaveProperty(run);
  });

  it('does not version task archive/title/pins/chat edits or run-only writes', () => {
    const f = storage(), initial = graph('a');
    f.tasks.save(task('a'));
    f.graphs.saveGraph(initial);
    const before = f.graphs.getGraphSnapshot('a');
    f.tasks.save({ ...task('a'), title: 'New task title', archived: true, pinned: true, updatedAt: 150 });
    expect(f.tasks.getById('a')).toMatchObject({ archived: true, pinned: true });
    f.tasks.appendMessage({
      id: 'chat-fixture', taskId: 'a', role: 'user', content: 'Synthetic only', attachments: [],
      toolSteps: [], actionCards: [], eventKind: 'message', createdAt: 101,
    });
    saveRun(f, initial);
    expect(f.graphs.getGraphSnapshot('a')).toEqual(before);
    f.tasks.save(task('a'));
    expect(f.tasks.getById('a')?.archived).toBe(false);
    expect(f.graphs.getGraphSnapshot('a')).toEqual(before);
  });

  it('ticks once per affected graph in startup recovery, including node-only but not run-only', () => {
    const f = storage();
    for (const id of ['node-only', 'both', 'run-only']) f.tasks.save(task(id));
    f.graphs.saveGraph(graph('node-only', 460, 'Idle graph', 'running'));
    f.graphs.saveGraph({ ...graph('both', 460, 'Running graph', 'waiting_guard'), status: 'running' });
    const runGraph = graph('run-only');
    f.graphs.saveGraph(runGraph);
    const id = saveRun(f, runGraph, 'running');
    expect(f.graphs.recoverInterruptedGraphs()).toBe(5); // 4 nodes and 1 graph
    const nodeOnly = f.graphs.getGraphSnapshot('node-only');
    expect(nodeOnly).toMatchObject({ revision: 2, generation: 1, graph: { status: 'idle', updatedAt: 100 } });
    expect(nodeOnly.graph?.nodes.map(n => n.status)).toEqual(['stale', 'stale']);
    expect(f.graphs.getGraphSnapshot('both')).toMatchObject({ revision: 2, generation: 1, graph: { status: 'paused' } });
    expect(f.graphs.getGraphSnapshot('run-only')).toMatchObject({ revision: 1, generation: 1 });
    expect(f.graphs.listRuns(runGraph.id)[id]?.status).toBe('stale');
    expect(f.graphs.recoverInterruptedGraphs()).toBe(0);
    expect(f.graphs.getGraphSnapshot('node-only')).toEqual(nodeOnly);
  });

  it('propagates a recovery watermark failure and rolls back every updated graph and node', () => {
    const f = storage();
    for (const id of ['a', 'b']) {
      f.tasks.save(task(id));
      f.graphs.saveGraph(graph(id, 460, id, 'running'));
    }
    const earlier = ['a', 'b'].map(id => f.graphs.getGraphSnapshot(id));
    f.db.exec("CREATE TEMP TRIGGER bad_watermark BEFORE UPDATE ON graph_watermarks WHEN old.task_id='b' BEGIN SELECT RAISE(ABORT, 'fixture watermark failure'); END");
    expect(() => f.graphs.recoverInterruptedGraphs()).toThrow('fixture watermark failure');
    expect(['a', 'b'].map(id => f.graphs.getGraphSnapshot(id))).toEqual(earlier);
    expect(f.db.isTransaction).toBe(false);
  });

  it('backfills the prior schema on a synthetic old DB without rewriting tasks, graphs, nodes, edges or runs', () => {
    const f = storage(), initial = graph('old');
    f.tasks.save({ ...task('old'), archived: true });
    f.tasks.save(task('empty'));
    f.graphs.saveGraph(initial);
    saveRun(f, initial);
    const tables = ['tasks', 'graphs', 'nodes', 'edges', 'runs'];
    const state = (db: DatabaseSync) => tables.map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all());
    const originals = state(f.db);
    // Match the immediate predecessor's schema by removing only the new, auxiliary table.
    f.db.exec('DROP TABLE graph_watermarks');
    f.close();
    const migrated = f.connect();
    expect(state(migrated.db)).toEqual(originals);
    expect(migrated.graphs.getGraphSnapshot('old')).toMatchObject({ taskExists: true, revision: 0, generation: 1 });
    expect(migrated.graphs.getGraphSnapshot('empty')).toEqual({ taskExists: true, graph: null, revision: 0, generation: 0 });
    migrated.graphs.saveGraph(graph('old', 720));
    const after = migrated.graphs.getGraphSnapshot('old');
    expect(after).toMatchObject({ revision: 1, generation: 1 });
    migrated.close();
    expect(f.connect().graphs.getGraphSnapshot('old')).toEqual(after);
  });

  it('uses one read snapshot across concurrent mutation of graph metadata, nodes and edges', () => {
    const f = storage();
    f.tasks.save(task('a'));
    f.graphs.saveGraph(graph('a'));
    const before = f.graphs.getGraphSnapshot('a');
    const reader = f.connect();
    let interleaved = 0;
    const seam = {
      get isTransaction() { return reader.db.isTransaction; },
      exec: reader.db.exec.bind(reader.db),
      prepare(sql: string) {
        const statement = reader.db.prepare(sql);
        if (sql !== 'SELECT * FROM graphs WHERE task_id = ?') return statement;
        return {
          get(taskId: string) {
            const row = statement.get(taskId);
            expect(reader.db.isTransaction).toBe(true);
            interleaved++;
            const newer = graph('a', 900, 'New title');
            const [edge] = newer.edges;
            if (!edge) throw new Error('Missing fixture edge');
            f.graphs.saveGraph({ ...newer, edges: [{ ...edge, id: 'new-edge' }] });
            return row;
          },
        };
      },
    } as unknown as DatabaseSync;
    expect(new SqliteGraphRepository(seam).getGraphSnapshot('a')).toEqual(before);
    expect(interleaved).toBe(1);
    const after = reader.graphs.getGraphSnapshot('a');
    expect(after).toMatchObject({ revision: 2, generation: 1, graph: { title: 'New title', edges: [{ id: 'new-edge' }] } });
    expect(after.graph?.nodes[0]?.position.x).toBe(900);
  });
});
