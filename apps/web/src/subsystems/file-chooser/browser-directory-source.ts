import type { WorkspacePickerRequest, WorkspacePickerResponse } from '@orkeva/shared';

export type BrowserDirectoryRequestResult =
  | { status: 'selected'; handle: FileSystemDirectoryHandle }
  | { status: 'cancelled' | 'unsupported' | 'error' };

type Listing = Extract<WorkspacePickerResponse, { status: 'listing' }>;
type ErrorReason = Extract<WorkspacePickerResponse, { status: 'error' }>['reason'];
type DirectoryWithEntries = FileSystemDirectoryHandle & {
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
};
type BrowserDirectoryPicker = (options: { mode: 'read' }) => Promise<FileSystemDirectoryHandle>;
type Constraints = { extensions?: readonly string[] };
type EntryMetadata = { name: string; kind: 'directory' | 'file'; hidden: boolean };
type Snapshot = { folders: EntryMetadata[]; files: EntryMetadata[]; truncated: boolean; names: number; chars: number };
type CacheEntry = { snapshot: Snapshot; expires: number };

const PAGE_LIMIT = 100;
const SCAN_LIMIT = 10_000;
const CACHE_TTL_MS = 5_000;
const CACHE_DIRECTORIES = 4;
const CACHE_NAMES = 20_000;
const CACHE_NAME_CHARS = 2_000_000;
const MAX_PENDING_SCANS = 4;
const MAX_PATH = 4096;
const MAX_COMPONENTS = 128;
const MAX_PENDING_FILES = 256;
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

class DirectorySourceError extends Error {
  constructor(readonly reason: ErrorReason) { super(reason); }
}

function errorName(value: unknown): string | undefined {
  return typeof value === 'object' && value !== null && 'name' in value ? String(value.name) : undefined;
}

function reason(error: unknown, selectionLeaf: boolean): ErrorReason {
  if (error instanceof DirectorySourceError) return error.reason;
  switch (errorName(error)) {
    case 'NotAllowedError':
    case 'SecurityError': return 'permission';
    case 'NotFoundError': return 'not-found';
    case 'TypeMismatchError': return selectionLeaf ? 'not-selectable' : 'not-directory';
    case 'TypeError': return 'invalid-path';
    default: return 'unavailable';
  }
}

// One canceled view must not cancel another view's shared scan. Browser directory
// iterators do not accept an AbortSignal, so only this waiter stops immediately.
function awaitListing<T>(value: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return value;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void value.then(result => {
      signal.removeEventListener('abort', abort);
      resolve(result);
    }, error => {
      signal.removeEventListener('abort', abort);
      reject(error);
    });
  });
}

function validSegment(value: string): boolean {
  return Boolean(value && value !== '.' && value !== '..' && !/[/\\\0]/.test(value));
}

function parseVirtualPath(path: string): string[] {
  if (path === '/') return [];
  if (!path.startsWith('/') || path.length > MAX_PATH) throw new DirectorySourceError('invalid-path');
  const parts = path.slice(1).split('/');
  if (parts.length > MAX_COMPONENTS || parts.some(part => !validSegment(part))) {
    throw new DirectorySourceError('invalid-path');
  }
  return parts;
}

function normalizeExtensions(values?: readonly string[]): string[] {
  return (values ?? []).map(value => '.' + value.replace(/^\./, '').toLowerCase());
}

function supportsFile(name: string, extensions: readonly string[]): boolean {
  return !extensions.length || extensions.some(extension => name.toLowerCase().endsWith(extension));
}

function activeDirectoryPicker(): BrowserDirectoryPicker | undefined {
  if (typeof window === 'undefined' || window.isSecureContext === false) return undefined;
  const picker = (window as Window & { showDirectoryPicker?: BrowserDirectoryPicker }).showDirectoryPicker;
  return typeof picker === 'function' ? picker : undefined;
}

export function canGrantBrowserDirectory(): boolean {
  return activeDirectoryPicker() !== undefined;
}

