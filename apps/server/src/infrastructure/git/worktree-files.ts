import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { resolveWorkspacePath } from '../tools/path-guard.js';

export interface ForkChange {
  relative: string;
  before: string | null;
  after: string | null;
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Git reports literal repository-relative names with -z. Do not reinterpret names
 * (including whitespace, quotes and the string " -> ") as porcelain syntax.
 * Refuse rather than following links, traversing submodules, or replacing directories.
 */
async function filePath(root: string, relative: string): Promise<string> {
  const parts = relative.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p.toLowerCase() === '.git') ||
      (process.platform === 'win32' && relative.includes('\\'))) {
    throw new Error(`无效的工作树路径：${relative}`);
  }
  const { absPath } = resolveWorkspacePath(root, relative);
  let parent = root;
  for (const segment of parts.slice(0, -1)) {
    parent = path.join(parent, segment);
    const stat = await fs.lstat(parent).catch((err: unknown) => {
      if (missing(err)) return null;
      throw err;
    });
    if (!stat) break;
    if (!stat.isDirectory()) throw new Error(`分叉路径不是普通目录：${relative}`);
  }
  return absPath;
}

async function signature(file: string): Promise<string | null> {
  const stat = await fs.lstat(file).catch((err: unknown) => {
    if (missing(err)) return null;
    throw err;
  });
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`分叉暂不支持链接、子模块或目录替换：${file}`);
  const hash = createHash('sha256').update(String(stat.mode & 0o777)).update('\0');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Limit active file handles and let outstanding work finish before cleaning up a failed fork.
async function forFiles(names: string[], visit: (name: string) => Promise<void>) {
  for (let i = 0; i < names.length; i += 12) {
    const results = await Promise.allSettled(names.slice(i, i + 12).map(visit));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
}

export async function copyBaseline(source: string, fork: string, files: string[]) {
  const baseline = new Map<string, string>();
  await forFiles(files, async (relative) => {
    const from = await filePath(source, relative);
    const expected = await signature(from);
    if (expected === null) return; // Includes staged and unstaged deletions.
    const to = await filePath(fork, relative);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.copyFile(from, to, constants.COPYFILE_EXCL);
    if ((await signature(to)) !== expected) throw new Error(`分叉时文件变更：${relative}`);
    baseline.set(relative, expected);
  });
  return [...baseline];
}

export async function forkDelta(fork: string, baseline: Map<string, string>, files: string[]) {
  const changes: ForkChange[] = [];
  // A previously untracked file may have been removed or become ignored. Check the
  // baseline names as well, rather than interpreting absence from git status as deletion.
  const names = [...new Set([...baseline.keys(), ...files])];
  await forFiles(names, async (relative) => {
    const before = baseline.get(relative) ?? null;
    const after = await signature(await filePath(fork, relative));
    if (before !== after) changes.push({ relative, before, after });
  });
  return changes.sort((a, b) => a.relative.localeCompare(b.relative));
}

function conflict(relative: string) {
  return new Error(`工作树冲突，采纳已中止：${relative}`);
}

/**
 * Verify the entire delta before publishing anything. Stage on the same filesystem.
 * Never replace an intervening file: move an old version aside and verify its actual
 * bytes, then install with a no-clobber link. Keep backups if rollback is incomplete.
 */
export async function applyDelta(main: string, fork: string, changes: ForkChange[]) {
  const pending: ForkChange[] = [];
  for (const change of changes) {
    const current = await signature(await filePath(main, change.relative));
    if (current === change.after) continue; // Both sides independently reached the same result.
    if (current !== change.before) throw conflict(change.relative);
    pending.push(change);
  }
  if (!pending.length) return pending;

  const staging = await fs.mkdtemp(path.join(main, '.orkeva-apply-'));
  const undo: Array<() => Promise<void>> = [];
  let keepBackups = false;
  try {
    for (const [i, change] of pending.entries()) {
      const source = await filePath(fork, change.relative);
      if ((await signature(source)) !== change.after) throw conflict(change.relative);
      if (change.after === null) continue;
      const next = path.join(staging, `${i}.new`);
      await fs.copyFile(source, next, constants.COPYFILE_EXCL);
      if ((await signature(next)) !== change.after) throw conflict(change.relative);
    }

    for (const [i, { relative, before, after }] of pending.entries()) {
      const destination = await filePath(main, relative);
      if (before !== null) {
        const backup = path.join(staging, `${i}.old`);
        await fs.rename(destination, backup);
        undo.push(() => fs.link(backup, destination));
        if ((await signature(backup)) !== before) throw conflict(relative);
      }
      if (after !== null) {
        await fs.mkdir(path.dirname(destination), { recursive: true });
        await fs.link(path.join(staging, `${i}.new`), destination);
        undo.push(async () => {
          if ((await signature(destination)) !== after) throw conflict(relative);
          await fs.unlink(destination);
        });
      }
    }
    return pending;
  } catch (err) {
    for (const restore of undo.reverse()) {
      try {
        await restore();
      } catch {
        keepBackups = true;
      }
    }
    if (keepBackups) {
      throw new Error(`采纳中断，部分文件无法自动还原。请保留并检查备份：${staging}`, { cause: err });
    }
    throw err;
  } finally {
    if (!keepBackups) await fs.rm(staging, { recursive: true, force: true });
  }
}
