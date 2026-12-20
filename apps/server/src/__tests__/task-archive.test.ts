import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectSchema, TaskSummarySchema } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteProjectRepository } from '../infrastructure/db/project-repo.js';
import { SqliteTaskRepository } from '../infrastructure/db/task-repo.js';
import { openSqliteDatabase } from '../infrastructure/db/sqlite.js';

const destroy: Array<() => void> = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const cleanup of destroy.splice(0)) cleanup();
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-archive-fixture-'));
  vi.stubEnv('ORKEVA_DATA_DIR', dir);
  let db: ReturnType<typeof openSqliteDatabase>['db'];
  try {
    ({ db } = openSqliteDatabase());
  } finally {
    vi.unstubAllEnvs();
  }
  destroy.push(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const projectRepo = new SqliteProjectRepository(db);
  projectRepo.save(
    ProjectSchema.parse({
      id: 'p1',
      name: 'Project',
      repoPath: path.join(dir, 'repo'),
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  return new SqliteTaskRepository(db);
}

describe('task repository archive listing', () => {
  it('keeps archived tasks out of the default list and returns them on request', () => {
    const repo = setup();
    repo.save(
      TaskSummarySchema.parse({
        id: 'active',
        title: 'Active',
        projectId: 'p1',
        status: 'idle',
        createdAt: 1,
        updatedAt: 3,
      }),
    );
    repo.save(
      TaskSummarySchema.parse({
        id: 'archived',
        title: 'Archived',
        projectId: 'p1',
        status: 'idle',
        archived: true,
        createdAt: 1,
        updatedAt: 2,
      }),
    );

    expect(repo.list().map((t) => t.id)).toEqual(['active']);
    expect(repo.list('p1').map((t) => t.id)).toEqual(['active']);
    expect(repo.list(undefined, { archived: true }).map((t) => t.id)).toEqual(['archived']);
    expect(repo.list('p1', { archived: true }).map((t) => t.id)).toEqual(['archived']);
    expect(repo.list('p2', { archived: true })).toEqual([]);
  });
});
