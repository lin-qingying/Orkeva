import path from 'node:path';

export const DEFAULT_IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.turbo',
  'target',
  '.venv',
  '__pycache__',
  '.vite',
  'coverage',
]);

export class OutsideWorkspaceError extends Error {
  public readonly absPath: string;
  public readonly root: string;

  constructor(inputPath: string, absPath: string, root: string) {
    super(`Path "${inputPath}" is outside workspace root "${root}"`);
    this.name = 'OutsideWorkspaceError';
    this.absPath = absPath;
    this.root = root;
  }
}

/**
 * Resolves a relative or absolute path inside the workspace root.
 * Throws `OutsideWorkspaceError` if target escapes `repoPath` unless `allowOutside` is true.
 */
export function resolveWorkspacePath(
  repoPath: string,
  inputPath = '.',
  allowOutside = false,
): {
  absPath: string;
  relPath: string;
} {
  const root = path.resolve(repoPath);
  const absPath = path.isAbsolute(inputPath)
    ? path.resolve(inputPath)
    : path.resolve(root, inputPath);

  const normalizedRoot = process.platform === 'win32' ? root.toLowerCase() : root;
  const normalizedTarget = process.platform === 'win32' ? absPath.toLowerCase() : absPath;
  const rootPrefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : normalizedRoot + path.sep;

  if (
    !allowOutside &&
    normalizedTarget !== normalizedRoot &&
    !normalizedTarget.startsWith(rootPrefix)
  ) {
    throw new OutsideWorkspaceError(inputPath, absPath, root);
  }

  const relPath = path.relative(root, absPath).replace(/\\/g, '/') || '.';
  return { absPath, relPath };
}

export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
  let regex = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 3;
          continue;
        }
        regex += '.*';
        i += 2;
        continue;
      }
      regex += '[^/]*';
      i++;
    } else if (ch === '?') {
      regex += '[^/]';
      i++;
    } else if ('.+^$()|[]\\'.includes(ch)) {
      regex += `\\${ch}`;
      i++;
    } else {
      regex += ch;
      i++;
    }
  }
  regex += '$';
  return new RegExp(regex, process.platform === 'win32' ? 'i' : '');
}
