import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { ToolDefinition } from '@orkeva/core';
import { z } from 'zod';
import { DEFAULT_IGNORED_DIRS, globToRegExp, resolveWorkspacePath } from './path-guard.js';

const execFileAsync = promisify(execFile);

async function readRange(absPath: string, relPath: string, startLine?: number, endLine?: number) {
  const st = await fs.stat(absPath);
  const buf = await fs.readFile(absPath);
  if (buf.subarray(0, 4096).includes(0)) {
    return { path: relPath, size: st.size, isBinary: true, content: '[binary file omitted]', totalLines: 0 };
  }
  const lines = buf.toString('utf8').split(/\r?\n/);
  const start = Math.max(1, startLine ?? 1);
  const end = Math.min(lines.length, endLine ?? start + 299);
  const numbered = lines
    .slice(start - 1, end)
    .map((l, i) => `${start + i} | ${l}`)
    .join('\n');
  return {
    path: relPath,
    size: st.size,
    isBinary: false,
    startLine: start,
    endLine: end,
    totalLines: lines.length,
    hasMore: end < lines.length,
    content: numbered,
  };
}

export const readFileTool: ToolDefinition<{
  path?: string;
  startLine?: number;
  endLine?: number;
  files?: Array<{ path: string; startLine?: number; endLine?: number }>;
}> = {
  name: 'read_file',
  category: 'search',
  permission: 'read',
  description: 'Read one file (with line range) or batch-read multiple files in a single call.',
  descriptionZh: '读取单个文件行区间或单次批量读取多个文件（带行号、大小与二进制检测）',
  inputSchema: z.object({
    path: z.string().min(1).optional(),
    startLine: z.number().int().min(1).optional(),
    endLine: z.number().int().min(1).optional(),
    files: z
      .array(
        z.object({
          path: z.string().min(1),
          startLine: z.number().int().min(1).optional(),
          endLine: z.number().int().min(1).optional(),
        }),
      )
      .max(12)
      .optional(),
  }),
  summarizeArgs: (a) =>
    a.files?.length
      ? `${a.files.length} files`
      : `${a.path ?? '.'}${a.startLine ? `:${a.startLine}-${a.endLine ?? ''}` : ''}`,
  execute: async (input, ctx) => {
    if (input.files && input.files.length > 0) {
      const results = await Promise.all(
        input.files.map(async (item) => {
          try {
            const { absPath, relPath } = resolveWorkspacePath(
              ctx.repoPath,
              item.path,
              Boolean(ctx.allowOutsideWorkspace),
            );
            return await readRange(absPath, relPath, item.startLine, item.endLine);
          } catch (err) {
            return { path: item.path, error: err instanceof Error ? err.message : 'Read failed' };
          }
        }),
      );
      return { data: { results }, preview: `Read ${results.length} files` };
    }

    if (!input.path) {
      return { ok: false, error: 'Either path or files[] is required', preview: 'Missing path' };
    }
    const { absPath, relPath } = resolveWorkspacePath(
      ctx.repoPath,
      input.path,
      Boolean(ctx.allowOutsideWorkspace),
    );
    const res = await readRange(absPath, relPath, input.startLine, input.endLine);
    return {
      data: res,
      preview: res.isBinary
        ? `${relPath} (binary)`
        : `${relPath} L${res.startLine}-${res.endLine} / ${res.totalLines}`,
    };
  },
};

const SYMBOL_REGEX =
  '^\\s*(export\\s+)?(abstract\\s+|async\\s+|pub\\s+)?(class|interface|type|function|enum|def|func|fn|struct|trait)\\s+';