/** Ask only on a user click; the granted capability is not persisted or sent to the server. */
export function requestBrowserDirectory(signal?: AbortSignal): Promise<BrowserDirectoryRequestResult> {
  if (signal?.aborted) return Promise.resolve({ status: 'cancelled' });
  const picker = activeDirectoryPicker();
  if (!picker) return Promise.resolve({ status: 'unsupported' });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: BrowserDirectoryRequestResult) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', abort);
      resolve(result);
    };
    const abort = () => finish({ status: 'cancelled' });
    const failed = (error: unknown) => finish(signal?.aborted || errorName(error) === 'AbortError'
      ? { status: 'cancelled' } : errorName(error) === 'SecurityError' ? { status: 'unsupported' } : { status: 'error' });
    signal?.addEventListener('abort', abort, { once: true });
    try {
      // Invoke directly, not from an effect or after an await; Chromium needs transient activation.
      // Promise handlers consume late completions even after the signal aborts.
      void picker.call(window, { mode: 'read' }).then(
        (handle) => finish(signal?.aborted ? { status: 'cancelled' } : handle?.kind === 'directory'
          ? { status: 'selected', handle } : { status: 'error' }),
        failed,
      );
    } catch (error) { failed(error); }
  });
}

/**
 * A loader for one browser-granted directory, scoped to the grant. Paths are
 * virtual and never interpreted as operating-system or project paths.
 */
