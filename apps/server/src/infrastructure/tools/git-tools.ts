import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ToolDefinition } from '@orkeva/core';
import { z } from 'zod';

const execFileAsync = promisify(execFile);

async function runGitArgv(repoPath: string, args: string[], timeoutMs = 8000): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repoPath,
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

export const gitInspectTool: ToolDefinition<{
  action: 'status' | 'diff' | 'log' | 'show' | 'blame' | 'branches';
  staged: boolean;
  ref?: string;
  path?: string;
  limit: number;
  maxChars: number;
}> = {
  name: 'git_inspect',
  category: 'git',
  permission: 'read',
  description:
    'Unified structured read-only Git tool: status, diff, log, show, blame, or branches (zero shell escaping).',
  descriptionZh: '统一只读 Git 检视工具（支持 status / diff / log / show / blame / branches）',
  inputSchema: z.object({
    action: z.enum(['status', 'diff', 'log', 'show', 'blame', 'branches']).default('status'),
    staged: z.boolean().default(false),
    ref: z.string().optional(),
    path: z.string().optional(),
    limit: z.number().int().min(1).max(50).default(15),
    maxChars: z.number().int().min(500).max(120000).default(24000),
  }),
  summarizeArgs: (a) => `git ${a.action}${a.ref ? ` ${a.ref}` : ''}${a.path ? ` ${a.path}` : ''}`,
  execute: async (input, ctx) => {
    switch (input.action) {
      case 'status': {
        const [branchOut, porcelain] = await Promise.all([
          runGitArgv(ctx.repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
          runGitArgv(ctx.repoPath, ['status', '--porcelain']),
        ]);
        const files = porcelain
          .split(/\r?\n/)
          .filter((l) => l.length >= 4)
          .map((l) => ({ indexStatus: l[0]!, worktreeStatus: l[1]!, path: l.slice(3).trim() }));
        const branch = branchOut.trim();
        return {
          data: { branch, clean: files.length === 0, files },
          preview: `${branch} · ${files.length === 0 ? 'clean' : `${files.length} changed`}`,
        };
      }

      case 'diff': {
        const args = ['diff', '--no-color'];
        if (input.staged) args.push('--staged');
        if (input.ref) args.push(input.ref);
        if (input.path) args.push('--', input.path);
        const raw = await runGitArgv(ctx.repoPath, args);
        const truncated = raw.length > input.maxChars;
        return {
          data: { diff: truncated ? `${raw.slice(0, input.maxChars)}\n... [truncated]` : raw, truncated },
          preview: raw.length === 0 ? 'No diff' : `${raw.split('\n').length} diff lines`,
        };
      }

      case 'log': {
        const args = ['log', '-n', String(input.limit), '--format=%H%x1f%h%x1f%an%x1f%ai%x1f%s'];
        if (input.ref) args.push(input.ref);
        if (input.path) args.push('--', input.path);
        const out = await runGitArgv(ctx.repoPath, args);
        const commits = out
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => {
            const [hash, shortHash, author, date, subject] = line.split('\x1f');
            return { hash, shortHash, author, date, subject };
          });
        return { data: { commits }, preview: `${commits.length} commits` };
      }

      case 'show': {
        const target = input.ref || 'HEAD';
        const raw = await runGitArgv(ctx.repoPath, ['show', '--no-color', target]);
        const truncated = raw.length > input.maxChars;
        return {
          data: { content: truncated ? raw.slice(0, input.maxChars) : raw, truncated },
          preview: `git show ${target}`,
        };
      }

      case 'blame': {
        if (!input.path) {
          return { ok: false, error: 'path is required for blame', preview: 'Missing path' };
        }
        const raw = await runGitArgv(ctx.repoPath, ['blame', '--line-porcelain', input.path]);
        const truncated = raw.length > input.maxChars;
        return {
          data: { content: truncated ? raw.slice(0, input.maxChars) : raw, truncated },
          preview: `git blame ${input.path}`,
        };
      }

      case 'branches': {
        const out = await runGitArgv(ctx.repoPath, ['branch', '-a']);
        const branches = out
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        return { data: { branches }, preview: `${branches.length} branches` };
      }
    }
  },
};

export const gitCheckpointTool: ToolDefinition<{
  action: 'create' | 'restore_file';
  ref?: string;
  filePath?: string;
}> = {
  name: 'git_checkpoint',
  category: 'git',
  permission: 'write',
  description: 'Create a non-destructive lightweight git snapshot ref, or restore a single file from a snapshot.',
  descriptionZh: '创建无侵入式轻量 Git 快照引用，或将单个文件一键回退至指定快照',
  inputSchema: z.object({
    action: z.enum(['create', 'restore_file']).default('create'),
    ref: z.string().optional(),
    filePath: z.string().optional(),
  }),
  summarizeArgs: (a) =>
    a.action === 'create' ? 'git checkpoint create' : `restore ${a.filePath ?? ''}`,
  execute: async (input, ctx) => {
    if (input.action === 'create') {
      const stashHash = (await runGitArgv(ctx.repoPath, ['stash', 'create'])).trim();
      const headHash = (await runGitArgv(ctx.repoPath, ['rev-parse', '--short', 'HEAD'])).trim();
      const checkpointRef = stashHash || headHash;
      return {
        data: { checkpointRef, hasDirtyChanges: Boolean(stashHash) },
        preview: `Checkpoint ${checkpointRef.slice(0, 8)}`,
      };
    }
    if (!input.filePath) {
      return { ok: false, error: 'filePath is required for restore_file', preview: 'Missing filePath' };
    }
    const targetRef = input.ref || 'HEAD';
    await runGitArgv(ctx.repoPath, ['checkout', targetRef, '--', input.filePath]);
    return {
      data: { restored: input.filePath, ref: targetRef },
      preview: `Restored ${input.filePath} from ${targetRef}`,
    };
  },
};

export const GIT_TOOLS = [gitInspectTool, gitCheckpointTool];
