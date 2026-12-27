import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { WorkspaceDirectoryIdentity, WorkspaceFilePreview, WorkspaceFsPort } from '@orkeva/core';
import type { DirectoryEntry } from '@orkeva/shared';
import { resolveWorkspacePath } from '../tools/path-guard.js';

const execFileAsync = promisify(execFile);
const SNIPPET_CHAR_CEILING = 65_536;
const BINARY_SAMPLE_BYTES = 4096;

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
    maxChars?: number,
  ): Promise<string | null> {
    return (await this.readFilePreview(rootPath, relativePath, maxLines, maxChars))?.content ?? null;
  }

  public async readFilePreview(
    rootPath: string,
    relativePath: string,
    maxLines = 80,
    maxChars?: number,
  ): Promise<WorkspaceFilePreview | null> {
    let handle: FileHandle | undefined;
    try {
      const target = resolveWorkspacePath(rootPath, relativePath).absPath;
      const root = await fs.realpath(rootPath);
      const file = await fs.realpath(target);
      // Compare the OS's canonical components exactly, even on case-sensitive NTFS.
      if (!file.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) return null;
      const expected = await fs.stat(file, { bigint: true });
      if (!expected.isFile()) return null;
      handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) return null;
      if (process.platform === 'linux') {
        if (await fs.realpath('/proc/self/fd/' + handle.fd) !== file) return null;
      } else if (opened.ino === 0n) return null; // No evidence of which file this handle pins.
      if (await fs.realpath(target) !== file || await fs.realpath(rootPath) !== root) return null;

      if (!Number.isSafeInteger(maxLines) || (maxChars !== undefined && !Number.isSafeInteger(maxChars))) return null;
      const chars = maxChars === undefined ? undefined : Math.max(0, Math.min(SNIPPET_CHAR_CEILING, maxChars));
      if (chars === 0 || maxLines <= 0) return { content: '', truncated: opened.size > 0n };
      // Existing line-only previews retain their full lines. Only callers that
      // request a character limit receive the bounded attachment preview.
      // Three bytes cover one UTF-16 unit, including CRLF normalization and four-byte
      // scalars (two units). Small previews still inspect the original binary sample.
      const budget = chars === undefined ? Number(opened.size) : Math.min(Number(opened.size), Math.max(BINARY_SAMPLE_BYTES, 3 * chars + 4));
      const chunks: Buffer[] = [];
      let used = 0;
      let lines = 0;
      while (used < budget && (lines < maxLines || used < BINARY_SAMPLE_BYTES)) {
        const chunk = Buffer.allocUnsafe(Math.min(budget - used, BINARY_SAMPLE_BYTES));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
        if (!bytesRead) break;
        const bytes = chunk.subarray(0, bytesRead);
        if (used < BINARY_SAMPLE_BYTES && bytes.subarray(0, BINARY_SAMPLE_BYTES - used).includes(0)) return { content: '[binary file omitted]', truncated: false };
        for (const byte of bytes) if (byte === 10) lines++;
        chunks.push(bytes);
        used += bytesRead;
      }
      const text = Buffer.concat(chunks, used).toString('utf8').split(/\r?\n/, Math.min(maxLines, used + 1)).join('\n');
      // Count evidence from the bytes read, not equality with the requested
      // character count. A complete file may land exactly on either budget.
      // With existing split/join semantics a final LF adds an empty final line;
      // if that line is omitted, the newline itself was omitted.
      const omitted = lines >= maxLines || used === budget && BigInt(used) < opened.size;
      if (chars === undefined) return { content: text, truncated: omitted };
      const end = Math.min(chars, text.length);
      const last = text.charCodeAt(end - 1);
      const content = text.slice(0, last >= 0xd800 && last <= 0xdbff ? end - 1 : end);
      return { content, truncated: omitted || content.length < text.length };
    } catch {
      return null;
    } finally {
      await handle?.close();
    }
  }
}
