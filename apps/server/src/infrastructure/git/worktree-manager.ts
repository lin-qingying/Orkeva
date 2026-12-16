import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { ArtifactFile } from '@orkeva/shared';
import { logger } from '../logging/logger.js';
import { applyDelta, copyBaseline, forkDelta } from './worktree-files.js';

const execFileAsync = promisify(execFile);
const manifestName = 'orkeva-fork-v1.json';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const baselineSchema = z.object({
  version: z.literal(1),
  taskId: z.string(),
  forkNodeId: z.string(),
  source: z.string(),
  sourceGitDir: z.string(),
  sourceHead: z.string(),
  sourceBranch: z.string(),
  fork: z.string(),
  files: z.array(z.tuple([z.string(), z.string().regex(/^[0-9a-f]{64}$/)])),
});

async function runGit(cwd: string, args: string[], timeoutMs = 15000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    encoding: 'buffer',
  });
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout);
}

function safeSegment(value: string) {
  if (!value || value === '.' || value === '..') throw new Error('无效的工作树标识');
  return value.replace(/[^a-zA-Z0-9._-]/g, '_');
}

async function identity(directory: string) {
  const root = await fs.realpath(directory);
  const info = await runGit(root, [
    'rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-common-dir', 'HEAD',
  ]);
  const [top, gitDir, commonDir, head, extra] = info.trimEnd().split(/\r?\n/);
  if (!top || !gitDir || !commonDir || !head || extra !== undefined || (await fs.realpath(top)) !== root) {
    throw new Error('分叉仅支持 Git 仓库根目录');
  }
  const branch = (await runGit(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  return { root, gitDir: await fs.realpath(gitDir), commonDir: await fs.realpath(commonDir), head, branch };
}

async function assertCompleteIndex(directory: string) {
  if (await runGit(directory, ['ls-files', '--unmerged', '-z'])) {
    throw new Error('请先解决工作区中的合并冲突');
  }
  const tracked = await runGit(directory, ['ls-files', '-t', '-z']);
  if (tracked.split('\0').some((entry) => entry.startsWith('S '))) {
    throw new Error('请先取消稀疏检出，再使用完整工作区');
  }
}

async function fileNames(directory: string) {
  const names = await runGit(directory, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']);
  return names.split('\0').filter(Boolean);
}

/**
 * Linked checkouts are managed under checkpoints/worktrees/<task>/<node>. Keep
 * the comparison baseline outside the checkout in Git's per-worktree admin dir.
 */
export class WorktreeManager {
  private readonly worktreesRoot: string;
  private readonly applying = new Set<string>();

  constructor(dataDir: string) {
    this.worktreesRoot = path.resolve(dataDir, 'checkpoints', 'worktrees');
  }

  public async isGitRepo(repoPath: string): Promise<boolean> {
    try {
      const out = await runGit(repoPath, ['rev-parse', '--is-inside-work-tree'], 4000);
      return out.trim() === 'true';
    } catch {
      return false;
    }
  }

  public async createWorktree(
    repoPath: string,
    taskId: string,
    forkNodeId: string,
  ): Promise<{ worktreePath: string } | null> {
    let created: string | undefined;
    try {
      const source = await identity(repoPath);
      await assertCompleteIndex(source.root);
      const taskDir = path.join(this.worktreesRoot, safeSegment(taskId));
      await fs.mkdir(taskDir, { recursive: true });
      if (path.dirname(await fs.realpath(taskDir)) !== await fs.realpath(this.worktreesRoot)) {
        throw new Error('工作树目录归属不匹配');
      }
      const worktreePath = path.join(taskDir, safeSegment(forkNodeId));
      // Never remove a previous fork to make room, even if two IDs normalize alike.
      await fs.mkdir(worktreePath);
      created = worktreePath;
      await runGit(source.root, ['worktree', 'add', '--detach', '--no-checkout', worktreePath, source.head], 20000);
      await runGit(worktreePath, ['read-tree', 'HEAD']);
      const fork = await identity(worktreePath);
      if (fork.commonDir !== source.commonDir || fork.head !== source.head) {
        throw new Error('工作树与源仓库不匹配');
      }

      // Start empty and materialize the exact dirty working files, never a best-effort
      // patch over a clean checkout. HEAD names also cover files deleted from the index.
      const paths = new Set([...await fileNames(source.root), ...await fileNames(fork.root)]);
      const baseline = {
        version: 1,
        taskId,
        forkNodeId,
        source: source.root,
        sourceGitDir: source.gitDir,
        sourceHead: source.head,
        sourceBranch: source.branch,
        fork: fork.root,
        files: await copyBaseline(source.root, fork.root, [...paths]),
      };
      await fs.writeFile(path.join(fork.gitDir, manifestName), JSON.stringify({
        baseline, checksum: hash(JSON.stringify(baseline)),
      }), { flag: 'wx', mode: 0o600 });
      logger.info('worktree', 'Created isolated git worktree for fork', { taskId, forkNodeId, worktreePath });
      return { worktreePath };
    } catch (err) {
      // Only the private, not-yet-published directory reserved by this call is disposable.
      if (created) {
        await runGit(repoPath, ['worktree', 'remove', '--force', created]).catch(() => {});
        await fs.rmdir(created).catch(() => {});
      }
      logger.warn('worktree', 'Could not establish an isolated fork; execution must not continue', {
        taskId, forkNodeId, error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private async inspectBinding(mainRepoPath: string, worktreePath: string) {
    const [source, fork] = await Promise.all([identity(mainRepoPath), identity(worktreePath)]);
    const root = await fs.realpath(this.worktreesRoot);
    if (path.dirname(path.dirname(fork.root)) !== root || source.commonDir !== fork.commonDir ||
        path.dirname(fork.gitDir) !== path.join(source.commonDir, 'worktrees')) {
      throw new Error('分叉工作树不属于当前项目');
    }
    const record = await fs.readFile(path.join(fork.gitDir, manifestName), 'utf8').catch(() => null);
    if (!record) throw new Error('分叉缺少可靠基线，拒绝采纳或清理，请手动比对变更');
    const { baseline, checksum } = JSON.parse(record);
    const parsed = baselineSchema.parse(baseline);
    if (hash(JSON.stringify(baseline)) !== checksum || parsed.source !== source.root ||
        parsed.sourceGitDir !== source.gitDir || parsed.fork !== fork.root ||
        parsed.sourceHead !== source.head || parsed.sourceBranch !== source.branch) {
      throw new Error('分叉基线损坏或源仓库版本已变化，拒绝采纳或清理');
    }
    // Partial checkouts and conflict stages are not deletions or publishable output.
    // Both indexes may have changed long after the initial checkout was made.
    await Promise.all([assertCompleteIndex(source.root), assertCompleteIndex(fork.root)]);
    if (fork.branch !== 'HEAD') {
      throw new Error('隔离工作树已切换分支，拒绝自动处理');
    }
    if (fork.head !== parsed.sourceHead) {
      try {
        await runGit(fork.root, ['merge-base', '--is-ancestor', parsed.sourceHead, fork.head]);
      } catch (cause) {
        throw new Error('分叉提交不再基于创建时的版本，拒绝自动处理', { cause });
      }
    }
    return { source, fork, parsed };
  }

  public async requireOwnedFork(mainRepoPath: string, taskId: string, forkNodeId: string, worktreePath: string) {
    const expected = path.join(this.worktreesRoot, safeSegment(taskId), safeSegment(forkNodeId));
    if (worktreePath !== expected) throw new Error('分叉目录与节点标识不符');
    const { source, fork, parsed } = await this.inspectBinding(mainRepoPath, worktreePath);
    if (parsed.taskId !== taskId || parsed.forkNodeId !== forkNodeId || this.applying.has(source.root)) {
      throw new Error('分叉归属不匹配或正在采纳变更');
    }
    return fork.root;
  }

  private async inspect(mainRepoPath: string, worktreePath: string) {
    const { source, fork, parsed } = await this.inspectBinding(mainRepoPath, worktreePath);
    const changes = await forkDelta(fork.root, new Map(parsed.files), await fileNames(fork.root));
    return { source, fork, changes };
  }

  // Artifact lists are model reports, not a trustworthy list of file mutations.
  public async applyWorktreeToMain(
    mainRepoPath: string,
    worktreePath: string,
    _artifactFiles?: ArtifactFile[],
  ): Promise<{ appliedFiles: string[]; deletedFiles: string[] }> {
    const main = await fs.realpath(mainRepoPath);
    if (this.applying.has(main)) throw new Error('该仓库有其他采纳操作正在进行');
    this.applying.add(main);
    try {
      const { source, fork, changes } = await this.inspect(main, worktreePath);
      // The file walk can be slow. Re-check identity and both indexes before publishing.
      const current = await this.inspectBinding(main, worktreePath);
      if (current.fork.head !== fork.head) throw new Error('采纳期间分叉提交已改变，请重新检查');
      const applied = await applyDelta(source.root, fork.root, changes);
      const result = {
        appliedFiles: applied.filter((c) => c.after !== null).map((c) => c.relative),
        deletedFiles: applied.filter((c) => c.after === null).map((c) => c.relative),
      };
      logger.info('worktree', 'Applied verified fork delta', { worktreePath, ...result });
      return result;
    } finally {
      this.applying.delete(main);
    }
  }

  public async removeWorktree(mainRepoPath: string, worktreePath: string): Promise<void> {
    try {
      const { source, fork, changes } = await this.inspect(mainRepoPath, worktreePath);
      if (changes.length || fork.head !== source.head || fork.branch !== 'HEAD' ||
          this.applying.has(source.root)) return;
      // Git can remove ignored local files even without --force.
      if (await runGit(fork.root, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])) return;
      // Git is the final authority on staged or untracked work. Never force or
      // recursively unlink an existing checkout when Git refuses to remove it.
      await runGit(source.root, ['worktree', 'remove', fork.root], 10000);
    } catch {
      logger.warn('worktree', 'Preserving fork that could not be safely removed', { worktreePath });
    }
  }

  public async cleanupTaskWorktrees(mainRepoPath: string | undefined, taskId: string): Promise<void> {
    if (!mainRepoPath) return;
    const taskDir = path.join(this.worktreesRoot, safeSegment(taskId));
    const entries = await fs.readdir(taskDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) await this.removeWorktree(mainRepoPath, path.join(taskDir, entry.name));
    }
    await fs.rmdir(taskDir).catch(() => {}); // Remove only an empty task directory.
  }
}
