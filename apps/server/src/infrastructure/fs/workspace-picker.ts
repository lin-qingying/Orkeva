import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import type { WorkspacePickerRequest, WorkspacePickerResponse } from '@orkeva/shared';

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

function WriteResult($result) {
  [Console]::Write((ConvertTo-Json -InputObject $result -Depth 5 -Compress))
}
try {
  $request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
  $drives = @([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq [IO.DriveType]::Fixed } |
    ForEach-Object { $_.Name } | Sort-Object)
  $target = $request.path
  if (-not $target -or $drives -notcontains [IO.Path]::GetPathRoot($target)) {
    if (-not $request.fallback -or $drives.Count -eq 0) {
      WriteResult @{ reason = 'unsupported-location' }
      exit 0
    }
    $target = $drives[0]
  }
  $part = [IO.Path]::GetPathRoot($target)
  $attributes = [IO.File]::GetAttributes($part)
  foreach ($segment in $target.Substring($part.Length).Split([char[]]'\', [StringSplitOptions]::RemoveEmptyEntries)) {
    if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
      WriteResult @{ reason = 'unsupported-location' }
      exit 0
    }
    if (($attributes -band [IO.FileAttributes]::Directory) -eq 0) {
      WriteResult @{ reason = 'not-directory' }
      exit 0
    }
    $part = [IO.Path]::Combine($part, $segment)
    $attributes = [IO.File]::GetAttributes($part)
  }
  if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
    WriteResult @{ reason = 'unsupported-location' }
    exit 0
  }
  $isDirectory = ($attributes -band [IO.FileAttributes]::Directory) -ne 0
  $kind = if ($isDirectory) { 'directory' } else { 'file' }
  $entries = [Collections.Generic.List[object]]::new()
  $truncated = $false
  if ($request.browse) {
    if (-not $isDirectory) {
      WriteResult @{ reason = 'not-directory' }
      exit 0
    }
    $count = 0
    foreach ($entry in [IO.Directory]::EnumerateFileSystemEntries($target)) {
      $count++
      if ($count -gt 10000) { $truncated = $true; break }
      try { $attr = [IO.File]::GetAttributes($entry) }
      catch { continue }
      if (($attr -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
      $dir = ($attr -band [IO.FileAttributes]::Directory) -ne 0
      if (-not $dir -and $request.mode -ne 'file') { continue }
      $name = [IO.Path]::GetFileName($entry)
      $itemKind = if ($dir) { 'directory' } else { 'file' }
      $hidden = $name.StartsWith('.') -or ($attr -band [IO.FileAttributes]::Hidden) -ne 0
      $entries.Add(@{ name = $name; kind = $itemKind; hidden = $hidden })
    }
  }
  WriteResult @{ path = $target; kind = $kind; drives = $drives; entries = $entries.ToArray(); truncated = $truncated }
} catch {
  $cause = $_.Exception.GetBaseException()
  if ($cause -is [UnauthorizedAccessException] -or $cause -is [Security.SecurityException]) {
    WriteResult @{ reason = 'permission' }
  } elseif ($cause -is [IO.FileNotFoundException] -or $cause -is [IO.DirectoryNotFoundException]) {
    WriteResult @{ reason = 'not-found' }
  } else {
    WriteResult @{ reason = 'unavailable' }
  }
}
`;

function inspectWindows(path: string | undefined, browse: boolean, mode: Kind, fallback: boolean): Promise<Snapshot> {
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? '';
  const root = parsePath(systemRoot);
  if ('reason' in root) return Promise.reject(new PickerError('unavailable'));
  const executable = win32.join(root.path, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = execFile(executable, ['-NoProfile', '-NonInteractive', '-NoLogo', '-EncodedCommand',
      Buffer.from(windowsMetadataScript, 'utf16le').toString('base64')], {
      cwd: win32.dirname(executable), windowsHide: true, shell: false, encoding: 'utf8',
      maxBuffer: 12 * 1024 * 1024, timeout: 15_000, killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (error) { reject(new PickerError('unavailable')); return; }
      try {
        const snapshot = JSON.parse(stdout) as Snapshot | { reason: Reason };
        if ('reason' in snapshot) { reject(new PickerError(snapshot.reason)); return; }
        resolve(snapshot);
      } catch { reject(new PickerError('unavailable')); }
    });
    child.stdin?.on('error', () => { /* execFile reports a failed helper. */ });
    child.stdin?.end(JSON.stringify({ path, browse, mode, fallback }), 'utf8');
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
): Promise<WorkspacePickerResponse> {
  try {
    if (request.mode === 'file' && !projectRoot) return { status: 'error', reason: 'not-selectable' };
    if (request.action === 'select' && !request.path) return { status: 'error', reason: 'invalid-path' };
    const root = projectRoot ? requirePath(projectRoot).path : undefined;
    const defaultPath = parsePath(homedir());
    const home = 'path' in defaultPath ? defaultPath.path : undefined;
    const target = request.path !== undefined ? requirePath(request.path)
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
    const snapshot = windows
      ? await inspectWindows(target?.path, browse, request.mode, browse && !root && request.path === undefined)
      : await inspectPosix(target?.path ?? '/', target?.parts ?? [], browse, request.mode);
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
    const entries = snapshot.entries.filter((entry) =>
      (request.showHidden || !entry.hidden) && (!root || windows || !entry.name.includes('\\')) &&
      (!query || entry.name.toLowerCase().includes(query)) &&
      (entry.kind === 'directory' || supportsFile(entry.name, extensions)),
    ).sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
      const byName = nameOrder.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      return descending ? -byName : byName;
    });
    const offset = request.offset ?? 0;
    const page = entries.slice(offset, offset + PAGE_SIZE).map((entry) => ({ ...entry, path: paths.join(selected, entry.name) }));
    return {
      status: 'listing', path: selected,
      parentPath: selected === base ? null : paths.dirname(selected),
      breadcrumbs: crumbTrail(base, selected, root && paths.basename(root) || undefined),
      locations, entries: page,
      nextOffset: offset + page.length < entries.length ? offset + page.length : null,
      truncated: snapshot.truncated,
    };
  } catch (error) {
    return { status: 'error', reason: errorReason(error) };
  }
}
