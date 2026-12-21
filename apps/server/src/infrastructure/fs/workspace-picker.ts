import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { isWorkspacePickerRelativePath, WorkspacePickerErrorReasonSchema, type WorkspacePickerRequest, type WorkspacePickerResponse } from '@orkeva/shared';
import { WindowsPickerWorker } from './windows-picker-worker.js';

type Listing = Extract<WorkspacePickerResponse, { status: 'listing' }>;
type Reason = Extract<WorkspacePickerResponse, { status: 'error' }>['reason'];
type Kind = 'directory' | 'file';
type NamedEntry = { kind: Kind; name: string; hidden: boolean };
type Snapshot = { path: string; kind: Kind; entries: NamedEntry[]; truncated: boolean; drives?: string[] };
type PickerPath = { path: string; parts: string[] } | { reason: Reason };

const MAX_PATH = 4096;
const MAX_COMPONENTS = 128;
const SCAN_LIMIT = 10_000;
const PAGE_SIZE = 100;
const nameOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const windows = process.platform === 'win32';
const paths = windows ? win32 : posix;

class PickerError extends Error {
  constructor(readonly reason: Reason) { super(reason); }
}

function parsePath(raw: string): PickerPath {
  if (!raw || raw.length > MAX_PATH || raw.includes('\0')) return { reason: 'invalid-path' };
  if ((windows && /^[\\/]{2}/.test(raw)) || (!windows && raw.startsWith('//'))) {
    return { reason: 'unsupported-location' };
  }
  if (windows ? !/^[a-z]:[\\/]/i.test(raw) : !posix.isAbsolute(raw)) return { reason: 'invalid-path' };
  const parts = windows ? raw.slice(3).split(/[\\/]/).filter(Boolean) : raw.split('/').filter(Boolean);
  if (parts.length > MAX_COMPONENTS || parts.some((part) => part === '.' || part === '..')) {
    return { reason: 'invalid-path' };
  }
  if (windows && parts.some((part) =>
    /[<>:"|?*\u0000-\u001f]/.test(part) || /[ .]$/.test(part) ||
    /^(?:CON(?:IN\$|OUT\$)?|PRN|AUX|NUL|CLOCK\$|COM[0-9¹²³]|LPT[0-9¹²³])$/i.test(part.split('.')[0]?.trimEnd() ?? ''),
  )) return { reason: 'invalid-path' };
  const root = windows ? raw[0]!.toUpperCase() + ':\\' : '/';
  return { path: paths.join(root, ...parts), parts };
}

function requirePath(raw: string) {
  const parsed = parsePath(raw);
  if ('reason' in parsed) throw new PickerError(parsed.reason);
  return parsed;
}

/** Exact component-prefix on both platforms, including case-sensitive NTFS directories. */
function relativeTo(root: string, target: string): string | undefined {
  if (root === target) return '';
  const prefix = root.endsWith(paths.sep) ? root : root + paths.sep;
  if (!target.startsWith(prefix)) return undefined;
  return target.slice(prefix.length);
}

function errorReason(error: unknown): Reason {
  if (error instanceof PickerError) return error.reason;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  switch (code) {
    case 'ENOENT': return 'not-found';
    case 'ENOTDIR': return 'not-directory';
    case 'EACCES':
    case 'EPERM': return 'permission';
    case 'ELOOP': return 'unsupported-location';
    case 'EINVAL':
    case 'ENAMETOOLONG': return 'invalid-path';
    default: return 'unavailable';
  }
}

async function inspectPosix(path: string, parts: string[], browse: boolean, mode: Kind): Promise<Snapshot> {
  let checked = '/';
  let metadata = await fs.lstat(checked);
  for (const component of parts) {
    if (!metadata.isDirectory()) throw new PickerError('not-directory');
    checked = posix.join(checked, component);
    metadata = await fs.lstat(checked);
    if (metadata.isSymbolicLink()) throw new PickerError('unsupported-location');
  }
  const kind = metadata.isDirectory() ? 'directory' : metadata.isFile() ? 'file' : undefined;
  if (!kind) throw new PickerError('not-selectable');
  if (!browse) return { path, kind, entries: [], truncated: false };
  if (kind !== 'directory') throw new PickerError('not-directory');

  const entries: NamedEntry[] = [];
  let scanned = 0;
  let truncated = false;
  // An O_NOFOLLOW directory descriptor on Linux prevents the final component
  // from being swapped to a link between validation and enumeration.
  const handle = process.platform === 'linux'
    ? await fs.open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    : undefined;
  try {
    const openedPath = handle ? '/proc/self/fd/' + handle.fd : path;
    // Only metadata, and only after all components have been checked.
    const canonical = await fs.realpath(openedPath).catch((error: unknown) => {
      if (handle && (error as NodeJS.ErrnoException)?.code === 'ENOENT') throw new PickerError('unavailable');
      throw error;
    });
    if (canonical !== path) throw new PickerError('unsupported-location');
    const directory = await fs.opendir(openedPath);
    for await (const entry of directory) {
      if (++scanned > SCAN_LIMIT) { truncated = true; break; }
      if (entry.isDirectory()) entries.push({ kind: 'directory', name: entry.name, hidden: entry.name.startsWith('.') });
      else if (mode === 'file' && entry.isFile()) entries.push({ kind: 'file', name: entry.name, hidden: entry.name.startsWith('.') });
    }
    // Detect a path or symlink change across the enumeration, rather than returning stale rows.
    if (await fs.realpath(path) !== path) throw new PickerError('unsupported-location');
  } finally {
    await handle?.close();
  }
  return { path, kind, entries, truncated };
}

// Windows path and operation are data over stdin, not executable arguments.
// DriveInfo gets logical drive types without testing accessibility of their contents.
// Inspect all path components before descending, including arbitrary Windows reparse tags.
const windowsMetadataScript = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

function ReadMetadata($request) {
  try {
    $drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [IO.DriveType]::Fixed } |
      ForEach-Object { $_.Name } | Sort-Object)
    $target = $request.path
    if (-not $target -or $drives -notcontains [IO.Path]::GetPathRoot($target)) {
      if (-not $request.fallback -or $drives.Count -eq 0) {
        return @{ reason = 'unsupported-location' }
      }
      $target = $drives[0]
    }
    $part = [IO.Path]::GetPathRoot($target)
    $attributes = [IO.File]::GetAttributes($part)
    foreach ($segment in $target.Substring($part.Length).Split([char[]]'\', [StringSplitOptions]::RemoveEmptyEntries)) {
      if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        return @{ reason = 'unsupported-location' }
      }
      if (($attributes -band [IO.FileAttributes]::Directory) -eq 0) {
        return @{ reason = 'not-directory' }
      }
      $part = [IO.Path]::Combine($part, $segment)
      $attributes = [IO.File]::GetAttributes($part)
    }
    if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      return @{ reason = 'unsupported-location' }
    }
    $isDirectory = ($attributes -band [IO.FileAttributes]::Directory) -ne 0
    $kind = if ($isDirectory) { 'directory' } else { 'file' }
    $entries = [Collections.Generic.List[object]]::new()
    $truncated = $false
    if ($request.browse) {
      if (-not $isDirectory) {
        return @{ reason = 'not-directory' }
      }
      $count = 0
      # EnumerateFileSystemInfos prepopulates Attributes. Avoid a second metadata
      # lookup per name; selection still checks every component afresh above.
      # Drive the enumerator explicitly: PowerShell foreach may collect its RHS.
      $iterator = ([IO.DirectoryInfo]::new($target)).EnumerateFileSystemInfos().GetEnumerator()
      try {
        while ($iterator.MoveNext()) {
          $entry = $iterator.Current
          $count++
          if ($count -gt 10000) { $truncated = $true; break }
          try { $attr = $entry.Attributes }
          catch { continue }
          if (($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
          $dir = ($attr -band [IO.FileAttributes]::Directory) -ne 0
          if (-not $dir -and $request.mode -ne 'file') { continue }
          $name = $entry.Name
          $itemKind = if ($dir) { 'directory' } else { 'file' }
          $hidden = $name.StartsWith('.') -or ($attr -band [IO.FileAttributes]::Hidden) -ne 0
          $entries.Add(@{ name = $name; kind = $itemKind; hidden = $hidden })
        }
      } finally { $iterator.Dispose() }
    }
    return @{ path = $target; kind = $kind; drives = $drives; entries = $entries.ToArray(); truncated = $truncated }
  } catch {
    $cause = $_.Exception.GetBaseException()
    if ($cause -is [UnauthorizedAccessException] -or $cause -is [Security.SecurityException]) {
      return @{ reason = 'permission' }
    } elseif ($cause -is [IO.FileNotFoundException] -or $cause -is [IO.DirectoryNotFoundException]) {
      return @{ reason = 'not-found' }
    } else {
      return @{ reason = 'unavailable' }
    }
  }
}

