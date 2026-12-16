import type { DatabaseSync } from 'node:sqlite';
import type { ProjectRepository } from '@orkeva/core';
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

export class SqliteProjectRepository implements ProjectRepository {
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
    const sql =
      process.platform === 'win32'
        ? 'SELECT * FROM projects WHERE repo_path = ? COLLATE NOCASE'
        : 'SELECT * FROM projects WHERE repo_path = ?';
    const row = this.db.prepare(sql).get(repoPath) as unknown as ProjectRow | undefined;
    return row ? this.mapRow(row) : null;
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
