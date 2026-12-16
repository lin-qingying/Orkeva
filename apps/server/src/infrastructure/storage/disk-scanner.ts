import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { DiskStorageOverview, StorageCategoryId, StorageCategoryUsage } from '@orkeva/shared';

function measurePathRecursive(targetPath: string): { bytes: number; fileCount: number } {
  if (!fs.existsSync(targetPath)) return { bytes: 0, fileCount: 0 };
  const stat = fs.statSync(targetPath);
  if (stat.isFile()) return { bytes: stat.size, fileCount: 1 };

  let bytes = 0;
  let fileCount = 0;
  const stack = [targetPath];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          bytes += fs.statSync(full).size;
          fileCount++;
        } catch {
          // ignore transient file locks
        }
      }
    }
  }
  return { bytes, fileCount };
}

function clearDirectoryContents(dirPath: string): number {
  if (!fs.existsSync(dirPath)) return 0;
  let freed = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    const size = measurePathRecursive(full).bytes;
    try {
      fs.rmSync(full, { recursive: true, force: true });
      freed += size;
    } catch {
      // ignore locked files
    }
  }
  return freed;
}

/**
 * Scans real on-disk footprint across Orkeva's local application directories
 * (tasks data, execution cache, workspace checkpoints, logs, and config).
 */
export class DiskStorageService {
  private readonly cacheDir: string;
  private readonly checkpointsDir: string;
  private readonly logsDir: string;

  constructor(
    private readonly dataDir: string,
    private readonly dbPath: string,
  ) {
    this.cacheDir = path.join(dataDir, 'cache');
    this.checkpointsDir = path.join(dataDir, 'checkpoints');
    this.logsDir = path.join(dataDir, 'logs');
    fs.mkdirSync(this.cacheDir, { recursive: true });
    fs.mkdirSync(this.checkpointsDir, { recursive: true });
    fs.mkdirSync(this.logsDir, { recursive: true });
  }

  // A checkpoint may be the only backup of an edit and worktrees may still be in use.
  // Bulk cleanup is for disposable data only, even when an older client posts directly.
  private cleanupDirectory(categoryId: StorageCategoryId): string | null {
    const dir = categoryId === 'cache' ? this.cacheDir : categoryId === 'logs' ? this.logsDir : null;
    if (!dir) return null;
    // A redirected cache/log directory may point at non-disposable data.
    return fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : null;
  }

  public scan(): DiskStorageOverview {
    // 1. Tasks, graph session storage (db + wal + shm) & generated/uploaded task media assets
    const dbFiles = [
      this.dbPath,
      `${this.dbPath}-wal`,
      `${this.dbPath}-shm`,
      path.join(this.dataDir, 'assets'),
    ];
    let tasksBytes = 0;
    let tasksCount = 0;
    for (const f of dbFiles) {
      const m = measurePathRecursive(f);
      tasksBytes += m.bytes;
      tasksCount += m.fileCount;
    }

    // 2. Execution & model cache
    const cache = measurePathRecursive(this.cacheDir);

    // 3. Snapshots & worktrees
    const checkpoints = measurePathRecursive(this.checkpointsDir);

    // 4. Logs
    const logs = measurePathRecursive(this.logsDir);

    // 5. Preferences & provider profiles
    const configFiles = [
      path.join(this.dataDir, 'settings.json'),
      path.join(this.dataDir, 'providers.json'),
    ];
    let configBytes = 0;
    let configCount = 0;
    for (const f of configFiles) {
      const m = measurePathRecursive(f);
      configBytes += m.bytes;
      configCount += m.fileCount;
    }

    const categories: StorageCategoryUsage[] = [
      {
        id: 'tasks_data',
        path: this.dataDir,
        bytes: tasksBytes,
        fileCount: tasksCount,
        cleanable: false,
      },
      {
        id: 'cache',
        path: this.cacheDir,
        bytes: cache.bytes,
        fileCount: cache.fileCount,
        cleanable: this.cleanupDirectory('cache') !== null,
      },
      {
        id: 'checkpoints',
        path: this.checkpointsDir,
        bytes: checkpoints.bytes,
        fileCount: checkpoints.fileCount,
        cleanable: this.cleanupDirectory('checkpoints') !== null,
      },
      {
        id: 'logs',
        path: this.logsDir,
        bytes: logs.bytes,
        fileCount: logs.fileCount,
        cleanable: this.cleanupDirectory('logs') !== null,
      },
      {
        id: 'config',
        path: this.dataDir,
        bytes: configBytes,
        fileCount: configCount,
        cleanable: false,
      },
    ];

    const totalBytes = categories.reduce((sum, c) => sum + c.bytes, 0);

    return {
      rootPath: this.dataDir,
      totalBytes,
      categories,
      scannedAt: Date.now(),
    };
  }

  public cleanCategory(
    categoryId: StorageCategoryId,
  ): { freedBytes: number; overview: DiskStorageOverview } | null {
    const dir = this.cleanupDirectory(categoryId);
    if (!dir) return null;
    const freedBytes = clearDirectoryContents(dir);
    return { freedBytes, overview: this.scan() };
  }

  public openDataFolderInOs(): boolean {
    try {
      if (process.platform === 'win32') {
        execFile('explorer.exe', [this.dataDir]);
      } else if (process.platform === 'darwin') {
        execFile('open', [this.dataDir]);
      } else {
        execFile('xdg-open', [this.dataDir]);
      }
      return true;
    } catch {
      return false;
    }
  }
}
