import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitPort } from '@orkeva/core';
import type { ProjectGitStatus, WorkspaceGitFileChange } from '@orkeva/shared';

const execFileAsync = promisify(execFile);

export class LocalGitClient implements GitPort {
  private async runGit(repoPath: string, args: string[]): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync('git', args, {
        cwd: repoPath,
        timeout: 4000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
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

    const [branchOut, porcelainOut, remoteOut] = await Promise.all([
      this.runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
      this.runGit(repoPath, ['status', '--porcelain']),
      this.runGit(repoPath, ['remote', 'get-url', 'origin']),
    ]);

    const lines = (porcelainOut ?? '')
      .split('\n')
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);

    return {
      isGitRepo: true,
      branch: branchOut?.trim() || 'HEAD',
      dirtyCount: lines.length,
      ahead: 0,
      behind: 0,
      remoteUrl: remoteOut?.trim() || undefined,
    };
  }

  public async listChangedFiles(repoPath: string): Promise<WorkspaceGitFileChange[]> {
    const out = await this.runGit(repoPath, ['status', '--porcelain']);
    if (!out) return [];
    const results: WorkspaceGitFileChange[] = [];
    for (const line of out.split('\n')) {
      if (line.length < 4) continue;
      const x = line[0] ?? ' ';
      const y = line[1] ?? ' ';
      const filePath = line.slice(3).trim();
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

  public async getUnifiedDiff(repoPath: string): Promise<string> {
    const diff = await this.runGit(repoPath, ['diff', '--no-color']);
    return diff ?? '';
  }
}
