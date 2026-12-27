import type { DatabaseSync } from 'node:sqlite';
import type { ProjectRegistrationRepository, WorkspaceDirectoryIdentity } from '@orkeva/core';
import type { Project } from '@orkeva/shared';

interface ProjectRow {
  id: string;
  name: string;
  repo_path: string;
  description: string;
  instructions: string;
  pinned_files_json: string;
  default_model: string;
  detected_docs_json: string;
  created_at: number;
  updated_at: number;
  task_count?: number;
}

export class SqliteProjectRepository implements ProjectRegistrationRepository {
  constructor(private readonly db: DatabaseSync) {}

  public list(): Project[] {
    const rows = this.db
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.archived = 0) AS task_count
         FROM projects p
         ORDER BY p.updated_at DESC`,
      )
      .all() as unknown as ProjectRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public getById(id: string): Project | null {
    const row = this.db
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.archived = 0) AS task_count
         FROM projects p WHERE p.id = ?`,
      )
      .get(id) as unknown as ProjectRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public getByRepoPath(repoPath: string): Project | null {
    const row = this.db.prepare(
      `SELECT p.*,
              (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.archived = 0) AS task_count
       FROM projects p WHERE p.repo_path = ?`,
    ).get(repoPath) as unknown as ProjectRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public findByDirectoryIdentity(identity: WorkspaceDirectoryIdentity): Project[] {
    const rows = this.db.prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.archived = 0) AS task_count
       FROM projects p WHERE canonical_path = ? OR directory_identity = ?
       ORDER BY created_at, id LIMIT 9`,
    ).all(identity.canonicalPath, identity.fileIdentity ?? null) as unknown as ProjectRow[];
    return rows.map(row => this.mapRow(row));
  }

  public findLegacyByCasePath(repoPath: string): Project[] {
    // Only used on Windows for plausible spelling aliases, never as authority.
    const rows = this.db.prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM tasks t WHERE t.project_id = p.id AND t.archived = 0) AS task_count
       FROM projects p WHERE canonical_path IS NULL AND repo_path = ? COLLATE NOCASE LIMIT 9`,
    ).all(repoPath) as unknown as ProjectRow[];
    return rows.map(row => this.mapRow(row));
  }

  public listUnindexedDirectories(limit: number, afterId?: string): Project[] {
    const sql = 'SELECT * FROM projects WHERE canonical_path IS NULL';
    const rows = (afterId === undefined
      ? this.db.prepare(sql + ' ORDER BY id LIMIT ?').all(limit)
      : this.db.prepare(sql + ' AND id > ? ORDER BY id LIMIT ?').all(afterId, limit)) as unknown as ProjectRow[];
    return rows.map(row => this.mapRow(row));
  }

  public getAttachmentRootIdentity(project: Project): WorkspaceDirectoryIdentity | null {
    const row = this.db.prepare(
      'SELECT attachment_root_path AS canonical_path, attachment_root_identity AS directory_identity FROM projects WHERE id = ? AND repo_path = ? AND created_at = ? AND attachment_root_path IS NOT NULL',
    ).get(project.id, project.repoPath, project.createdAt) as { canonical_path: string; directory_identity: string | null } | undefined;
    return row ? { canonicalPath: row.canonical_path, ...(row.directory_identity ? { fileIdentity: row.directory_identity } : {}) } : null;
  }

  public hasDirectoryIdentity(project: Project): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM projects WHERE id = ? AND repo_path = ? AND created_at = ? AND canonical_path IS NOT NULL')
      .get(project.id, project.repoPath, project.createdAt));
  }

  public indexDirectory(project: Project, identity: WorkspaceDirectoryIdentity): void {
    this.db.prepare(`UPDATE projects SET canonical_path = ?, directory_identity = ?,
      attachment_root_identity = CASE WHEN attachment_root_path IS NULL THEN ? ELSE attachment_root_identity END,
      attachment_root_path = COALESCE(attachment_root_path, ?) WHERE id = ? AND repo_path = ? AND created_at = ?`)
      .run(identity.canonicalPath, identity.fileIdentity ?? null, identity.fileIdentity ?? null, identity.canonicalPath, project.id, project.repoPath, project.createdAt);
  }

  public insertRegisteredProject(project: Project, identity: WorkspaceDirectoryIdentity): boolean {
    // One SQL statement atomically checks the private identity index and
    // inserts the new record, including across two local server processes.
    const result = this.db.prepare(
      `INSERT OR IGNORE INTO projects (
        id, name, repo_path, description, instructions, pinned_files_json,
        default_model, detected_docs_json, created_at, updated_at, canonical_path, directory_identity, attachment_root_path, attachment_root_identity
      ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM projects WHERE canonical_path = ? OR directory_identity = ?)`,
    ).run(project.id, project.name, project.repoPath, project.description, project.instructions,
      JSON.stringify(project.pinnedFiles), project.defaultModel, JSON.stringify(project.detectedDocs),
      project.createdAt, project.updatedAt, identity.canonicalPath, identity.fileIdentity ?? null,
      identity.canonicalPath, identity.fileIdentity ?? null, identity.canonicalPath, identity.fileIdentity ?? null);
    return Number(result.changes) === 1;
  }

  public save(project: Project): void {
    this.db
      .prepare(
        `INSERT INTO projects (
          id, name, repo_path, description, instructions,
          pinned_files_json, default_model, detected_docs_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          canonical_path = CASE WHEN projects.repo_path = excluded.repo_path THEN projects.canonical_path ELSE NULL END,
          directory_identity = CASE WHEN projects.repo_path = excluded.repo_path THEN projects.directory_identity ELSE NULL END,
          repo_path = excluded.repo_path,
          description = excluded.description,
          instructions = excluded.instructions,
          pinned_files_json = excluded.pinned_files_json,
          default_model = excluded.default_model,
          detected_docs_json = excluded.detected_docs_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        project.id,
        project.name,
        project.repoPath,
        project.description,
        project.instructions,
        JSON.stringify(project.pinnedFiles),
        project.defaultModel,
        JSON.stringify(project.detectedDocs),
        project.createdAt,
        project.updatedAt,
      );
  }

  public delete(id: string): boolean {
    // ON DELETE SET NULL is safe for an empty task, not for a graph with a pinned root.
    const result = this.db.prepare(
      `DELETE FROM projects WHERE id = ? AND NOT EXISTS (
         SELECT 1 FROM tasks t JOIN graphs g ON g.task_id = t.id WHERE t.project_id = projects.id
       )`,
    ).run(id);
    return Number(result.changes) > 0;
  }

  private mapRow(row: ProjectRow): Project {
    return {
      id: row.id,
      name: row.name,
      repoPath: row.repo_path,
      description: row.description,
      instructions: row.instructions,
      pinnedFiles: safeParseJson<string[]>(row.pinned_files_json, []),
      defaultModel: row.default_model,
      detectedDocs: safeParseJson<string[]>(row.detected_docs_json, []),
      taskCount: row.task_count ?? 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

function safeParseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
