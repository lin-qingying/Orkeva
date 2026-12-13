import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WorkspaceFsPort } from '@orkeva/core';
import type { DirectoryEntry } from '@orkeva/shared';
import { resolveWorkspacePath } from '../tools/path-guard.js';

const execFileAsync = promisify(execFile);

const IGNORED_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  '.next',
  '.turbo',
  'target',
  '.venv',
  '__pycache__',
  '.vite',
]);

const INSTRUCTION_DOCS = ['CLAUDE.md', 'AGENTS.md', 'README.md', '.cursorrules'];

async function listWindowsDriveRoots(): Promise<Array<{ name: string; path: string }>> {
  const drives: Array<{ name: string; path: string }> = [];
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  await Promise.all(
    Array.from(letters).map(async (ch) => {
      const root = `${ch}:\\`;
      try {
        await fs.access(root);
        drives.push({ name: `${ch}:`, path: root });
      } catch {
        // drive does not exist
      }
    }),
  );
  return drives.sort((a, b) => a.name.localeCompare(b.name));
}

export class LocalWorkspaceFs implements WorkspaceFsPort {
  public async existsDirectory(dirPath: string): Promise<boolean> {
    try {
      const stat = await fs.stat(dirPath);
      return stat.isDirectory();
    } catch {
      return false;
    }
  }

  public async listDirectory(dirPath: string, relativeSubpath = ''): Promise<DirectoryEntry[]> {
    const root = path.resolve(dirPath);
    // Strict separator & case-safe containment check (blocks sibling-prefix traversal!)
    const { absPath: target } = resolveWorkspacePath(root, relativeSubpath || '.');

    const dirents = await fs.readdir(target, { withFileTypes: true });
    const entries: DirectoryEntry[] = [];

    for (const d of dirents) {
      if (IGNORED_NAMES.has(d.name)) continue;
      const fullPath = path.join(target, d.name);
      const rel = path.relative(root, fullPath).replace(/\\/g, '/');
      entries.push({
        name: d.name,
        path: fullPath,
        relativePath: rel,
        kind: d.isDirectory() ? 'directory' : 'file',
      });
    }

    return entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  /**
   * Lists directories on the local machine for the built-in Folder Picker modal,
   * including Windows drive roots (`C:\`, `D:\`, ...) so users can switch disks cleanly.
   */
  public async browseLocalFolders(basePath?: string): Promise<{
    currentPath: string;
    parentPath: string | null;
    folders: Array<{ name: string; path: string }>;
    drives?: Array<{ name: string; path: string }>;
  }> {
    const drives = process.platform === 'win32' ? await listWindowsDriveRoots() : undefined;

    if (process.platform === 'win32' && basePath === '__DRIVES__') {
      return {
        currentPath: '__DRIVES__',
        parentPath: null,
        folders: drives ?? [],
        drives,
      };
    }

    const startPath = basePath?.trim() ? path.resolve(basePath) : os.homedir();
    const dirents = await fs.readdir(startPath, { withFileTypes: true }).catch(() => []);
    const folders = dirents
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !IGNORED_NAMES.has(d.name))
      .map((d) => ({
        name: d.name,
        path: path.join(startPath, d.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 120);

    const parsedParent = path.dirname(startPath);
    const parentPath =
      parsedParent !== startPath
        ? parsedParent
        : process.platform === 'win32'
          ? '__DRIVES__'
          : null;

    return { currentPath: startPath, parentPath, folders, drives };
  }

  public async searchFiles(rootPath: string, query: string, limit = 25): Promise<string[]> {
    const root = path.resolve(rootPath);
    const lowerQ = query.trim().toLowerCase();

    // Fast path: native ripgrep --files (.gitignore-aware & handles deep monorepos cleanly!)
    try {
      const { stdout } = await execFileAsync('rg', ['--files'], {
        cwd: root,
        timeout: 4000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      const allFiles = stdout
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/\\/g, '/'))
        .filter(Boolean);

      if (!lowerQ) return allFiles.slice(0, limit);

      // Prioritize basename matches before deep path matches
      const exactBase: string[] = [];
      const partial: string[] = [];
      for (const f of allFiles) {
        const lowerF = f.toLowerCase();
        if (!lowerF.includes(lowerQ)) continue;
        const base = lowerF.slice(lowerF.lastIndexOf('/') + 1);
        if (base.includes(lowerQ)) exactBase.push(f);
        else partial.push(f);
        if (exactBase.length >= limit) break;
      }
      return [...exactBase, ...partial].slice(0, limit);
    } catch {
      // Fall back to pure Node walk when rg is unavailable
    }

    const results: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (results.length >= limit || depth > 8) return;
      const dirents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const d of dirents) {
        if (results.length >= limit) break;
        if (IGNORED_NAMES.has(d.name)) continue;
        const full = path.join(dir, d.name);
        if (d.isDirectory()) {
          await walk(full, depth + 1);
        } else {
          const rel = path.relative(root, full).replace(/\\/g, '/');
          if (!lowerQ || rel.toLowerCase().includes(lowerQ)) {
            results.push(rel);
          }
        }
      }
    };

    await walk(root, 0);
    return results;
  }

  public async detectInstructionDocs(rootPath: string): Promise<string[]> {
    const root = path.resolve(rootPath);
    const found: string[] = [];
    for (const doc of INSTRUCTION_DOCS) {
      try {
        const stat = await fs.stat(path.join(root, doc));
        if (stat.isFile()) found.push(doc);
      } catch {
        // ignore missing
      }
    }
    return found;
  }

  public async readFileSnippet(
    rootPath: string,
    relativePath: string,
    maxLines = 80,
  ): Promise<string | null> {
    const root = path.resolve(rootPath);
    let target: string;
    try {
      // Strict containment check prevents sibling-prefix escape
      target = resolveWorkspacePath(root, relativePath).absPath;
    } catch {
      return null;
    }
    try {
      const buf = await fs.readFile(target);
      if (buf.subarray(0, 4096).includes(0)) return '[binary file omitted]';
      return buf.toString('utf8').split(/\r?\n/).slice(0, maxLines).join('\n');
    } catch {
      return null;
    }
  }
}