export const searchCodeTool: ToolDefinition<{
  query: string;
  mode: 'literal' | 'regex' | 'symbols';
  caseSensitive: boolean;
  glob?: string;
  path: string;
  maxResults: number;
}> = {
  name: 'search_code',
  category: 'search',
  permission: 'read',
  description: 'Blazing-fast ripgrep search supporting literal text, regex, and cross-repo code symbol definitions.',
  descriptionZh: '基于原生 ripgrep 的毫秒级代码搜索（支持字面量、正则与跨仓库函数/类/接口符号定位）',
  inputSchema: z.object({
    query: z.string().default(''),
    mode: z.enum(['literal', 'regex', 'symbols']).default('literal'),
    caseSensitive: z.boolean().default(false),
    glob: z.string().optional(),
    path: z.string().default('.'),
    maxResults: z.number().int().min(1).max(200).default(60),
  }),
  summarizeArgs: (a) =>
    a.mode === 'symbols'
      ? `symbols ${a.query || a.path}`
      : `grep "${a.query}"${a.glob ? ` (${a.glob})` : ''}`,
  execute: async (input, ctx) => {
    const { absPath } = resolveWorkspacePath(
      ctx.repoPath,
      input.path,
      Boolean(ctx.allowOutsideWorkspace),
    );
    const isSymbolMode = input.mode === 'symbols';
    if (!isSymbolMode && !input.query.trim()) {
      return { ok: false, error: 'query is required for literal/regex search', preview: 'Empty query' };
    }

    const effectivePattern = isSymbolMode
      ? input.query.trim()
        ? `${SYMBOL_REGEX}[A-Za-z0-9_$]*${input.query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`
        : `${SYMBOL_REGEX}[A-Za-z0-9_$]+`
      : input.query;

    // Fast path: native ripgrep --json
    try {
      const args = ['--json', '--max-count', String(input.maxResults)];
      if (input.mode === 'literal') args.push('--fixed-strings');
      if (!input.caseSensitive) args.push('--ignore-case');
      if (input.glob) args.push('--glob', input.glob);
      args.push('--', effectivePattern, absPath);

      const { stdout } = await execFileAsync('rg', args, {
        cwd: ctx.repoPath,
        timeout: 8000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });

      const matches: Array<{ file: string; line: number; text: string }> = [];
      for (const line of stdout.split('\n')) {
        if (!line.trim() || matches.length >= input.maxResults) continue;
        try {
          const parsed = JSON.parse(line) as {
            type?: string;
            data?: { path?: { text?: string }; line_number?: number; lines?: { text?: string } };
          };
          if (parsed.type === 'match' && parsed.data?.path?.text) {
            const rel = path.relative(ctx.repoPath, parsed.data.path.text).replace(/\\/g, '/');
            matches.push({
              file: rel,
              line: parsed.data.line_number ?? 1,
              text: (parsed.data.lines?.text ?? '').trimEnd().slice(0, 220),
            });
          }
        } catch {
          // ignore
        }
      }
      return {
        data: { engine: 'ripgrep', mode: input.mode, matches },
        preview: `${matches.length} matches (rg)`,
      };
    } catch (err) {
      const code = (err as { code?: number | string })?.code;
      if (code === 1) {
        return { data: { engine: 'ripgrep', mode: input.mode, matches: [] }, preview: '0 matches' };
      }
    }

    // Pure Node fallback if rg binary is not installed
    const regex = new RegExp(
      input.mode === 'literal'
        ? effectivePattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        : effectivePattern,
      input.caseSensitive ? 'g' : 'gi',
    );
    const globRe = input.glob ? globToRegExp(input.glob) : null;
    const matches: Array<{ file: string; line: number; text: string }> = [];

    const walk = async (dir: string, depth: number) => {
      if (depth > 8 || matches.length >= input.maxResults) return;
      const dirents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const d of dirents) {
        if (matches.length >= input.maxResults) break;
        if (d.isDirectory() && DEFAULT_IGNORED_DIRS.has(d.name)) continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          await walk(full, depth + 1);
        } else if (d.isFile()) {
          const rel = path.relative(ctx.repoPath, full).replace(/\\/g, '/');
          if (globRe && !globRe.test(rel)) continue;
          const st = await fs.stat(full).catch(() => null);
          if (!st || st.size > 512 * 1024) continue;
          const text = await fs.readFile(full, 'utf8').catch(() => '');
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length && matches.length < input.maxResults; i++) {
            regex.lastIndex = 0;
            if (regex.test(lines[i]!)) {
              matches.push({ file: rel, line: i + 1, text: lines[i]!.trimEnd().slice(0, 220) });
            }
          }
        }
      }
    };

    const st = await fs.stat(absPath);
    if (st.isFile()) {
      const rel = path.relative(ctx.repoPath, absPath).replace(/\\/g, '/');
      const lines = (await fs.readFile(absPath, 'utf8')).split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < input.maxResults; i++) {
        regex.lastIndex = 0;
        if (regex.test(lines[i]!)) {
          matches.push({ file: rel, line: i + 1, text: lines[i]!.trimEnd().slice(0, 220) });
        }
      }
    } else {
      await walk(absPath, 0);
    }

    return {
      data: { engine: 'node-fallback', mode: input.mode, matches },
      preview: `${matches.length} matches`,
    };
  },
};

export const READ_SEARCH_TOOLS = [readFileTool, searchCodeTool];
