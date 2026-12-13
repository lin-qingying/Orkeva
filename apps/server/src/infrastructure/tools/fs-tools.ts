import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ToolDefinition } from '@orkeva/core';
import { z } from 'zod';
import { DEFAULT_IGNORED_DIRS, globToRegExp, resolveWorkspacePath } from './path-guard.js';

const execFileAsync = promisify(execFile);

export const listDirTool: ToolDefinition<{
  path: string;
  depth: number;
  includeHidden: boolean;
  maxEntries: number;
}> = {
  name: 'list_dir',
  category: 'filesystem',
  permission: 'read',
  description: 'List directory entries with depth control and file sizes (auto-ignores node_modules/.git/dist).',
  descriptionZh: '列出目录结构与文件大小（支持递归深度，自动忽略构建与依赖目录）',
  inputSchema: z.object({
    path: z.string().default('.'),
    depth: z.number().int().min(1).max(4).default(1),
    includeHidden: z.boolean().default(false),
    maxEntries: z.number().int().min(1).max(500).default(200),
  }),
  summarizeArgs: (a) => `${a.path}${a.depth > 1 ? ` (depth ${a.depth})` : ''}`,
  execute: async (input, ctx) => {
    const { absPath, relPath } = resolveWorkspacePath(
      ctx.repoPath,
      input.path,
      Boolean(ctx.allowOutsideWorkspace),
    );
    const entries: Array<{ path: string; kind: 'file' | 'dir'; size?: number }> = [];
    let truncated = false;

    const walk = async (dir: string, curDepth: number) => {
      if (entries.length >= input.maxEntries) {
        truncated = true;
        return;
      }
      const dirents = await fs.readdir(dir, { withFileTypes: true });
      dirents.sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });

      for (const d of dirents) {
        if (entries.length >= input.maxEntries) {
          truncated = true;
          return;
        }
        if (!input.includeHidden && d.name.startsWith('.')) continue;
        if (d.isDirectory() && DEFAULT_IGNORED_DIRS.has(d.name)) continue;

        const full = path.join(dir, d.name);
        const rel = path.relative(ctx.repoPath, full).replace(/\\/g, '/');
        if (d.isDirectory()) {
          entries.push({ path: `${rel}/`, kind: 'dir' });
          if (curDepth < input.depth) await walk(full, curDepth + 1);
        } else if (d.isFile()) {
          const st = await fs.stat(full).catch(() => null);
          entries.push({ path: rel, kind: 'file', size: st?.size });
        }
      }
    };

    await walk(absPath, 1);
    return {
      data: { root: relPath, entries, truncated },
      preview: `${entries.length} entries in ${relPath}${truncated ? ' (truncated)' : ''}`,
    };
  },
};

