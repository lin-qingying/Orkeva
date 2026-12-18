import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { logger } from '../logging/logger.js';

export function resolveDataDir(): string {
  const custom = process.env.ORKEVA_DATA_DIR;
  const dir = custom ? path.resolve(custom) : path.join(os.homedir(), '.orkeva');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function openSqliteDatabase(): { db: DatabaseSync; dbPath: string; dataDir: string } {
  const dataDir = resolveDataDir();
  const dbPath = path.join(dataDir, 'orkeva.db');
  const db = new DatabaseSync(dbPath);

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      repo_path TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      instructions TEXT NOT NULL DEFAULT '',
      pinned_files_json TEXT NOT NULL DEFAULT '[]',
      default_model TEXT NOT NULL DEFAULT '',
      detected_docs_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      model TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      attachments_json TEXT NOT NULL DEFAULT '[]',
      action_cards_json TEXT NOT NULL DEFAULT '[]',
      model TEXT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS graphs (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      repo_path TEXT NOT NULL,
      root_goal TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'idle',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS nodes (
      id TEXT NOT NULL,
      graph_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      PRIMARY KEY (graph_id, id),
      FOREIGN KEY (graph_id) REFERENCES graphs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS edges (
      id TEXT NOT NULL,
      graph_id TEXT NOT NULL,
      data_json TEXT NOT NULL,
      PRIMARY KEY (graph_id, id),
      FOREIGN KEY (graph_id) REFERENCES graphs(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      graph_id TEXT NOT NULL,
      node_id TEXT NOT NULL,
      data_json TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      FOREIGN KEY (graph_id) REFERENCES graphs(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_updated ON tasks(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_task ON chat_messages(task_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_runs_graph ON runs(graph_id, started_at ASC);
  `);

  // Non-destructive schema migrations for existing databases
  const graphCols = db
    .prepare('PRAGMA table_info(graphs)')
    .all() as unknown as Array<{ name: string }>;
  const colNames = new Set(graphCols.map((c) => c.name));
  if (!colNames.has('planning_error')) {
    db.exec('ALTER TABLE graphs ADD COLUMN planning_error TEXT NULL;');
  }
  if (!colNames.has('planning_error_code')) {
    db.exec('ALTER TABLE graphs ADD COLUMN planning_error_code TEXT NULL;');
  }

  const taskCols = db.prepare('PRAGMA table_info(tasks)').all() as unknown as Array<{ name: string }>;
  if (!taskCols.some((column) => column.name === 'chat_revision')) {
    db.exec('ALTER TABLE tasks ADD COLUMN chat_revision INTEGER NOT NULL DEFAULT 0;');
  }

  const msgCols = db
    .prepare('PRAGMA table_info(chat_messages)')
    .all() as unknown as Array<{ name: string }>;
  const msgColSet = new Set(msgCols.map((c) => c.name));
  if (!msgColSet.has('event_kind')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN event_kind TEXT NULL;');
  }
  if (!msgColSet.has('meta_json')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN meta_json TEXT NULL;');
  }

  if (!msgColSet.has('introduced_revision')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN introduced_revision INTEGER NOT NULL DEFAULT 0;');
  }
  if (!msgColSet.has('retired_revision')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN retired_revision INTEGER NULL;');
  }

  // The watermark outlives task and graph rows, including their FK cascades.
  // Existing payloads start at revision 0; do not reset a watermark on reopen.
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS graph_watermarks (
      task_id TEXT NOT NULL PRIMARY KEY,
      revision INTEGER NOT NULL CHECK (revision BETWEEN 0 AND 9007199254740991),
      generation INTEGER NOT NULL CHECK (generation BETWEEN 0 AND 9007199254740991)
    );
    INSERT OR IGNORE INTO graph_watermarks (task_id, revision, generation)
    SELECT tasks.id, 0, CASE WHEN graphs.id IS NULL THEN 0 ELSE 1 END
    FROM tasks LEFT JOIN graphs ON graphs.task_id = tasks.id;`);
    db.exec('COMMIT');
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
    throw error;
  }

  return { db, dbPath, dataDir };
}

export interface GraphWatermark {
  taskId: string;
  revision: number;
  generation: number;
}

export type GraphCommitListener = (watermark: GraphWatermark) => void;

/** Read the new watermark from the same statement and transaction as the mutation. */
export function advanceGraphWatermark(db: DatabaseSync, taskId: string, newGeneration = false): GraphWatermark {
  if (!db.isTransaction) throw new Error('Graph watermark requires a SQLite transaction');
  const watermark = db.prepare(
    `INSERT INTO graph_watermarks (task_id, revision, generation) VALUES (?, 1, ?)
     ON CONFLICT(task_id) DO UPDATE SET
       revision = graph_watermarks.revision + 1,
       generation = graph_watermarks.generation + excluded.generation
     RETURNING revision, generation`,
  ).get(taskId, newGeneration ? 1 : 0) as { revision: number; generation: number } | undefined;
  if (!watermark) throw new Error('Could not advance graph watermark');
  return { taskId, ...watermark };
}

/** A transport failure cannot roll back a graph that is already committed. */
export function publishCommittedGraph(listener: GraphCommitListener | undefined, watermark: GraphWatermark | undefined): void {
  if (!listener || !watermark) return;
  try {
    listener(watermark);
  } catch {
    logger.warn('graph', 'Unable to deliver a committed graph version notification');
  }
}