export function createGrantedDirectorySource(root: FileSystemDirectoryHandle, constraints: Constraints = {}) {
  const rootExtensions = normalizeExtensions(constraints.extensions);
  const grantedFiles = new Map<string, FileSystemFileHandle>();
  const cache = new Map<string, CacheEntry>();
  const pending = new Map<string, Promise<Snapshot>>();
  let cachedNames = 0;
  let cachedNameChars = 0;
  const accepts = (name: string, additional: readonly string[]) =>
    supportsFile(name, rootExtensions) && supportsFile(name, additional);

  async function directory(parts: readonly string[], signal?: AbortSignal) {
    let current = root;
    signal?.throwIfAborted();
    for (const segment of parts) {
      current = await current.getDirectoryHandle(segment, { create: false });
      signal?.throwIfAborted();
    }
    return current;
  }

  function removeCached(path: string) {
    const previous = cache.get(path);
    if (!previous) return;
    cache.delete(path);
    cachedNames -= previous.snapshot.names;
    cachedNameChars -= previous.snapshot.chars;
  }

  function pruneExpired(now: number) {
    for (const [path, entry] of cache) if (entry.expires <= now) removeCached(path);
  }

  function remember(path: string, snapshot: Snapshot) {
    if (snapshot.names > CACHE_NAMES || snapshot.chars > CACHE_NAME_CHARS) return;
    const now = Date.now();
    pruneExpired(now);
    while (cache.size >= CACHE_DIRECTORIES || cachedNames + snapshot.names > CACHE_NAMES ||
      cachedNameChars + snapshot.chars > CACHE_NAME_CHARS) {
      const eldest = cache.keys().next();
      if (eldest.done) break;
      removeCached(eldest.value);
    }
    cache.set(path, { snapshot, expires: now + CACHE_TTL_MS });
    cachedNames += snapshot.names;
    cachedNameChars += snapshot.chars;
  }

  async function scan(path: string, parts: readonly string[]): Promise<Snapshot> {
    const current = await directory(parts) as Partial<DirectoryWithEntries>;
    if (typeof current.entries !== 'function') throw new DirectorySourceError('unavailable');
    const folders: EntryMetadata[] = [];
    const files: EntryMetadata[] = [];
    const prefixLength = path === '/' ? 1 : path.length + 1;
    let chars = 0;
    let scanned = 0;
    let truncated = false;
    for await (const [name, entry] of current.entries()) {
      if (++scanned > SCAN_LIMIT) { truncated = true; break; }
      if (!validSegment(name) || prefixLength + name.length > MAX_PATH || parts.length >= MAX_COMPONENTS) continue;
      if (entry.kind !== 'directory' && entry.kind !== 'file') continue;
      const metadata = { name, hidden: name.startsWith('.'), kind: entry.kind };
      (entry.kind === 'directory' ? folders : files).push(metadata);
      chars += name.length;
    }
    const compare = (a: EntryMetadata, b: EntryMetadata) =>
      order.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    folders.sort(compare);
    files.sort(compare);
    return { folders, files, names: folders.length + files.length, chars, truncated };
  }

  function snapshotFor(path: string, parts: readonly string[], refresh?: boolean): Promise<Snapshot> {
    pruneExpired(Date.now());
    const existing = pending.get(path);
    // A refresh during an existing fresh scan shares that scan; no stale cache
    // survives a refresh, including when re-reading the directory fails.
    if (refresh) removeCached(path);
    if (existing) return existing;
    const hit = cache.get(path);
    if (hit) {
      cache.delete(path);
      cache.set(path, hit);
      return Promise.resolve(hit.snapshot);
    }
    if (pending.size >= MAX_PENDING_SCANS) return Promise.reject(new DirectorySourceError('unavailable'));
    const load = scan(path, parts).then(snapshot => {
      remember(path, snapshot);
      return snapshot;
    }).finally(() => pending.delete(path));
    pending.set(path, load);
    return load;
  }

  async function request(req: WorkspacePickerRequest, signal?: AbortSignal): Promise<WorkspacePickerResponse> {
    let selectionLeaf = false;
    try {
      signal?.throwIfAborted();
      if (req.projectId !== undefined) throw new DirectorySourceError('unsupported-location');
      if (req.action === 'select' && req.path === undefined) throw new DirectorySourceError('invalid-path');
      const path = req.path ?? '/';
      const parts = parseVirtualPath(path);
      const extensions = normalizeExtensions(req.extensions);
      if (req.action === 'select') {
        if (req.mode === 'directory') {
          const leaf = parts.at(-1);
          if (leaf) {
            const parent = await directory(parts.slice(0, -1), signal);
            selectionLeaf = true;
            await parent.getDirectoryHandle(leaf, { create: false });
          }
          signal?.throwIfAborted();
          return { status: 'selected', kind: 'directory', path };
        }
        const name = parts.at(-1);
        if (!name || !accepts(name, extensions)) throw new DirectorySourceError('not-selectable');
        const parent = await directory(parts.slice(0, -1), signal);
        selectionLeaf = true;
        const handle = await parent.getFileHandle(name, { create: false });
        signal?.throwIfAborted();
        if (!grantedFiles.has(path) && grantedFiles.size >= MAX_PENDING_FILES) throw new DirectorySourceError('not-selectable');
        grantedFiles.set(path, handle);
        return { status: 'selected', kind: 'file', path, relativePath: parts.join('/') };
      }

      const snapshot = await awaitListing(snapshotFor(path, parts, req.refresh), signal);
      signal?.throwIfAborted();
      const query = req.query?.trim().toLowerCase() ?? '';
      const prefix = path === '/' ? '/' : path + '/';
      const offset = Math.max(0, req.offset ?? 0);
      const entries: Listing['entries'] = [];
      const descending = req.sort === 'name-desc';
      const groups = req.mode === 'file' ? [snapshot.folders, snapshot.files] : [snapshot.folders];
      let matching = 0;
      let hasMore = false;
      pages: for (const group of groups) {
        for (let step = 0; step < group.length; step++) {
          const entry = group[descending ? group.length - 1 - step : step]!;
          if (entry.hidden && !req.showHidden || query && !entry.name.toLowerCase().includes(query) ||
            entry.kind === 'file' && !accepts(entry.name, extensions)) continue;
          if (matching++ < offset) continue;
          if (entries.length === PAGE_LIMIT) { hasMore = true; break pages; }
          entries.push({ ...entry, path: prefix + entry.name });
        }
      }
      const breadcrumbs = [{ name: root.name, path: '/' }, ...parts.map(
        (name, index) => ({ name, path: '/' + parts.slice(0, index + 1).join('/') }),
      )];
      return {
        status: 'listing', path, entries, breadcrumbs, truncated: snapshot.truncated,
        parentPath: parts.length ? '/' + parts.slice(0, -1).join('/') : null,
        locations: [{ kind: 'root', path: '/', name: root.name }],
        nextOffset: hasMore ? offset + entries.length : null,
      };
    } catch (error) {
      signal?.throwIfAborted();
      return { status: 'error', reason: reason(error, selectionLeaf) };
    }
  }

  async function getSelectedFile(path: string, signal?: AbortSignal): Promise<File> {
    signal?.throwIfAborted();
    parseVirtualPath(path);
    const handle = grantedFiles.get(path);
    if (!handle) throw new DirectorySourceError('not-selectable');
    grantedFiles.delete(path);
    const selected = await handle.getFile();
    signal?.throwIfAborted();
    return selected;
  }

  return { request, getSelectedFile };
}
