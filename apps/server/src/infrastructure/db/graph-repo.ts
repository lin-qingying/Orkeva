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
          `INSERT INTO graphs (id, task_id, title, repo_path, root_goal, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(task_id) DO UPDATE SET
             id = excluded.id,
             title = excluded.title,
             repo_path = excluded.repo_path,
             root_goal = excluded.root_goal,
             status = excluded.status,
             updated_at = excluded.updated_at`,
        )
        .run(
          graph.id,
          graph.taskId,
          graph.title,
          graph.repoPath,
          graph.rootGoal,
          graph.status,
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
    this.db
      .prepare(
        `INSERT INTO runs (id, graph_id, node_id, data_json, started_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           data_json = excluded.data_json`,
      )
      .run(run.id, graphId, run.nodeId, JSON.stringify(run), run.startedAt);
  }

  public deleteByTaskId(taskId: string): void {
    this.db.prepare('DELETE FROM graphs WHERE task_id = ?').run(taskId);
  }
}
