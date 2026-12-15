import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ArtifactFile } from '@orkeva/shared';
import { logger } from '../logging/logger.js';
import { resolveWorkspacePath } from '../tools/path-guard.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[], timeoutMs = 15000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return stdout;
}

/**
 * Manages real isolated `git worktree` checkouts under `<dataDir>/checkpoints/worktrees/`
 * so parallel forked write nodes execute simultaneously without file collisions.
 */
export class WorktreeManager {
  private readonly worktreesRoot: string;

  constructor(dataDir: string) {
    this.worktreesRoot = path.join(dataDir, 'checkpoints', 'worktrees');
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
    if (!(await this.isGitRepo(repoPath))) {
      return null;
    }

    const safeTask = taskId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const safeNode = forkNodeId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const worktreePath = path.join(this.worktreesRoot, safeTask, safeNode);

    try {
      await fs.mkdir(path.dirname(worktreePath), { recursive: true });
      await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => {});
      await runGit(repoPath, ['worktree', 'prune'], 5000).catch(() => {});
      await runGit(repoPath, ['worktree', 'add', '--detach', worktreePath, 'HEAD'], 20000);

      // Carry over current working-tree uncommitted changes so the fork sees upstream node edits
      try {
        const statusOut = await runGit(
          repoPath,
          ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'],
          5000,
        );
        const lines = statusOut.split(/\r?\n/).filter((l) => l.length >= 4);
        for (const line of lines) {
          const code = line.slice(0, 2);
          const raw = line.slice(3).trim();
          const arrowIdx = raw.indexOf(' -> ');
          const oldRel = arrowIdx >= 0 ? raw.slice(0, arrowIdx).trim().replace(/^"|"$/g, '') : null;
          const rel = (arrowIdx >= 0 ? raw.slice(arrowIdx + 4).trim() : raw).replace(/^"|"$/g, '');
          if (oldRel) {
            const oldDst = resolveWorkspacePath(worktreePath, oldRel).absPath;
            await fs.rm(oldDst, { force: true }).catch(() => {});
          }
          if (!rel) continue;
          const srcAbs = resolveWorkspacePath(repoPath, rel).absPath;
          const dstAbs = resolveWorkspacePath(worktreePath, rel).absPath;
          if (code.includes('D')) {
            await fs.rm(dstAbs, { force: true }).catch(() => {});
          } else {
            const stat = await fs.stat(srcAbs).catch(() => null);
            if (stat?.isFile()) {
              await fs.mkdir(path.dirname(dstAbs), { recursive: true });
              await fs.copyFile(srcAbs, dstAbs);
            }
          }
        }
      } catch {
        // Clean HEAD worktree is still valid even if dirty overlay fails
      }

      logger.info('worktree', 'Created isolated git worktree for fork', {
        taskId,
        forkNodeId,
        worktreePath,
      });
      return { worktreePath };
    } catch (err) {
      logger.warn('worktree', 'Failed to create git worktree, falling back to main workspace', {
        taskId,
        forkNodeId,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  /**
   * Applies the changes produced inside a fork worktree back onto the main repository.
   */
  public async applyWorktreeToMain(
    mainRepoPath: string,
    worktreePath: string,
    artifactFiles?: ArtifactFile[],
  ): Promise<{ appliedFiles: string[]; deletedFiles: string[] }> {
    const appliedFiles: string[] = [];
    const deletedFiles: string[] = [];

    const writableArtifactFiles = (artifactFiles ?? []).filter((f) => f.role !== 'read');
    if (writableArtifactFiles.length > 0) {
      for (const f of writableArtifactFiles) {
        const srcAbs = resolveWorkspacePath(worktreePath, f.path).absPath;
        const dstAbs = resolveWorkspacePath(mainRepoPath, f.path).absPath;
        if (f.role === 'deleted') {
          await fs.rm(dstAbs, { force: true });
          deletedFiles.push(f.path);
        } else {
          const stat = await fs.stat(srcAbs).catch(() => null);
          if (stat?.isFile()) {
            await fs.mkdir(path.dirname(dstAbs), { recursive: true });
            await fs.copyFile(srcAbs, dstAbs);
            appliedFiles.push(f.path);
          }
        }
      }
    } else {
      // Fallback: inspect git status inside worktree
      const statusOut = await runGit(
        worktreePath,
        ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall'],
        8000,
      );
      for (const line of statusOut.split(/\r?\n/)) {
        if (line.length < 4) continue;
        const code = line.slice(0, 2);
        const raw = line.slice(3).trim();
        const arrowIdx = raw.indexOf(' -> ');
        const oldRel = arrowIdx >= 0 ? raw.slice(0, arrowIdx).trim().replace(/^"|"$/g, '') : null;
        const rel = (arrowIdx >= 0 ? raw.slice(arrowIdx + 4).trim() : raw).replace(/^"|"$/g, '');
        if (oldRel) {
          const oldDst = resolveWorkspacePath(mainRepoPath, oldRel).absPath;
          await fs.rm(oldDst, { force: true }).catch(() => {});
          deletedFiles.push(oldRel);
        }
        if (!rel) continue;
        const srcAbs = resolveWorkspacePath(worktreePath, rel).absPath;
        const dstAbs = resolveWorkspacePath(mainRepoPath, rel).absPath;
        if (code.includes('D')) {
          await fs.rm(dstAbs, { force: true });
          deletedFiles.push(rel);
        } else {
          const stat = await fs.stat(srcAbs).catch(() => null);
          if (stat?.isFile()) {
            await fs.mkdir(path.dirname(dstAbs), { recursive: true });
            await fs.copyFile(srcAbs, dstAbs);
            appliedFiles.push(rel);
          }
        }
      }
    }

    logger.info('worktree', 'Applied fork worktree changes to main repo', {
      mainRepoPath,
      worktreePath,
      appliedFiles,
      deletedFiles,
    });
    return { appliedFiles, deletedFiles };
  }

  public async removeWorktree(mainRepoPath: string, worktreePath: string): Promise<void> {
    try {
      await runGit(mainRepoPath, ['worktree', 'remove', '--force', worktreePath], 10000).catch(
        () => {},
      );
      await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => {});
      await runGit(mainRepoPath, ['worktree', 'prune'], 5000).catch(() => {});
    } catch {
      // Non-fatal
    }
  }

  public async cleanupTaskWorktrees(mainRepoPath: string | undefined, taskId: string): Promise<void> {
    const safeTask = taskId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const taskDir = path.join(this.worktreesRoot, safeTask);
    try {
      const entries = await fs.readdir(taskDir).catch(() => []);
      for (const entry of entries) {
        const wt = path.join(taskDir, entry);
        if (mainRepoPath) {
          await this.removeWorktree(mainRepoPath, wt);
        } else {
          await fs.rm(wt, { recursive: true, force: true }).catch(() => {});
        }
      }
      await fs.rm(taskDir, { recursive: true, force: true }).catch(() => {});
    } catch {
      // Non-fatal
    }
  }
}
