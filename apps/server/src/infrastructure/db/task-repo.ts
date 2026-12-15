import type { DatabaseSync } from 'node:sqlite';
import type { TaskRepository } from '@orkeva/core';
import type {
  ChatActionCard,
  ChatAttachment,
  ChatMessage,
  ChatMessageUsage,
  ChatToolStep,
  GraphStatus,
  TaskSummary,
} from '@orkeva/shared';

interface TaskRow {
  id: string;
  project_id: string | null;
  title: string;
  status: GraphStatus;
  pinned: number;
  archived: number;
  model: string;
  created_at: number;
  updated_at: number;
  node_count: number;
  has_graph: number;
}

interface MessageRow {
  id: string;
  task_id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  event_kind: 'message' | 'orchestration' | null;
  meta_json: string | null;
  attachments_json: string;
  action_cards_json: string;
  model: string | null;
  created_at: number;
}

interface StoredMessageMeta {
  thinking?: string;
  thinkingDurationMs?: number;
  toolSteps?: ChatToolStep[];
  durationMs?: number;
  usage?: ChatMessageUsage;
}

export class SqliteTaskRepository implements TaskRepository {
  constructor(private readonly db: DatabaseSync) {}

  public list(projectId?: string | null): TaskSummary[] {
    const baseSql = `
      SELECT t.*,
             COALESCE((SELECT COUNT(*) FROM nodes n JOIN graphs g ON g.id = n.graph_id WHERE g.task_id = t.id), 0) AS node_count,
             EXISTS(SELECT 1 FROM graphs g WHERE g.task_id = t.id) AS has_graph
      FROM tasks t
      WHERE t.archived = 0
    `;
    const rows = (
      projectId
        ? this.db
            .prepare(`${baseSql} AND t.project_id = ? ORDER BY t.pinned DESC, t.updated_at DESC`)
            .all(projectId)
        : this.db.prepare(`${baseSql} ORDER BY t.pinned DESC, t.updated_at DESC`).all()
    ) as unknown as TaskRow[];

    return rows.map((r) => this.mapTaskRow(r));
  }

  public getById(id: string): TaskSummary | null {
    const row = this.db
      .prepare(
        `SELECT t.*,
                COALESCE((SELECT COUNT(*) FROM nodes n JOIN graphs g ON g.id = n.graph_id WHERE g.task_id = t.id), 0) AS node_count,
                EXISTS(SELECT 1 FROM graphs g WHERE g.task_id = t.id) AS has_graph
         FROM tasks t WHERE t.id = ?`,
      )
      .get(id) as unknown as TaskRow | undefined;
    return row ? this.mapTaskRow(row) : null;
  }

  public save(task: TaskSummary): void {
    this.db
      .prepare(
        `INSERT INTO tasks (id, project_id, title, status, pinned, archived, model, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           project_id = excluded.project_id,
           title = excluded.title,
           status = excluded.status,
           pinned = excluded.pinned,
           archived = excluded.archived,
           model = excluded.model,
           updated_at = excluded.updated_at`,
      )
      .run(
        task.id,
        task.projectId,
        task.title,
        task.status,
        task.pinned ? 1 : 0,
        task.archived ? 1 : 0,
        task.model,
        task.createdAt,
        task.updatedAt,
      );
  }

  public delete(id: string): boolean {
    const res = this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public listMessages(taskId: string): ChatMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE task_id = ? ORDER BY created_at ASC, rowid ASC')
      .all(taskId) as unknown as MessageRow[];

    return rows.map((r) => {
      const meta = r.meta_json ? safeJson<StoredMessageMeta>(r.meta_json, {}) : {};
      return {
        id: r.id,
        taskId: r.task_id,
        role: r.role,
        content: r.content,
        thinking: meta.thinking,
        thinkingDurationMs: meta.thinkingDurationMs,
        toolSteps: meta.toolSteps ?? [],
        durationMs: meta.durationMs,
        usage: meta.usage,
        eventKind: r.event_kind ?? undefined,
        attachments: safeJson<ChatAttachment[]>(r.attachments_json, []),
        actionCards: safeJson<ChatActionCard[]>(r.action_cards_json, []),
        model: r.model ?? undefined,
        createdAt: r.created_at,
      };
    });
  }

  public appendMessage(message: ChatMessage): void {
    const meta: StoredMessageMeta = {
      ...(message.thinking ? { thinking: message.thinking } : {}),
      ...(message.thinkingDurationMs != null ? { thinkingDurationMs: message.thinkingDurationMs } : {}),
      ...(message.toolSteps?.length ? { toolSteps: message.toolSteps } : {}),
      ...(message.durationMs != null ? { durationMs: message.durationMs } : {}),
      ...(message.usage ? { usage: message.usage } : {}),
    };
    this.db
      .prepare(
        `INSERT INTO chat_messages (id, task_id, role, content, event_kind, meta_json, attachments_json, action_cards_json, model, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        message.id,
        message.taskId,
        message.role,
        message.content,
        message.eventKind ?? 'message',
        Object.keys(meta).length > 0 ? JSON.stringify(meta) : null,
        JSON.stringify(message.attachments),
        JSON.stringify(message.actionCards),
        message.model ?? null,
        message.createdAt,
      );
  }

  public deleteMessagesFrom(taskId: string, fromMessageId: string): number {
    const target = this.db
      .prepare('SELECT rowid, created_at FROM chat_messages WHERE task_id = ? AND id = ?')
      .get(taskId, fromMessageId) as unknown as { rowid: number; created_at: number } | undefined;
    if (!target) return 0;
    const res = this.db
      .prepare('DELETE FROM chat_messages WHERE task_id = ? AND (created_at > ? OR (created_at = ? AND rowid >= ?))')
      .run(taskId, target.created_at, target.created_at, target.rowid);
    return Number(res.changes);
  }

  private mapTaskRow(row: TaskRow): TaskSummary {
    return {
      id: row.id,
      projectId: row.project_id,
      title: row.title,
      status: row.status,
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      nodeCount: row.node_count ?? 0,
      hasGraph: Boolean(row.has_graph),
      model: row.model,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

function safeJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
