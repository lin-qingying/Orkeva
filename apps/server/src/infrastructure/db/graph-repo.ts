import type { DatabaseSync } from 'node:sqlite';
import type { GraphNodePositionPatch, GraphRepository, LockedReviewEdgeWrite, ReviewDocumentBindingWrite, ReviewEdgeWriteStamp } from '@orkeva/core';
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

  public updateReviewDocumentBinding(
    scope: Pick<Graph, 'id' | 'taskId' | 'createdAt'>, patch: ReviewDocumentBindingWrite,
  ): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const stored = this.getByTaskId(scope.taskId);
      const target = stored?.nodes.find((node) => node.id === patch.nodeId);
      if (!stored || stored.id !== scope.id || stored.createdAt !== scope.createdAt || !target ||
          !Number.isSafeInteger(patch.expectedRevision + 1) ||
          (target.reviewDocumentBindingRevision ?? 0) !== patch.expectedRevision ||
          target.status === 'running' || target.status === 'waiting_guard' ||
          (patch.unchanged && (target.reviewDocumentInput?.materialIdentity !== patch.input?.materialIdentity ||
            target.reviewDocumentInput?.waitFor?.edgeId !== patch.input?.waitFor?.edgeId ||
            target.reviewDocumentInput?.waitFor?.sourceNodeId !== patch.input?.waitFor?.sourceNodeId ||
            target.reviewDocumentInput?.proof?.edgeId !== patch.input?.proof?.edgeId ||
            target.reviewDocumentInput?.proof?.sourceNodeId !== patch.input?.proof?.sourceNodeId)) ||
          !patch.verifyStoredMaterial(stored)) {
        this.db.exec('ROLLBACK');
        return false;
      }

      if (patch.unchanged) {
        this.db.exec('COMMIT');
        return true;
      }

      const writeNode = this.db.prepare('UPDATE nodes SET data_json = ? WHERE graph_id = ? AND id = ?');
      if (patch.input) target.reviewDocumentInput = patch.input;
      else delete target.reviewDocumentInput;
      target.reviewDocumentBindingRevision = patch.expectedRevision + 1;
      delete target.reviewDocumentStartBlock;
      const stale = new Set(patch.staleNodeIds);
      for (const node of stored.nodes) {
        const markStale = stale.has(node.id) && node.nodeKind !== 'tool' && node.nodeKind !== 'group' &&
          (node.status === 'completed' || node.status === 'failed');
        if (markStale) node.status = 'stale';
        if (node === target || markStale) {
          writeNode.run(JSON.stringify(node), stored.id, node.id);
        }
      }

      const writeEdge = this.db.prepare('UPDATE edges SET data_json = ? WHERE graph_id = ? AND id = ?');
      for (const preview of patch.edgePreviews) {
        const edge = stored.edges.find((candidate) => candidate.id === preview.id &&
          candidate.source === preview.source && candidate.target === preview.target);
        if (!edge) continue;
        edge.preview = preview.preview;
        edge.tokenEstimate = preview.tokenEstimate;
        writeEdge.run(JSON.stringify(edge), stored.id, edge.id);
      }
      this.db.prepare('UPDATE graphs SET updated_at = ? WHERE id = ? AND task_id = ? AND created_at = ?')
        .run(Math.max(stored.updatedAt, patch.updatedAt), stored.id, stored.taskId, stored.createdAt);
      this.db.exec('COMMIT');
      return true;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    }
  }

  private edgeWriteStamp(): ReviewEdgeWriteStamp {
    const local = this.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    const peers = this.db.prepare('PRAGMA data_version').get() as { data_version: number };
    return { local: local.n, peers: peers.data_version };
  }

  public writeLockedReviewEdge(
    scope: Pick<Graph, 'id' | 'taskId' | 'createdAt'>,
    expected: ReviewEdgeWriteStamp | undefined,
    prepare: (stored: Graph) => LockedReviewEdgeWrite | undefined,
  ): ReviewEdgeWriteStamp | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const before = this.edgeWriteStamp();
      const stored = this.getByTaskId(scope.taskId);
      const write = stored && stored.id === scope.id && stored.createdAt === scope.createdAt &&
        (!expected || (expected.local === before.local && expected.peers === before.peers))
        ? prepare(stored) : undefined;
      if (!write) {
        this.db.exec('ROLLBACK');
        return null;
      }
      const { edge, nodes, preview, updatedAt } = write;
      if (preview.id !== `run_preview_${scope.id.length}_${scope.id}_${edge.target}` ||
          preview.status !== 'pending' || preview.nodeId !== edge.target) throw new Error('Invalid Review edge draft');
      const count = write.operation === 'cut'
        ? this.db.prepare('DELETE FROM edges WHERE graph_id = ? AND id = ?').run(scope.id, edge.id).changes
        : this.db.prepare('INSERT INTO edges (graph_id, id, data_json) VALUES (?, ?, ?)')
          .run(scope.id, edge.id, JSON.stringify(edge)).changes;
      if (count !== 1) throw new Error('Review edge changed');
      const writeNode = this.db.prepare('UPDATE nodes SET data_json = ? WHERE graph_id = ? AND id = ?');
      for (const node of nodes) {
        if (writeNode.run(JSON.stringify(node), scope.id, node.id).changes !== 1) throw new Error('Review node changed');
      }
      this.db.prepare('UPDATE graphs SET updated_at = ? WHERE id = ? AND task_id = ? AND created_at = ?')
        .run(updatedAt, scope.id, scope.taskId, scope.createdAt);
      this.db.prepare('UPDATE tasks SET updated_at = MAX(updated_at, ?) WHERE id = ?').run(updatedAt, scope.taskId);
      this.saveRun(scope.id, preview); // Only the existing mutable preview, not a real Run.
      // Read before COMMIT releases the writer lock so a later peer commit
      // cannot be mistaken for part of the editor's own operation.
      const done = this.edgeWriteStamp();
      this.db.exec('COMMIT');
      return done;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public updateNodePositions(
    graph: Pick<Graph, 'id' | 'taskId' | 'createdAt'>,
    positions: readonly GraphNodePositionPatch[],
    updatedAt: number,
  ): ReturnType<NonNullable<GraphRepository['updateNodePositions']>> {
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
      this.db.exec('COMMIT');
      return { changed, positions: committed, updatedAt: timestamp };
    } catch (err) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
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
