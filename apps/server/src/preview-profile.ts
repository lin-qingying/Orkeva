import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';

const previewName = 'orkeva-verified-canvas-preview';
const webMarker = previewName + '.json';
const dataMarker = '.' + previewName + '.json';

function readMarker(path: string): { format?: unknown; profile?: unknown; dataDir?: unknown } {
  try {
    if (!lstatSync(path).isFile()) throw new Error('expected a regular file');
    const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!value || typeof value !== 'object') throw new Error('expected a JSON object');
    return value;
  } catch {
    throw new Error('Required verified-canvas preview marker is missing or invalid.');
  }
}

/** Keep the browser origin separate from both ordinary entry points. */
export function requirePreviewPort(env: Readonly<Record<string, string | undefined>>): number {
  if (env.PORT !== undefined || env.ORKEVA_WEB_PORT !== undefined) {
    throw new Error('Unset PORT and ORKEVA_WEB_PORT. Set the separately reserved ORKEVA_PREVIEW_PORT instead.');
  }
  const raw = env.ORKEVA_PREVIEW_PORT;
  const port = Number(raw);
  if (!raw || !/^\d+$/.test(raw) || !Number.isInteger(port) || port < 1024 || port > 65535 ||
      port === 3210 || port === 5173) {
    throw new Error('Set ORKEVA_PREVIEW_PORT to a dedicated port (1024–65535; not ordinary ports 3210 or 5173).');
  }
  return port;
}

/** This special package has no ordinary startup path. Validate before opening
 * SQLite, creating a pairing code, or listening. Ordinary builds use main. */
export function requirePreviewProfile(
  webRoot: string, args: readonly string[], env: Readonly<Record<string, string | undefined>>,
): string {
  if (!args.includes('--verified-canvas-preview') || args.includes('--dev')) {
    throw new Error('This package runs only with --verified-canvas-preview. Use the ordinary Orkeva package otherwise.');
  }
  if (env.ORKEVA_DATA_DIR !== undefined) {
    throw new Error('Unset ORKEVA_DATA_DIR. This preview accepts only a separately prepared ORKEVA_PREVIEW_DATA_DIR.');
  }
  const bundle = readMarker(join(webRoot, webMarker));
  if (bundle.format !== 1 || bundle.profile !== previewName || !existsSync(join(webRoot, 'index.html'))) {
    throw new Error('The installed Web bundle is not the verified-canvas preview build.');
  }

  const dataDir = env.ORKEVA_PREVIEW_DATA_DIR;
  if (!dataDir || !isAbsolute(dataDir) ||
      (basename(dataDir) !== previewName && !basename(dataDir).endsWith('-' + previewName))) {
    throw new Error('Set ORKEVA_PREVIEW_DATA_DIR to the absolute, separately prepared preview directory.');
  }
  const absolute = resolve(dataDir);
  try {
    if (!lstatSync(absolute).isDirectory() || realpathSync(absolute) !== absolute) throw new Error('not a canonical directory');
  } catch {
    throw new Error('The preview data directory must already be initialized at its canonical path.');
  }
  const profile = readMarker(join(absolute, dataMarker));
  if (profile.format !== 1 || profile.profile !== previewName || profile.dataDir !== absolute) {
    throw new Error('This preview data marker belongs to a different location or profile.');
  }
  const workspace = join(absolute, 'workspace');
  try {
    if (!lstatSync(workspace).isDirectory() || realpathSync(workspace) !== workspace) throw new Error('not isolated');
  } catch {
    throw new Error('The initialized preview workspace folder is missing or aliased.');
  }
  // A prepared directory may contain a fresh DB or the result of an explicit
  // offline copy. Do not follow an alias back to an ordinary database.
  for (const file of ['orkeva.db', 'orkeva.db-wal', 'orkeva.db-shm', 'orkeva.db-journal']) {
    try {
      const entry = lstatSync(join(absolute, file));
      if (!entry.isFile() || entry.nlink !== 1) {
        throw new Error('The preview database and its sidecars must be independent regular files.');
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return absolute;
}
