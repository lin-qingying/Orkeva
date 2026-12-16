import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DiskStorageOverviewSchema } from '@orkeva/shared';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { DiskStorageService } from '../infrastructure/storage/disk-scanner.js';
import { createStorageRoutes } from '../routes/storage.js';

describe('storage cleanup', () => {
  let root: string;
  let service: DiskStorageService;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-cleanup-'));
    service = new DiskStorageService(root, path.join(root, 'tasks.sqlite'));
    for (const [file, content] of [
      ['checkpoints/task/backup.json', '{"version":1}'],
      ['checkpoints/worktrees/task/fork/uncommitted.txt', 'local changes'],
      ['cache/metadata/catalog.json', '{}'],
      ['logs/activity.log', 'log'],
    ] as const) {
      const target = path.join(root, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content);
    }
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function app() {
    return new Hono().route('/api/storage', createStorageRoutes(service));
  }

  function checkProtectedFiles() {
    expect(fs.readFileSync(path.join(root, 'checkpoints/task/backup.json'), 'utf8')).toBe(
      '{"version":1}',
    );
    expect(
      fs.readFileSync(path.join(root, 'checkpoints/worktrees/task/fork/uncommitted.txt'), 'utf8'),
    ).toBe('local changes');
  }

  it('shows protected files in the overview without offering to delete them', async () => {
    const res = await app().request('/api/storage/overview');
    expect(res.status).toBe(200);
    const { storage } = z.object({ storage: DiskStorageOverviewSchema }).parse(await res.json());
    const { categories } = storage;
    expect(categories.find((c) => c.id === 'checkpoints')).toMatchObject({
      cleanable: false,
      fileCount: 2,
      bytes: 26,
    });
    expect(categories.filter((c) => c.cleanable).map((c) => c.id).sort()).toEqual(['cache', 'logs']);
  });

  it('rejects stale cleanup requests in the service and HTTP route without removing files', async () => {
    for (const id of ['checkpoints', 'tasks_data', 'config'] as const) {
      expect(service.cleanCategory(id)).toBeNull();
      const res = await app().request('/api/storage/clean/' + id, { method: 'POST' });
      expect(res.status).toBe(403);
      expect(await res.json()).toHaveProperty('error');
      checkProtectedFiles();
    }
    const unknown = await app().request('/api/storage/clean/invalid', { method: 'POST' });
    expect(unknown.status).toBe(400);
  });

  it('can still clear only the selected disposable category and report its size', async () => {
    const router = app();
    const cache = await router.request('/api/storage/clean/cache', { method: 'POST' });
    expect(cache.status).toBe(200);
    expect(await cache.json()).toMatchObject({ freedBytes: 2 });
    expect(fs.readdirSync(path.join(root, 'cache'))).toEqual([]);
    expect(fs.readFileSync(path.join(root, 'logs/activity.log'), 'utf8')).toBe('log');
    const logs = await router.request('/api/storage/clean/logs', { method: 'POST' });
    expect(logs.status).toBe(200);
    expect(await logs.json()).toMatchObject({ freedBytes: 3 });
    expect(fs.readdirSync(path.join(root, 'logs'))).toEqual([]);
    checkProtectedFiles();
  });
});
