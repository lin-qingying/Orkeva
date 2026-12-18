import type { DatabaseSync } from 'node:sqlite';
import type { GraphNodePositionPatch, GraphRepository } from '@orkeva/core';
import type { Graph, GraphEdge, GraphNode, GraphStatus, Run } from '@orkeva/shared';
import {
  advanceGraphWatermark,
  publishCommittedGraph,
  type GraphCommitListener,
  type GraphWatermark,
} from './sqlite.js';

interface GraphRow {
  id: string;
  task_id: string;
  title: string;
  repo_path: string;
  root_goal: string;
  status: GraphStatus;
  planning_error: string | null;
  planning_error_code: string | null;
  created_at: number;
  updated_at: number;
}

export interface SqliteGraphSnapshot {
  taskExists: boolean;
  graph: Graph | null;
  revision: number;
  generation: number;
}

export class SqliteGraphRepository implements GraphRepository {
  constructor(private readonly db: DatabaseSync, private readonly onCommit?: GraphCommitListener) {}

  public getByTaskId(taskId: string): Graph | null {
    const row = this.db
      .prepare('SELECT * FROM graphs WHERE task_id = ?')
      .get(taskId) as unknown as GraphRow | undefined;
    if (!row) return null;

    const nodeRows = this.db
      .prepare('SELECT data_json FROM nodes WHERE graph_id = ? ORDER BY sort_order ASC')
      .all(row.id) as unknown as Array<{ data_json: string }>;
    const edgeRows = this.db
      .prepare('SELECT data_json FROM edges WHERE graph_id = ?')
      .all(row.id) as unknown as Array<{ data_json: string }>;

    return {
      id: row.id,
      taskId: row.task_id,
      title: row.title,
      repoPath: row.repo_path,
      rootGoal: row.root_goal,
      status: row.status,
      planningError: row.planning_error ?? undefined,
      planningErrorCode: row.planning_error_code ?? undefined,
      nodes: nodeRows.map((r) => JSON.parse(r.data_json) as GraphNode),
      edges: edgeRows.map((r) => JSON.parse(r.data_json) as GraphEdge),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  /** The version and the persisted graph are read from a single SQLite snapshot. */
  public getGraphSnapshot(taskId: string): SqliteGraphSnapshot {
    this.db.exec('BEGIN');
    try {
      const taskExists = Boolean(this.db.prepare('SELECT 1 FROM tasks WHERE id = ?').get(taskId));
      const watermark = this.db.prepare(
        'SELECT revision, generation FROM graph_watermarks WHERE task_id = ?',
      ).get(taskId) as { revision: number; generation: number } | undefined;
      const graph = this.getByTaskId(taskId);
      // Edges are keyed by ID, not ordered; make the internal snapshot deterministic.
      graph?.edges.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
      const result = { taskExists, graph, revision: watermark?.revision ?? 0, generation: watermark?.generation ?? 0 };
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  public saveGraph(graph: Graph): void {
    let watermark: GraphWatermark | undefined;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT * FROM graphs WHERE task_id = ?')
        .get(graph.taskId) as unknown as GraphRow | undefined;
      const nodeJson = graph.nodes.map((node) => [node.id, JSON.stringify(node)] as const);
      const edgeJson = graph.edges.map((edge) => [edge.id, JSON.stringify(edge)] as const);
      let changed = !previous || previous.id !== graph.id || previous.title !== graph.title ||
        previous.repo_path !== graph.repoPath || previous.root_goal !== graph.rootGoal ||
        previous.status !== graph.status || previous.planning_error !== (graph.planningError ?? null) ||
        previous.planning_error_code !== (graph.planningErrorCode ?? null) || previous.updated_at !== graph.updatedAt;
      // Compare the exact stored JSON. A reorder of otherwise identical edges
      // is not a durable graph change; node order is part of the projection.
      if (!changed) {
        const nodes = this.db.prepare('SELECT id, data_json FROM nodes WHERE graph_id = ? ORDER BY sort_order ASC')
          .all(graph.id) as unknown as Array<{ id: string; data_json: string }>;
        const edges = this.db.prepare('SELECT id, data_json FROM edges WHERE graph_id = ?')
          .all(graph.id) as unknown as Array<{ id: string; data_json: string }>;
        const edgesById = new Map(edges.map((edge) => [edge.id, edge.data_json]));
        changed = nodes.length !== nodeJson.length || edgesById.size !== edgeJson.length ||
          nodeJson.some(([id, json], index) => nodes[index]?.id !== id || nodes[index]?.data_json !== json) ||
          edgeJson.some(([id, json]) => edgesById.get(id) !== json);
      }
      this.db
        .prepare(
          `INSERT INTO graphs (id, task_id, title, repo_path, root_goal, status, planning_error, planning_error_code, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(task_id) DO UPDATE SET
             id = excluded.id,
             title = excluded.title,
             repo_path = excluded.repo_path,
             root_goal = excluded.root_goal,
             status = excluded.status,
             planning_error = excluded.planning_error,
             planning_error_code = excluded.planning_error_code,
             updated_at = excluded.updated_at`,
        )
        .run(
          graph.id,
          graph.taskId,
          graph.title,
          graph.repoPath,
          graph.rootGoal,
          graph.status,
          graph.planningError ?? null,
          graph.planningErrorCode ?? null,
          graph.createdAt,
          graph.updatedAt,
        );

      this.db.prepare('DELETE FROM nodes WHERE graph_id = ?').run(graph.id);
      const insertNode = this.db.prepare(
        'INSERT INTO nodes (id, graph_id, sort_order, data_json) VALUES (?, ?, ?, ?)',
      );
      nodeJson.forEach(([id, json], idx) => {
        insertNode.run(id, graph.id, idx, json);
      });

      this.db.prepare('DELETE FROM edges WHERE graph_id = ?').run(graph.id);
      const insertEdge = this.db.prepare(
        'INSERT INTO edges (id, graph_id, data_json) VALUES (?, ?, ?)',
      );
      for (const [id, json] of edgeJson) {
        insertEdge.run(id, graph.id, json);
      }
      if (changed) watermark = advanceGraphWatermark(this.db, graph.taskId, !previous || previous.id !== graph.id);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    publishCommittedGraph(this.onCommit, watermark);
  }

  public updateNodePositions(
    graph: Pick<Graph, 'id' | 'taskId' | 'createdAt'>,
    positions: readonly GraphNodePositionPatch[],
    updatedAt: number,
  ): ReturnType<NonNullable<GraphRepository['updateNodePositions']>> {
    let watermark: GraphWatermark | undefined;
    let result: ReturnType<NonNullable<GraphRepository['updateNodePositions']>>;
    // Take the writer lock before comparing with the stored layout. A cached node may
    // belong to a replaced graph or have newer content written by another connection.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare(
        'SELECT updated_at FROM graphs WHERE id = ? AND task_id = ? AND created_at = ?',
      ).get(graph.id, graph.taskId, graph.createdAt) as { updated_at: number } | undefined;
      if (!row) {
        this.db.exec('COMMIT');
        return null;
      }
      const read = this.db.prepare(
        "SELECT json_extract(data_json, '$.position.x') AS x, " +
        "json_extract(data_json, '$.position.y') AS y, json_type(data_json, '$.userPositioned') AS manual " +
        'FROM nodes WHERE graph_id = ? AND id = ?',
      );
      const patch = this.db.prepare(
        'UPDATE nodes SET data_json = json_patch(data_json, ?) WHERE graph_id = ? AND id = ?',
      );
      const committed: GraphNodePositionPatch[] = [];
      let changed = false;
      for (const position of positions) {
        const { nodeId, x, y } = position;
        const current = read.get(graph.id, nodeId) as { x: number; y: number; manual: string | null } | undefined;
        if (!current) continue;
        const storedFlag = current.manual === 'true' ? true : current.manual === 'false' ? false : undefined;
        const userPositioned = position.userPositioned ?? storedFlag;
        committed.push({ nodeId, x, y, userPositioned });
        if (current.x === x && current.y === y && storedFlag === userPositioned) continue;
        const layout = { position: { x, y }, userPositioned: position.userPositioned };
        if (patch.run(JSON.stringify(layout), graph.id, nodeId).changes !== 1) {
          throw new Error('Could not save node position');
        }
        changed = true;
      }
      const timestamp = changed ? Math.max(updatedAt, row.updated_at) : row.updated_at;
      if (changed && this.db.prepare(
        'UPDATE graphs SET updated_at = ? WHERE id = ? AND task_id = ? AND created_at = ?',
      ).run(timestamp, graph.id, graph.taskId, graph.createdAt).changes !== 1) {
        throw new Error('Could not save graph layout timestamp');
      }
      if (changed) watermark = advanceGraphWatermark(this.db, graph.taskId);
      this.db.exec('COMMIT');
      result = { changed, positions: committed, updatedAt: timestamp };
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    }
    publishCommittedGraph(this.onCommit, watermark);
    return result;
  }

  public listRuns(graphId: string): Record<string, Run> {
    const rows = this.db
      .prepare('SELECT id, data_json FROM runs WHERE graph_id = ? ORDER BY started_at ASC')
      .all(graphId) as unknown as Array<{ id: string; data_json: string }>;
    const map: Record<string, Run> = {};
    for (const r of rows) {
      map[r.id] = JSON.parse(r.data_json) as Run;
    }
    return map;
  }

  public saveRun(graphId: string, run: Run): void {
    // Drafts can change; persist actual execution inputs once, even during a live run.
    this.db
      .prepare(
        `INSERT INTO runs (id, graph_id, node_id, data_json, started_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           data_json = CASE
             WHEN runs.id GLOB 'run_preview_*' THEN excluded.data_json
             ELSE json_set(excluded.data_json, '$.compiledContext', json_extract(runs.data_json, '$.compiledContext'))
           END
         WHERE runs.graph_id = excluded.graph_id AND runs.node_id = excluded.node_id
           AND (runs.id GLOB 'run_preview_*' OR json_extract(runs.data_json, '$.status') IN ('pending', 'running', 'waiting_guard'))`,
      )
      .run(run.id, graphId, run.nodeId, JSON.stringify(run), run.startedAt);
  }

  public deleteByTaskId(taskId: string): void {
    let watermark: GraphWatermark | undefined;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare('DELETE FROM graphs WHERE task_id = ?').run(taskId);
      if (Number(result.changes) > 0) watermark = advanceGraphWatermark(this.db, taskId);
      this.db.exec('COMMIT');
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    publishCommittedGraph(this.onCommit, watermark);
  }

  /**
   * Startup crash recovery: cleanly transitions any graphs, nodes, or runs left in
   * `running` / `planning` / `waiting_guard` from a prior terminated process so nothing
   * remains stuck spinning forever.
   */
  public recoverInterruptedGraphs(): number {
    const now = Date.now();
    let recoveredCount = 0;
    const watermarks: GraphWatermark[] = [];

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const changedTaskIds = new Set<string>();
      const stuckGraphs = this.db
        .prepare(`SELECT * FROM graphs WHERE status IN ('running', 'planning')`)
        .all() as unknown as GraphRow[];
      // 1. Recover any graphs stuck in running/planning
      for (const row of stuckGraphs) {
        const nextStatus: GraphStatus = row.status === 'planning' ? 'failed' : 'paused';
        const errText =
          row.status === 'planning'
            ? row.planning_error || '服务重启导致规划中断，请点击重试。'
            : row.planning_error;
        this.db
          .prepare(
            `UPDATE graphs SET status = ?, planning_error = ?, updated_at = ? WHERE id = ?`,
          )
          .run(nextStatus, errText ?? null, now, row.id);
        this.db
          .prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?`)
          .run(nextStatus, now, row.task_id);
        changedTaskIds.add(row.task_id);
        recoveredCount++;
      }

      // 2. Recover any tasks stuck in running/planning even without a graph row
      this.db
        .prepare(
          `UPDATE tasks SET status = 'paused', updated_at = ? WHERE status IN ('running', 'planning')`,
        )
        .run(now);

      // 3. Recover any nodes left in running / waiting_guard
      const allNodes = this.db
        .prepare('SELECT nodes.id, nodes.graph_id, nodes.data_json, graphs.task_id FROM nodes JOIN graphs ON graphs.id = nodes.graph_id')
        .all() as unknown as Array<{ id: string; graph_id: string; data_json: string; task_id: string }>;
      const updateNode = this.db.prepare(
        'UPDATE nodes SET data_json = ? WHERE graph_id = ? AND id = ?',
      );
      for (const nr of allNodes) {
        let parsed: GraphNode | null;
        try {
          parsed = JSON.parse(nr.data_json) as GraphNode | null;
        } catch {
          continue; // skip corrupt JSON, not failed updates
        }
        if (parsed?.status === 'running' || parsed?.status === 'waiting_guard') {
          parsed.status = 'stale';
          parsed.activeTools = [];
          parsed.guardRequest = undefined;
          updateNode.run(JSON.stringify(parsed), nr.graph_id, nr.id);
          changedTaskIds.add(nr.task_id);
          recoveredCount++;
        }
      }

      // 4. Recover any runs left in running / waiting_guard
      const allRuns = this.db
        .prepare('SELECT id, data_json FROM runs')
        .all() as unknown as Array<{ id: string; data_json: string }>;
      const updateRun = this.db.prepare('UPDATE runs SET data_json = ? WHERE id = ?');
      for (const rr of allRuns) {
        try {
          const parsed = JSON.parse(rr.data_json) as Run;
          if (parsed.status === 'running' || parsed.status === 'waiting_guard') {
            parsed.status = 'stale';
            parsed.endedAt = now;
            updateRun.run(JSON.stringify(parsed), rr.id);
          }
        } catch {
          // skip corrupt row
        }
      }

      for (const taskId of changedTaskIds) watermarks.push(advanceGraphWatermark(this.db, taskId));
      this.db.exec('COMMIT');
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    }

    for (const watermark of watermarks) publishCommittedGraph(this.onCommit, watermark);
    return recoveredCount;
  }
}
