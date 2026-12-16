import fs from 'node:fs';
import path from 'node:path';

interface Waiter {
  taskId: string;
  resolve: (granted: boolean) => void;
}

function directoryId(realPath: string): string {
  const entry = fs.statSync(realPath, { bigint: true });
  if (!entry.isDirectory()) throw new Error('Not a directory');
  if (entry.ino !== 0n) return `id:${entry.dev}:${entry.ino}`;
  return 'path:' + (process.platform === 'win32' ? realPath.toLowerCase() : realPath);
}

/** Aliases and projects nested in the same checkout share its index and snapshots. */
function identify(root: string) {
  try {
    if (path.isAbsolute(root)) {
      const real = fs.realpathSync.native(root);
      const directory = directoryId(real);
      for (let cursor = real; ; cursor = path.dirname(cursor)) {
        const marker = fs.lstatSync(path.join(cursor, '.git'), { throwIfNoEntry: false });
        if (marker?.isFile() || marker?.isDirectory()) {
          // A linked worktree has a .git FILE. Lock its own root, not the common gitdir.
          return { directory, key: cursor === real ? directory : directoryId(cursor) };
        }
        if (cursor === path.dirname(cursor)) return { directory, key: directory };
      }
    }
  } catch {
    // Avoid exposing the server path or falling back to process.cwd().
  }
  throw new Error('工作区不可用，未开始写入。');
}

/** A present key means one writer owns the checkout; its Set contains FIFO waiters only. */
export class WorkspaceWriters {
  private readonly queues = new Map<string, Set<Waiter>>();

  cancelWaiting(taskId: string): void {
    // Never release a running writer early: it may still need to finish its checkpoint.
    for (const queue of this.queues.values()) {
      for (const waiter of queue) {
        if (waiter.taskId !== taskId) continue;
        queue.delete(waiter);
        waiter.resolve(false);
      }
    }
  }

  async run<T>(taskId: string, getRoot: () => string, execute: () => Promise<T>): Promise<T | undefined> {
    const { key, directory } = identify(getRoot());
    const existing = this.queues.get(key);
    const queue = existing ?? new Set<Waiter>();
    if (existing) {
      const granted = await new Promise<boolean>((resolve) => queue.add({ taskId, resolve }));
      if (!granted) return;
    } else {
      this.queues.set(key, queue);
    }

    try {
      if (existing) {
        const current = identify(getRoot());
        if (current.directory !== directory || current.key !== key) {
          throw new Error('等待期间工作区发生变化，未开始写入。');
        }
      }
      return await execute();
    } finally {
      const next = queue.values().next().value;
      if (next) {
        queue.delete(next);
        next.resolve(true);
      } else {
        this.queues.delete(key);
      }
    }
  }
}
