import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitPort } from '@orkeva/core';
import type { ProjectGitStatus, WorkspaceGitFileChange } from '@orkeva/shared';
import { buildUnifiedFileDiff } from '../../engine/diff-utils.js';

const execFileAsync = promisify(execFile);

export class LocalGitClient implements GitPort {
  private async runGit(repoPath: string, args: string[]): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync('git', args, {
        cwd: repoPath,
        timeout: 5000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      return stdout;
    } catch {
      return null;
    }
  }

  public async getStatus(repoPath: string): Promise<ProjectGitStatus> {
    const inside = await this.runGit(repoPath, ['rev-parse', '--is-inside-work-tree']);
    if (!inside || inside.trim() !== 'true') {
      return { isGitRepo: false, dirtyCount: 0, ahead: 0, behind: 0 };
    }

    const [branchOut, porcelainOut, remoteOut, lrOut] = await Promise.all([
      this.runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
      this.runGit(repoPath, ['status', '--porcelain', '-uall']),
      this.runGit(repoPath, ['remote', 'get-url', 'origin']),
      this.runGit(repoPath, ['rev-list', '--left-right', '--count', '@{u}...HEAD']),
    ]);

    const lines = (porcelainOut ?? '')
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);

    let behind = 0;
    let ahead = 0;
    if (lrOut) {
      const parts = lrOut.trim().split(/\s+/);
      behind = Number(parts[0]) || 0;
      ahead = Number(parts[1]) || 0;
    }

    return {
      isGitRepo: true,
      branch: branchOut?.trim() || 'HEAD',
      dirtyCount: lines.length,
      ahead,
      behind,
      remoteUrl: remoteOut?.trim() || undefined,
    };
  }

  public async listChangedFiles(repoPath: string): Promise<WorkspaceGitFileChange[]> {
    const out = await this.runGit(repoPath, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall']);
    if (!out) return [];
    const results: WorkspaceGitFileChange[] = [];
    for (const line of out.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const x = line[0] ?? ' ';
      const y = line[1] ?? ' ';
      let raw = line.slice(3).trim();
      const arrowIdx = raw.indexOf(' -> ');
      if (arrowIdx >= 0) raw = raw.slice(arrowIdx + 4).trim();
      const filePath = raw.replace(/^"|"$/g, '');
      const rawCode = x !== ' ' ? x : y;
      const status: WorkspaceGitFileChange['status'] =
        rawCode === '?'
          ? '?'
          : rawCode === 'A'
            ? 'A'
            : rawCode === 'D'
              ? 'D'
              : rawCode === 'R'
                ? 'R'
                : 'M';
      results.push({
        path: filePath,
        status,
        staged: x !== ' ' && x !== '?',
      });
    }
    return results;
  }

  /**
   * Returns complete working-tree unified diff including staged changes, unstaged
   * tracked changes, AND newly created untracked files.
   */
  public async getUnifiedDiff(repoPath: string): Promise<string> {
    // `git diff HEAD` captures both staged and unstaged changes against HEAD;
    // fallback to `git diff` on brand-new repos with no commits yet.
    const trackedDiff =
      (await this.runGit(repoPath, ['diff', '--no-color', 'HEAD'])) ??
      (await this.runGit(repoPath, ['diff', '--no-color'])) ??
      '';

    const patches: string[] = [];
    if (trackedDiff.trim()) {
      const cappedTracked =
        trackedDiff.length > 55_000
          ? `${trackedDiff.slice(0, 55_000)}\n... [tracked diff truncated]`
          : trackedDiff.trimEnd();
      patches.push(cappedTracked);
    }

    // Append synthesized unified diffs for untracked new files
    const statusOut = await this.runGit(repoPath, ['-c', 'core.quotepath=false', 'status', '--porcelain', '-uall']);
    if (statusOut) {
      let untrackedCount = 0;
      for (const line of statusOut.split(/\r?\n/)) {
        if (!line.startsWith('?? ') || untrackedCount >= 25) continue;
        const rel = line.slice(3).trim().replace(/^"|"$/g, '');
        if (!rel) continue;
        try {
          const abs = path.resolve(repoPath, rel);
          const stat = await fs.stat(abs);
          if (!stat.isFile() || stat.size > 256 * 1024) continue;
          const buf = await fs.readFile(abs);
          if (buf.subarray(0, 4096).includes(0)) continue;
          const diff = buildUnifiedFileDiff(rel, null, buf.toString('utf8'));
          if (diff) {
            patches.push(diff.patch);
            untrackedCount++;
          }
        } catch {
          // ignore unreadable untracked file
        }
      }
    }

    const combined = patches.join('\n\n');
    return combined.length > 80_000 ? `${combined.slice(0, 80_000)}\n... [truncated]` : combined;
  }

  public async pruneWorktrees(repoPath: string): Promise<void> {
    await this.runGit(repoPath, ['worktree', 'prune']);
  }
}
