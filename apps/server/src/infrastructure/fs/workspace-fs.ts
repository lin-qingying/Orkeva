import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { WorkspaceFsPort } from '@orkeva/core';
import type { DirectoryEntry } from '@orkeva/shared';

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

  public async listDirectory(dirPath: string, relativeSubpath = ''): Promise<DirectoryEntry[]> {
    const root = path.resolve(dirPath);
    const target = path.resolve(root, relativeSubpath);
    if (!target.startsWith(root)) {
      throw new Error('Path traversal outside workspace root is denied');
    }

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
   * Lists directories on the local machine for the built-in Folder Picker modal.
   */
  public async browseLocalFolders(basePath?: string): Promise<{
    currentPath: string;
    parentPath: string | null;
    folders: Array<{ name: string; path: string }>;
  }> {
    const startPath = basePath?.trim() ? path.resolve(basePath) : os.homedir();
    const dirents = await fs.readdir(startPath, { withFileTypes: true }).catch(() => []);
    const folders = dirents
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !IGNORED_NAMES.has(d.name))
      .map((d) => ({
        name: d.name,
        path: path.join(startPath, d.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 80);

    const parsedParent = path.dirname(startPath);
    const parentPath = parsedParent !== startPath ? parsedParent : null;

    return { currentPath: startPath, parentPath, folders };
  }

  public async searchFiles(rootPath: string, query: string, limit = 25): Promise<string[]> {
    const root = path.resolve(rootPath);
    const results: string[] = [];
    const lowerQ = query.trim().toLowerCase();

    const walk = async (dir: string, depth: number) => {
      if (results.length >= limit || depth > 5) return;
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
    const target = path.resolve(root, relativePath);
    if (!target.startsWith(root)) return null;
    try {
      const content = await fs.readFile(target, 'utf8');
      return content.split('\n').slice(0, maxLines).join('\n');
    } catch {
      return null;
    }
  }
}
