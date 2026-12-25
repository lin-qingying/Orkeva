import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WorkspaceDirectoryIdentity, WorkspaceFsPort } from '@orkeva/core';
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

export class LocalWorkspaceFs implements WorkspaceFsPort {
  public async existsDirectory(dirPath: string): Promise<boolean> {
    try {
      const stat = await fs.stat(dirPath);
      return stat.isDirectory();
    } catch {
      return false;
    }
  }

  public async resolveDirectoryIdentity(dirPath: string): Promise<WorkspaceDirectoryIdentity | null> {
    try {
      const canonicalPath = await fs.realpath(dirPath);
      const stat = await fs.stat(canonicalPath, { bigint: true });
      if (!stat.isDirectory()) return null;
      // On case-insensitive and aliasing filesystems the device/file ID can
      // disambiguate spelling without assuming every Windows volume folds case.
      const fileIdentity = stat.dev !== 0n && stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : undefined;
      return { canonicalPath, fileIdentity };
    } catch {
      return null;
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