export const findFilesTool: ToolDefinition<{
  pattern: string;
  basePath: string;
  maxResults: number;
}> = {
  name: 'find_files',
  category: 'filesystem',
  permission: 'read',
  description: 'Fast .gitignore-aware file finder using ripgrep (--files) with native Node fallback.',
  descriptionZh: '高速文件查找（优先调用原生 ripgrep --files 自动遵守 .gitignore，毫秒级响应大仓库）',
  inputSchema: z.object({
    pattern: z.string().min(1),
    basePath: z.string().default('.'),
    maxResults: z.number().int().min(1).max(300).default(100),
  }),
  summarizeArgs: (a) => a.pattern,
  execute: async (input, ctx) => {
    const { absPath } = resolveWorkspacePath(
      ctx.repoPath,
      input.basePath,
      Boolean(ctx.allowOutsideWorkspace),
    );

    // Fast path: native ripgrep --files (10-50x faster on large repos & respects .gitignore)
    try {
      const { stdout } = await execFileAsync(
        'rg',
        ['--files', '--glob', input.pattern, absPath],
        {
          cwd: ctx.repoPath,
          timeout: 6000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      const rawPaths = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((p) => path.relative(ctx.repoPath, path.resolve(ctx.repoPath, p)).replace(/\\/g, '/'));

      const files = rawPaths.slice(0, input.maxResults);
      return {
        data: { engine: 'ripgrep', pattern: input.pattern, files, totalMatched: rawPaths.length },
        preview: `${files.length} files matched "${input.pattern}" (rg)`,
      };
    } catch (err) {
      // Exit code 1 from rg means zero matches (not missing rg binary)
      const code = (err as { code?: number | string })?.code;
      if (code === 1) {
        return {
          data: { engine: 'ripgrep', pattern: input.pattern, files: [], totalMatched: 0 },
          preview: `0 files matched "${input.pattern}"`,
        };
      }
    }

    // Fallback: pure Node walk when rg is unavailable
    const matcher = globToRegExp(input.pattern);
    const matches: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (depth > 10 || matches.length >= input.maxResults) return;
      const dirents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const d of dirents) {
        if (matches.length >= input.maxResults) break;
        if (d.isDirectory() && DEFAULT_IGNORED_DIRS.has(d.name)) continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          await walk(full, depth + 1);
        } else if (d.isFile()) {
          const relFromBase = path.relative(absPath, full).replace(/\\/g, '/');
          const relFromRoot = path.relative(ctx.repoPath, full).replace(/\\/g, '/');
          if (matcher.test(relFromBase) || matcher.test(relFromRoot)) {
            matches.push(relFromRoot);
          }
        }
      }
    };

    await walk(absPath, 0);
    return {
      data: { engine: 'node-fallback', pattern: input.pattern, files: matches, totalMatched: matches.length },
      preview: `${matches.length} files matched "${input.pattern}"`,
    };
  },
};

export const manageFileTool: ToolDefinition<{
  action: 'mkdir' | 'move' | 'copy' | 'delete';
  path: string;
  destination?: string;
  recursive: boolean;
}> = {
  name: 'manage_file',
  category: 'filesystem',
  permission: 'write',
  description: 'Safe workspace file operations: mkdir, move/rename, copy, or delete.',
  descriptionZh: '安全执行工作区文件操作（新建目录、移动/重命名、复制、删除，防越界与删根目录）',
  inputSchema: z.object({
    action: z.enum(['mkdir', 'move', 'copy', 'delete']),
    path: z.string().min(1),
    destination: z.string().optional(),
    recursive: z.boolean().default(false),
  }),
  summarizeArgs: (a) => `${a.action} ${a.path}${a.destination ? ` -> ${a.destination}` : ''}`,
  execute: async (input, ctx) => {
    const src = resolveWorkspacePath(ctx.repoPath, input.path, Boolean(ctx.allowOutsideWorkspace));
    if (input.action === 'mkdir') {
      await fs.mkdir(src.absPath, { recursive: true });
      return { data: { path: src.relPath }, preview: `Created directory ${src.relPath}` };
    }
    if (input.action === 'delete') {
      if (src.relPath === '.') {
        return { ok: false, error: 'Refusing to delete workspace root', preview: 'Blocked root delete' };
      }
      await fs.rm(src.absPath, { recursive: input.recursive, force: false });
      return { data: { deleted: src.relPath }, preview: `Deleted ${src.relPath}` };
    }
    if (!input.destination) {
      return { ok: false, error: 'destination is required for move/copy', preview: 'Missing destination' };
    }
    const dst = resolveWorkspacePath(
      ctx.repoPath,
      input.destination,
      Boolean(ctx.allowOutsideWorkspace),
    );
    await fs.mkdir(path.dirname(dst.absPath), { recursive: true });
    if (input.action === 'move') {
      await fs.rename(src.absPath, dst.absPath);
      return { data: { from: src.relPath, to: dst.relPath }, preview: `Moved ${src.relPath} -> ${dst.relPath}` };
    }
    await fs.cp(src.absPath, dst.absPath, { recursive: input.recursive });
    return { data: { from: src.relPath, to: dst.relPath }, preview: `Copied ${src.relPath} -> ${dst.relPath}` };
  },
};

export const FS_TOOLS = [listDirTool, findFilesTool, manageFileTool];