# Initialize both serializers before advertising readiness. Fixed script; only
# inert JSON path data travels over the private pipe, one request per line.
$null = ConvertFrom-Json -InputObject '{"id":0}'
$null = ConvertTo-Json -InputObject @{ id = 0 } -Compress
[Console]::WriteLine('{"ready":true}')
while ($null -ne ($line = [Console]::ReadLine())) {
  $request = ConvertFrom-Json -InputObject $line
  $result = ReadMetadata $request.payload
  [Console]::WriteLine((ConvertTo-Json -InputObject @{ id = $request.id; body = $result } -Depth 6 -Compress))
}
`;

type WindowsReply = (Snapshot & { drives: string[] }) | { reason: Reason };
let windowsWorker: WindowsPickerWorker<WindowsReply> | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isWindowsReply(value: unknown): value is WindowsReply {
  if (!isRecord(value)) return false;
  if ('reason' in value) return Object.keys(value).length === 1 && WorkspacePickerErrorReasonSchema.safeParse(value.reason).success;
  return typeof value.path === 'string' && value.path.length <= MAX_PATH &&
    (value.kind === 'directory' || value.kind === 'file') && typeof value.truncated === 'boolean' &&
    Array.isArray(value.drives) && value.drives.length <= 26 &&
    value.drives.every(drive => typeof drive === 'string' && /^[A-Z]:\\$/i.test(drive)) &&
    Array.isArray(value.entries) && value.entries.length <= SCAN_LIMIT &&
    value.entries.every(entry => isRecord(entry) && typeof entry.name === 'string' &&
      entry.name.length > 0 && entry.name.length <= MAX_PATH && !/[/\\\0]/.test(entry.name) &&
      entry.name !== '.' && entry.name !== '..' &&
      (entry.kind === 'directory' || entry.kind === 'file') && typeof entry.hidden === 'boolean');
}

function getWindowsWorker(): WindowsPickerWorker<WindowsReply> {
  if (windowsWorker) return windowsWorker;
  const root = parsePath(process.env.SystemRoot ?? process.env.SYSTEMROOT ?? '');
  if ('reason' in root) throw new PickerError('unavailable');
  const executable = win32.join(root.path, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = Buffer.from(windowsMetadataScript, 'utf16le').toString('base64');
  windowsWorker = new WindowsPickerWorker(() => spawn(executable, [
    '-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand', script,
  ], { cwd: win32.dirname(executable), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] }), isWindowsReply);
  return windowsWorker;
}

/** Start the helper without browsing any path. Best-effort; later requests can retry. */
export async function warmWorkspacePicker(): Promise<number | undefined> {
  if (!windows) return undefined;
  try { return await getWindowsWorker().warm(); }
  catch { return undefined; }
}

export function closeWorkspacePicker(): void {
  windowsWorker?.close();
  windowsWorker = undefined;
}

async function inspectWindows(
  path: string | undefined, browse: boolean, mode: Kind, fallback: boolean, signal?: AbortSignal,
): Promise<Snapshot> {
  const reply = await getWindowsWorker().request({ path, browse, mode, fallback }, signal);
  if ('reason' in reply) throw new PickerError(reply.reason);
  // A result may differ from the requested path only for the special initial
  // Home lookup, when the worker falls back to an actual vetted fixed drive.
  const selected = requirePath(reply.path).path;
  if (!reply.drives.includes(win32.parse(selected).root) ||
      (selected !== path && (!fallback || !reply.drives.includes(selected)))) throw new PickerError('unavailable');
  return reply;
}

// Only the names from a successfully checked listing are reusable. Its entries
// are never evidence that a path still exists or is still safe to select.
const SNAPSHOT_TTL_MS = 5_000;
const MAX_DIRECTORIES = 12;
const MAX_NAMES = 20_000;
const MAX_ACTIVE_LISTINGS = 4;
const MAX_PENDING_LISTINGS = 16;
type CachedListing = { snapshot: Snapshot; expires: number; timer: NodeJS.Timeout };
const listings = new Map<string, CachedListing>();
const pending = new Map<string, Promise<Snapshot>>();
let namesCached = 0;
let activeListings = 0;
const waiters: Array<() => void> = [];

function evict(key: string) {
  const previous = listings.get(key);
  if (!previous) return;
  namesCached -= previous.snapshot.entries.length;
  clearTimeout(previous.timer);
  listings.delete(key);
}

function storeListing(key: string, snapshot: Snapshot) {
  evict(key);
  while (listings.size >= MAX_DIRECTORIES || namesCached + snapshot.entries.length > MAX_NAMES) {
    const oldest = listings.keys().next();
    if (oldest.done) break;
    evict(oldest.value);
  }
  const expires = Date.now() + SNAPSHOT_TTL_MS;
  const timer = setTimeout(() => evict(key), SNAPSHOT_TTL_MS);
  timer.unref();
  namesCached += snapshot.entries.length;
  listings.set(key, { snapshot, expires, timer });
}

async function readListing(
  key: string, loadingKey: string, resultKey: (snapshot: Snapshot) => string,
  refresh: boolean | undefined, load: () => Promise<Snapshot>,
): Promise<Snapshot> {
  const current = pending.get(loadingKey);
  if (current) return current;
  const cached = listings.get(key);
  if (cached && !refresh && cached.expires > Date.now()) {
    // Touch LRU order, not expiration: repeated queries cannot keep a stale folder alive.
    listings.delete(key);
    listings.set(key, cached);
    return cached.snapshot;
  }
  evict(key);
  if (pending.size >= MAX_PENDING_LISTINGS) throw new PickerError('unavailable');
  const result = (async () => {
    if (!windows) {
      if (activeListings >= MAX_ACTIVE_LISTINGS) await new Promise<void>(resolve => waiters.push(resolve));
      else activeListings++;
    } // Windows uses the worker's own bounded queue and end-to-end deadline.
    try {
      const snapshot = await load();
      snapshot.entries.sort((a, b) => a.kind !== b.kind ? (a.kind === 'directory' ? -1 : 1) :
        nameOrder.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      storeListing(resultKey(snapshot), snapshot);
      return snapshot;
    } finally {
      if (!windows) {
        const next = waiters.shift();
        if (next) next(); // hand over our reserved slot
        else activeListings--;
      }
    }
  })();
  pending.set(loadingKey, result);
  try { return await result; }
  finally { pending.delete(loadingKey); }
}

function observeListing<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  // The same scan can serve several requests. Cancel this waiter, not the scan
  // or a different client waiting on it.
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      signal.removeEventListener('abort', onAbort);
      reject(new PickerError('unavailable'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
    void work.then(value => {
      signal.removeEventListener('abort', onAbort);
      resolve(value);
    }, error => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
  });
}

function crumbTrail(base: string, target: string, baseName?: string): Listing['breadcrumbs'] {
  const relative = relativeTo(base, target) ?? '';
  const items = [{ name: baseName ?? (paths.basename(base) || base), path: base }];
  for (const segment of relative.split(paths.sep).filter(Boolean)) {
    items.push({ name: segment, path: paths.join(items[items.length - 1]!.path, segment) });
  }
  return items;
}

function supportsFile(name: string, extensions: readonly string[]) {
  return !extensions.length || extensions.some((extension) => name.toLowerCase().endsWith(extension));
}

/** Browse local directory metadata or select one exact path; do not open file contents. */
export async function pickWorkspacePath(
  request: WorkspacePickerRequest,
  projectRoot?: string,
  signal?: AbortSignal,
): Promise<WorkspacePickerResponse> {
  try {
    if (signal?.aborted) return { status: 'error', reason: 'unavailable' };
    if (request.mode === 'file' && !projectRoot) return { status: 'error', reason: 'not-selectable' };
    if (request.action === 'select' && !request.path && request.relativePath === undefined) return { status: 'error', reason: 'invalid-path' };
    const root = projectRoot ? requirePath(projectRoot).path : undefined;
    let explicit = request.path;
    if (request.relativePath !== undefined) {
      if (!root || !request.projectId || request.mode !== 'file' || request.action !== 'select' ||
          explicit !== undefined || !isWorkspacePickerRelativePath(request.relativePath)) {
        return { status: 'error', reason: 'invalid-path' };
      }
      explicit = paths.join(root, ...request.relativePath.split('/'));
    }
    const defaultPath = parsePath(homedir());
    const home = 'path' in defaultPath ? defaultPath.path : undefined;
    const target = explicit !== undefined ? requirePath(explicit)
      : root ? requirePath(root) : home ? requirePath(home) : undefined;
    const browse = request.action === 'browse';
    if (root && (!target || relativeTo(root, target.path) === undefined)) {
      return { status: 'error', reason: 'unsupported-location' };
    }
    // Other workspace readers treat backslash as a portable separator, so do
    // not create an unusable repository-relative attachment on POSIX.
    if (root && target && !windows && relativeTo(root, target.path)?.includes('\\')) {
      return { status: 'error', reason: 'not-selectable' };
    }
    const fallback = windows && browse && !root && request.path === undefined;
    const inspect = () => windows
      ? inspectWindows(target?.path, browse, request.mode, fallback, browse ? undefined : signal)
      : inspectPosix(target?.path ?? '/', target?.parts ?? [], browse, request.mode);
    const keyFor = (path?: string) => JSON.stringify([root ?? null, request.projectId ?? null, request.mode, path ?? null]);
    const key = keyFor(target?.path);
    // A default Windows Home lookup can fall back to a drive. Never coalesce it
    // with an explicit lookup, or cache that drive under the rejected Home path.
    const snapshot = browse ? await observeListing(readListing(key, fallback ? key + ':default' : key, value => {
      const resultPath = requirePath(value.path).path;
      if (root && relativeTo(root, resultPath) === undefined) throw new PickerError('unsupported-location');
      return keyFor(resultPath);
    }, request.refresh, inspect), signal) : await inspect();
    if (signal?.aborted) return { status: 'error', reason: 'unavailable' };
    const selected = requirePath(snapshot.path).path;
    if (root && relativeTo(root, selected) === undefined) throw new PickerError('unsupported-location');
    const extensions = (request.extensions ?? []).map((value) => '.' + value.replace(/^\./, '').toLowerCase());
    if (!browse) {
      if (snapshot.kind !== request.mode || snapshot.kind === 'file' && !supportsFile(paths.basename(selected), extensions)) {
        return { status: 'error', reason: 'not-selectable' };
      }
      if (snapshot.kind === 'file') {
        const relative = root && relativeTo(root, selected);
        if (!relative) return { status: 'error', reason: 'not-selectable' };
        return { status: 'selected', path: selected, kind: 'file', relativePath: windows ? relative.replaceAll('\\', '/') : relative };
      }
      return { status: 'selected', path: selected, kind: 'directory' };
    }

    const base = root ?? paths.parse(selected).root;
    const locations: Listing['locations'] = root
      ? [{ kind: 'project', path: root }]
      : [
        ...(home && (!windows || snapshot.drives?.includes(win32.parse(home).root)) ? [{ kind: 'home' as const, path: home }] : []),
        ...(windows ? (snapshot.drives ?? []).map((drive) => ({ kind: 'drive' as const, path: drive, name: drive.slice(0, 2) }))
          : [{ kind: 'root' as const, path: '/' }]),
      ];
    const query = request.query?.trim().toLowerCase() ?? '';
    const descending = request.sort === 'name-desc';
    // The whole snapshot is sorted once. Traverse its two contiguous name
    // groups in either direction, materializing only the requested page.
    const source = snapshot.entries;
    const firstFile = descending ? source.findIndex(entry => entry.kind === 'file') : -1;
    const folders = firstFile === -1 ? source.length : firstFile;
    const offset = request.offset ?? 0;
    const page: Listing['entries'] = [];
    let matched = 0;
    let more = false;
    for (let index = 0; index < source.length; index++) {
      const position = !descending ? index : index < folders ? folders - 1 - index : source.length - 1 - (index - folders);
      const entry = source[position]!;
      if ((!request.showHidden && entry.hidden) || (root && !windows && entry.name.includes('\\')) ||
          (query && !entry.name.toLowerCase().includes(query)) ||
          (entry.kind === 'file' && !supportsFile(entry.name, extensions))) continue;
      if (matched++ < offset) continue;
      if (page.length === PAGE_SIZE) { more = true; break; }
      page.push({ ...entry, path: paths.join(selected, entry.name) });
    }
    return {
      status: 'listing', path: selected,
      parentPath: selected === base ? null : paths.dirname(selected),
      breadcrumbs: crumbTrail(base, selected, root && paths.basename(root) || undefined),
      locations, entries: page,
      nextOffset: more ? offset + page.length : null,
      truncated: snapshot.truncated,
    };
  } catch (error) {
    return { status: 'error', reason: errorReason(error) };
  }
}
