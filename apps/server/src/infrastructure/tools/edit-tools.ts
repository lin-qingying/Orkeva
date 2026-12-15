import fs from 'node:fs/promises';
import path from 'node:path';
import type { ToolDefinition } from '@orkeva/core';
import { z } from 'zod';
import { resolveWorkspacePath } from './path-guard.js';

export const writeFileTool: ToolDefinition<{
  path: string;
  content: string;
  createDirs: boolean;
}> = {
  name: 'write_file',
  category: 'edit',
  permission: 'write',
  description: 'Create a new file or overwrite an existing file inside the workspace.',
  descriptionZh: '创建或覆写工作区文件（自动创建父目录，零转义风险）',
  inputSchema: z.object({
    path: z.string().min(1),
    content: z.string(),
    createDirs: z.boolean().default(true),
  }),
  summarizeArgs: (a) => `write ${a.path}`,
  execute: async (input, ctx) => {
    const { absPath, relPath } = resolveWorkspacePath(
      ctx.repoPath,
      input.path,
      Boolean(ctx.allowOutsideWorkspace),
    );
    if (input.createDirs) {
      await fs.mkdir(path.dirname(absPath), { recursive: true });
    }
    await fs.writeFile(absPath, input.content, 'utf8');
    const lines = input.content.split(/\r?\n/).length;
    return {
      data: { path: relPath, lines, bytes: Buffer.byteLength(input.content, 'utf8') },
      preview: `Wrote ${relPath} (${lines} lines)`,
    };
  },
};

export const editFileTool: ToolDefinition<{
  path: string;
  target?: string;
  replacement?: string;
  replaceAll: boolean;
  edits?: Array<{ target: string; replacement: string }>;
  insertAtLine?: number;
  insertPosition: 'before' | 'after';
  insertContent?: string;
}> = {
  name: 'edit_file',
  category: 'edit',
  permission: 'write',
  description:
    'Precision file editor supporting single replacement, atomic multi-hunk edits[], or exact line insertion.',
  descriptionZh: '统一精确编辑工具（支持单处替换、多处原子替换 edits[] 与按行号插入）',
  inputSchema: z.object({
    path: z.string().min(1),
    target: z.string().min(1).optional(),
    replacement: z.string().optional(),
    replaceAll: z.boolean().default(false),
    edits: z
      .array(
        z.object({
          target: z.string().min(1),
          replacement: z.string(),
        }),
      )
      .max(30)
      .optional(),
    insertAtLine: z.number().int().min(1).optional(),
    insertPosition: z.enum(['before', 'after']).default('after'),
    insertContent: z.string().optional(),
  }),
  summarizeArgs: (a) =>
    a.edits?.length
      ? `edit ${a.path} (${a.edits.length} hunks)`
      : a.insertAtLine
        ? `insert ${a.path}:${a.insertAtLine}`
        : `edit ${a.path}`,
  execute: async (input, ctx) => {
    const { absPath, relPath } = resolveWorkspacePath(
      ctx.repoPath,
      input.path,
      Boolean(ctx.allowOutsideWorkspace),
    );
    const original = await fs.readFile(absPath, 'utf8');

    // Mode 1: Exact line insertion
    if (input.insertAtLine != null && input.insertContent !== undefined) {
      const eol = original.includes('\r\n') ? '\r\n' : '\n';
      const lines = original.split(/\r?\n/);
      const idx =
        input.insertPosition === 'before'
          ? Math.max(0, Math.min(lines.length, input.insertAtLine - 1))
          : Math.max(0, Math.min(lines.length, input.insertAtLine));
      const added = input.insertContent.split(/\r?\n/);
      lines.splice(idx, 0, ...added);
      await fs.writeFile(absPath, lines.join(eol), 'utf8');
      return {
        data: { path: relPath, insertedLines: added.length, atLine: idx + 1 },
        preview: `Inserted ${added.length} lines in ${relPath} at L${idx + 1}`,
      };
    }

    // Mode 2: Atomic multi-hunk edits[]
    if (input.edits && input.edits.length > 0) {
      for (let i = 0; i < input.edits.length; i++) {
        const e = input.edits[i]!;
        const count = original.split(e.target).length - 1;
        if (count !== 1) {
          return {
            ok: false,
            error: `Edit #${i + 1} matched ${count} times in ${relPath} (must match exactly once)`,
            preview: `Atomic check failed at edit #${i + 1}`,
          };
        }
      }
      let next = original;
      for (const e of input.edits) next = next.replace(e.target, () => e.replacement);
      await fs.writeFile(absPath, next, 'utf8');
      return {
        data: { path: relPath, applied: input.edits.length },
        preview: `Applied ${input.edits.length} edits to ${relPath}`,
      };
    }

    // Mode 3: Single exact target/replacement
    if (!input.target || input.replacement === undefined) {
      return {
        ok: false,
        error: 'Provide target+replacement, edits[], or insertAtLine+insertContent',
        preview: 'Missing edit parameters',
      };
    }

    const count = original.split(input.target).length - 1;
    if (count === 0) {
      return { ok: false, error: `Target text not found in ${relPath}`, preview: `Target not found in ${relPath}` };
    }
    if (count > 1 && !input.replaceAll) {
      return {
        ok: false,
        error: `Target matched ${count} times in ${relPath}. Include more context or set replaceAll: true.`,
        preview: `Ambiguous target (${count} matches)`,
      };
    }

    const repl = input.replacement;
    const updated = input.replaceAll
      ? original.split(input.target).join(repl)
      : original.replace(input.target, () => repl);
    await fs.writeFile(absPath, updated, 'utf8');
    return {
      data: { path: relPath, replacements: input.replaceAll ? count : 1 },
      preview: `Edited ${relPath} (${input.replaceAll ? count : 1} replacement)`,
    };
  },
};

export const EDIT_TOOLS = [writeFileTool, editFileTool];
