import type { DatabaseSync } from 'node:sqlite';
import type { TaskRepository } from '@orkeva/core';
import type {
  ChatActionCard,
  ChatAttachment,
  ChatHistorySnapshot,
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
  submissionFingerprint?: string;
  completion?: ChatMessage['completion'];
}

export class SqliteTaskRepository implements TaskRepository {
  constructor(private readonly db: DatabaseSync) {}

  public list(projectId?: string | null, options?: { archived?: boolean }): TaskSummary[] {
    const baseSql = `
      SELECT t.*,
             COALESCE((SELECT COUNT(*) FROM nodes n JOIN graphs g ON g.id = n.graph_id WHERE g.task_id = t.id), 0) AS node_count,
             EXISTS(SELECT 1 FROM graphs g WHERE g.task_id = t.id) AS has_graph
      FROM tasks t
      WHERE t.archived = ${options?.archived ? 1 : 0}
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
    return this.getChatHistory(taskId)?.messages ?? [];
  }

  public getChatHistory(taskId: string, atRevision?: number): ChatHistorySnapshot | null {
    const head = this.db.prepare('SELECT chat_revision AS revision FROM tasks WHERE id = ?')
      .get(taskId) as { revision: number } | undefined;
    if (!head) return null;
    const revision = atRevision ?? head.revision;
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > head.revision) return null;
    // Old databases retain their chronological/rowid order at revision zero;
    // future append/replace order is stable even if the system clock moves back.
    const rows = this.db.prepare(
      `SELECT * FROM chat_messages
       WHERE task_id = ? AND introduced_revision <= ?
         AND (retired_revision IS NULL OR retired_revision > ?)
       ORDER BY introduced_revision, CASE WHEN introduced_revision = 0 THEN created_at ELSE 0 END, rowid`,
    ).all(taskId, revision, revision) as unknown as MessageRow[];

    const messages: ChatMessage[] = rows.map((r) => {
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
        ...(meta.submissionFingerprint ? { submissionFingerprint: meta.submissionFingerprint } : {}),
        ...(meta.completion === 'cancelled' ? { completion: meta.completion } : {}),
        eventKind: r.event_kind ?? undefined,
        attachments: safeJson<ChatAttachment[]>(r.attachments_json, []),
        actionCards: safeJson<ChatActionCard[]>(r.action_cards_json, []),
        model: r.model ?? undefined,
        createdAt: r.created_at,
      };
    });
    return { revision, messages };
  }

  public getCurrentUserAttachment(taskId: string, taskCreatedAt: number, messageId: string, index: number): ChatAttachment | null {
    if (!Number.isSafeInteger(index) || index < 0) return null;
    // Read only this visible user-message attachment, not other history or retired edits.
    const row = this.db.prepare(`SELECT json_extract(m.attachments_json, ?) AS attachment
      FROM chat_messages m JOIN tasks t ON t.id = m.task_id
      WHERE t.id = ? AND t.created_at = ? AND m.id = ? AND m.role = 'user'
        AND m.introduced_revision <= t.chat_revision AND m.retired_revision IS NULL AND json_valid(m.attachments_json)`)
      .get(`$[${index}]`, taskId, taskCreatedAt, messageId) as { attachment: string | null } | undefined;
    return row?.attachment ? safeJson<ChatAttachment | null>(row.attachment, null) : null;
  }

  public hasMessageId(id: string): boolean {
    return !!this.db.prepare('SELECT 1 FROM chat_messages WHERE id = ?').get(id);
  }

  public appendMessage(message: ChatMessage): number {
    return this.writeChat(() => {
      const revision = this.bumpChatRevision(message.taskId);
      this.insertMessage(message, revision);
      return revision;
    });
  }

  public replaceChatHistoryTail(
    taskId: string,
    expectedRevision: number,
    fromMessageId: string | null,
    replacement: readonly ChatMessage[],
  ): ChatHistorySnapshot | null {
    if (!replacement.length || replacement.some((m) => m.taskId !== taskId)) {
      throw new Error('Invalid chat history replacement');
    }
    return this.writeChat(() => {
      const before = this.getChatHistory(taskId);
      if (!before || before.revision !== expectedRevision) return null;
      const start = fromMessageId === null
        ? before.messages.length
        : before.messages.findIndex((m) => m.id === fromMessageId);
      if (start < 0) return null;
      const revision = this.bumpChatRevision(taskId);
      const retire = this.db.prepare(
        'UPDATE chat_messages SET retired_revision = ? WHERE task_id = ? AND id = ? AND retired_revision IS NULL',
      );
      for (const message of before.messages.slice(start)) retire.run(revision, taskId, message.id);
      for (const message of replacement) this.insertMessage(message, revision);
      return { revision, messages: [...before.messages.slice(0, start), ...replacement] };
    });
  }

  private writeChat<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private bumpChatRevision(taskId: string): number {
    const head = this.db.prepare(
      'UPDATE tasks SET chat_revision = chat_revision + 1 WHERE id = ? RETURNING chat_revision AS revision',
    ).get(taskId) as { revision: number } | undefined;
    if (!head) throw new Error('Task not found');
    return head.revision;
  }

  private insertMessage(message: ChatMessage, revision: number): void {
    const meta: StoredMessageMeta = {
      ...(message.thinking ? { thinking: message.thinking } : {}),
      ...(message.thinkingDurationMs != null ? { thinkingDurationMs: message.thinkingDurationMs } : {}),
      ...(message.toolSteps?.length ? { toolSteps: message.toolSteps } : {}),
      ...(message.durationMs != null ? { durationMs: message.durationMs } : {}),
      ...(message.usage ? { usage: message.usage } : {}),
      ...(message.submissionFingerprint ? { submissionFingerprint: message.submissionFingerprint } : {}),
      ...(message.completion === 'cancelled' ? { completion: message.completion } : {}),
    };
    this.db
      .prepare(
        `INSERT INTO chat_messages
          (id, task_id, role, content, event_kind, meta_json, attachments_json, action_cards_json, model, created_at, introduced_revision)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        revision,
      );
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
