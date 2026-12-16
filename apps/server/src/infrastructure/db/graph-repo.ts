import type { DatabaseSync } from 'node:sqlite';
import type { GraphRepository } from '@orkeva/core';
import type { Graph, GraphEdge, GraphNode, GraphStatus, Run } from '@orkeva/shared';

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

export class SqliteGraphRepository implements GraphRepository {
  constructor(private readonly db: DatabaseSync) {}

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

  public saveGraph(graph: Graph): void {
    this.db.exec('BEGIN');
    try {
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
      graph.nodes.forEach((node, idx) => {
        insertNode.run(node.id, graph.id, idx, JSON.stringify(node));
      });

      this.db.prepare('DELETE FROM edges WHERE graph_id = ?').run(graph.id);
      const insertEdge = this.db.prepare(
        'INSERT INTO edges (id, graph_id, data_json) VALUES (?, ?, ?)',
      );
      for (const edge of graph.edges) {
        insertEdge.run(edge.id, graph.id, JSON.stringify(edge));
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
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
    this.db.prepare('DELETE FROM graphs WHERE task_id = ?').run(taskId);
  }

  /**
   * Startup crash recovery: cleanly transitions any graphs, nodes, or runs left in
   * `running` / `planning` / `waiting_guard` from a prior terminated process so nothing
   * remains stuck spinning forever.
   */
  public recoverInterruptedGraphs(): number {
    const now = Date.now();
    const stuckGraphs = this.db
      .prepare(`SELECT * FROM graphs WHERE status IN ('running', 'planning')`)
      .all() as unknown as GraphRow[];

    let recoveredCount = 0;

    this.db.exec('BEGIN');
    try {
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
        .prepare('SELECT id, graph_id, data_json FROM nodes')
        .all() as unknown as Array<{ id: string; graph_id: string; data_json: string }>;
      const updateNode = this.db.prepare(
        'UPDATE nodes SET data_json = ? WHERE graph_id = ? AND id = ?',
      );
      for (const nr of allNodes) {
        try {
          const parsed = JSON.parse(nr.data_json) as GraphNode;
          if (parsed.status === 'running' || parsed.status === 'waiting_guard') {
            parsed.status = 'stale';
            parsed.activeTools = [];
            parsed.guardRequest = undefined;
            updateNode.run(JSON.stringify(parsed), nr.graph_id, nr.id);
            recoveredCount++;
          }
        } catch {
          // skip corrupt row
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

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return recoveredCount;
  }
}
