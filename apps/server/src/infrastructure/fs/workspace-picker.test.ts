import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspacePickerRequestSchema } from '@orkeva/shared';
import { closeWorkspacePicker, pickWorkspacePath, warmWorkspacePicker } from './workspace-picker.js';

const temporary: string[] = [];
afterAll(closeWorkspacePicker);
async function fixture() {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'orkeva-picker-'));
  temporary.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((entry) => fs.rm(entry, { recursive: true, force: true })));
});

describe('workspace picker', () => {
  it('lists only directories outside registered workspaces and supports dot hidden toggling', async () => {
    const root = await fixture();
    await Promise.all([
      fs.mkdir(path.join(root, 'Sub 2')),
      fs.mkdir(path.join(root, 'Sub 10')),
      fs.mkdir(path.join(root, '.隐密')),
      fs.writeFile(path.join(root, 'not a directory.txt'), 'private test content'),
    ]);
    const started = performance.now();
    const listing = await pickWorkspacePath({ action: 'browse', mode: 'directory', path: root });
    const firstBrowseMs = performance.now() - started;
    expect(listing.status).toBe('listing');
    if (listing.status !== 'listing') return;
    expect(listing.entries.map((entry) => [entry.name, entry.kind, entry.hidden])).toEqual([
      ['Sub 2', 'directory', false], ['Sub 10', 'directory', false],
    ]);
    expect(listing.breadcrumbs.at(-1)?.path).toBe(root);
    expect(listing.entries.every((entry) => path.dirname(entry.path) === root)).toBe(true);
    const hiddenStarted = performance.now();
    const hidden = await pickWorkspacePath({ action: 'browse', mode: 'directory', path: root, showHidden: true });
    if (process.platform === 'win32' && process.env.CI) {
      console.info(`Windows picker directory browse: first ${Math.round(firstBrowseMs)} ms, repeat ${Math.round(performance.now() - hiddenStarted)} ms`);
    }
    expect(hidden).toMatchObject({ status: 'listing', entries: expect.arrayContaining([{ name: '.隐密', kind: 'directory', path: path.join(root, '.隐密'), hidden: true }]) });
    expect(hidden).not.toHaveProperty('content');
    // The first two real helper processes may share a slow cold start on a Windows runner.
  }, process.platform === 'win32' ? 35_000 : undefined);

  it('scopes navigation and emits the selected repository-relative file path', async () => {
    const root = await fixture();
    const nested = path.join(root, '子 文件夹');
    await fs.mkdir(nested);
    const target = path.join(nested, '文件.TAR.GZ');
    await fs.writeFile(target, 'not read');
    await fs.writeFile(path.join(nested, 'ignore.txt'), 'not read');
    const first = await pickWorkspacePath({ action: 'browse', mode: 'file' }, root);
    expect(first).toMatchObject({ status: 'listing', path: root, parentPath: null, locations: [{ kind: 'project', path: root }] });
    const listing = await pickWorkspacePath({ action: 'browse', mode: 'file', path: nested, extensions: ['.tar.gz'] }, root);
    expect(listing).toMatchObject({ status: 'listing', parentPath: root, breadcrumbs: [
      { path: root, name: path.basename(root) }, { path: nested, name: '子 文件夹' },
    ], entries: [{ path: target, name: '文件.TAR.GZ', kind: 'file', hidden: false }] });
    await expect(pickWorkspacePath({ action: 'select', mode: 'file', path: target, extensions: ['TAR.GZ'] }, root))
      .resolves.toEqual({ status: 'selected', path: target, kind: 'file', relativePath: '子 文件夹/文件.TAR.GZ' });
    await expect(pickWorkspacePath({ action: 'select', mode: 'file', path: target, extensions: ['txt'] }, root))
      .resolves.toEqual({ status: 'error', reason: 'not-selectable' });
  });

  it('resolves an explicit quick file reference under the registered root and validates selection afresh', async () => {
    const root = await fixture();
    const dir = path.join(root, 'docs');
    const file = path.join(dir, '文档 📘.md');
    await fs.mkdir(dir);
    await fs.writeFile(file, '');
    const request = { action: 'select', mode: 'file', projectId: 'registered', relativePath: 'docs/文档 📘.md' } as const;
    expect(WorkspacePickerRequestSchema.safeParse(request).success).toBe(true);
    await expect(pickWorkspacePath(request, root)).resolves.toEqual({
      status: 'selected', kind: 'file', path: file, relativePath: request.relativePath,
    });
    await fs.unlink(file);
    await expect(pickWorkspacePath(request, root)).resolves.toEqual({ status: 'error', reason: 'not-found' });
    for (const relativePath of ['a/../outside', 'a/./b', 'a//b', '/etc', 'dir/', 'a\\b', 'a\0b', 'a\ud800b']) {
      const invalid = { ...request, relativePath };
      expect(WorkspacePickerRequestSchema.safeParse(invalid).success).toBe(false);
      await expect(pickWorkspacePath(invalid, root)).resolves.toEqual({ status: 'error', reason: 'invalid-path' });
    }
    for (const invalid of [{ ...request, path: file }, { ...request, action: 'browse' },
      { ...request, mode: 'directory' }, { ...request, projectId: undefined }]) {
      expect(WorkspacePickerRequestSchema.safeParse(invalid).success).toBe(false);
    }
  }, process.platform === 'win32' ? 35_000 : undefined);

  it('requires a registered scope for file mode and rejects escapes before traversing the target', async () => {
    const root = await fixture();
    const sibling = root + '-sibling';
    temporary.push(sibling);
    await fs.mkdir(sibling);
    await expect(pickWorkspacePath({ action: 'browse', mode: 'file', path: root }))
      .resolves.toEqual({ status: 'error', reason: 'not-selectable' });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'file', path: sibling }, root))
      .resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: root + path.sep + '..' }))
      .resolves.toEqual({ status: 'error', reason: 'invalid-path' });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: 'relative' }))
      .resolves.toEqual({ status: 'error', reason: 'invalid-path' });
  });

  it('distinguishes absent paths, non-directories, selection kinds and invalid selections', async () => {
    const root = await fixture();
    const file = path.join(root, 'text.txt');
    await fs.writeFile(file, 'test');
    await expect(pickWorkspacePath({ action: 'select', mode: 'directory', path: root }))
      .resolves.toEqual({ status: 'selected', kind: 'directory', path: root });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: file }))
      .resolves.toEqual({ status: 'error', reason: 'not-directory' });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: path.join(root, 'absent') }))
      .resolves.toEqual({ status: 'error', reason: 'not-found' });
    await expect(pickWorkspacePath({ action: 'select', mode: 'directory', path: file }))
      .resolves.toEqual({ status: 'error', reason: 'not-selectable' });
    await expect(pickWorkspacePath({ action: 'select', mode: 'directory' }))
      .resolves.toEqual({ status: 'error', reason: 'invalid-path' });
  });

  it('neither lists nor traverses symlinks or Windows junctions, including chains', async () => {
    const root = await fixture();
    const outside = await fixture();
    const target = path.join(outside, 'outside.txt');
    const link = path.join(root, 'linked');
    await fs.writeFile(target, 'outside');
    await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    const listing = await pickWorkspacePath({ action: 'browse', mode: 'file' }, root);
    expect(listing).toMatchObject({ status: 'listing', entries: [] });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: link }))
      .resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
    await expect(pickWorkspacePath({ action: 'select', mode: 'file', path: path.join(link, 'outside.txt') }, root))
      .resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
  });

  it('sorts and pages deterministically after applying a query', async () => {
    const root = await fixture();
    await Promise.all(Array.from({ length: 117 }, (_, index) => fs.mkdir(path.join(root, 'Project ' + index))));
    await fs.mkdir(path.join(root, 'unmatched'));
    const request = { action: 'browse', mode: 'directory', path: root, query: 'PROJECT ', sort: 'name-desc' } as const;
    const first = await pickWorkspacePath(request);
    const second = await pickWorkspacePath({ ...request, offset: 100 });
    expect(first.status).toBe('listing');
    expect(second.status).toBe('listing');
    if (first.status !== 'listing' || second.status !== 'listing') return;
    const expected = Array.from({ length: 117 }, (_, index) => 'Project ' + (116 - index));
    expect([...first.entries, ...second.entries].map(({ name }) => name)).toEqual(expected);
    expect(first.nextOffset).toBe(100);
    expect(second.nextOffset).toBeNull();
    expect(first.truncated).toBe(false);
  });

  it('reuses names across simultaneous views, never reuses them for selection, and refreshes on demand', async () => {
    const root = await fixture();
    const first = path.join(root, 'first');
    const later = path.join(root, 'later');
    await fs.mkdir(first);
    const request = { action: 'browse', mode: 'directory', path: root } as const;
    const reads = vi.spyOn(fs, 'opendir');
    try {
      await Promise.all([{}, { query: 'f' }, { sort: 'name-desc' as const }, { showHidden: true }]
        .map(patch => expect(pickWorkspacePath({ ...request, ...patch })).resolves.toMatchObject({
          status: 'listing', entries: [{ name: 'first' }],
        })));
      if (process.platform !== 'win32') expect(reads).toHaveBeenCalledTimes(1);
      await fs.rm(first, { recursive: true });
      await fs.mkdir(later);
      // A listing is a short-lived display snapshot; submitting a row must check the disk now.
      await expect(pickWorkspacePath({ ...request, query: 'later' })).resolves.toMatchObject({ status: 'listing', entries: [] });
      await expect(pickWorkspacePath({ action: 'select', mode: 'directory', path: first }))
        .resolves.toEqual({ status: 'error', reason: 'not-found' });
      await expect(pickWorkspacePath({ ...request, refresh: true })).resolves.toMatchObject({
        status: 'listing', entries: [{ name: 'later' }],
      });
      if (process.platform !== 'win32') expect(reads).toHaveBeenCalledTimes(2);
    } finally { reads.mockRestore(); }
  }, process.platform === 'win32' ? 45_000 : undefined);

  it('cancels one listing subscriber without interrupting a coalesced subscriber', async () => {
    const root = await fixture();
    await fs.mkdir(path.join(root, 'shared folder'));
    const cancellation = new AbortController();
    const request = { action: 'browse', mode: 'directory', path: root } as const;
    const abandoned = pickWorkspacePath(request, undefined, cancellation.signal);
    const live = pickWorkspacePath({ ...request, query: 'shared' });
    cancellation.abort();
    await expect(abandoned).resolves.toEqual({ status: 'error', reason: 'unavailable' });
    await expect(live).resolves.toMatchObject({ status: 'listing', entries: [{ name: 'shared folder' }] });
  }, process.platform === 'win32' ? 20_000 : undefined);

  it('does not share snapshots between project scopes, and reads do not extend their lifetime', async () => {
    const root = await fixture();
    const request = { action: 'browse', mode: 'file', path: root, projectId: 'one' } as const;
    const time = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      await expect(pickWorkspacePath(request, root)).resolves.toMatchObject({ status: 'listing', entries: [] });
      await fs.writeFile(path.join(root, 'new.txt'), '');
      time.mockReturnValue(1_004_000);
      await expect(pickWorkspacePath(request, root)).resolves.toMatchObject({ status: 'listing', entries: [] });
      await expect(pickWorkspacePath({ ...request, projectId: 'two' }, root))
        .resolves.toMatchObject({ status: 'listing', entries: [{ name: 'new.txt' }] });
      time.mockReturnValue(1_006_000);
      await expect(pickWorkspacePath(request, root)).resolves.toMatchObject({ status: 'listing', entries: [{ name: 'new.txt' }] });
    } finally { time.mockRestore(); }
  }, process.platform === 'win32' ? 45_000 : undefined);

  it('filters and pages a real 2,048-entry directory without reopening it for either view', async () => {
    const root = await fixture();
    for (let i = 0; i < 2048; i += 64) {
      await Promise.all(Array.from({ length: 64 }, (_, j) => fs.mkdir(path.join(root, 'item-' + (i + j)))));
    }
    const request = { action: 'browse', mode: 'directory', path: root } as const;
    const reads = vi.spyOn(fs, 'opendir');
    try {
      const start = performance.now();
      const first = await pickWorkspacePath(request);
      const indexed = performance.now();
      const page = await pickWorkspacePath({ ...request, offset: 2000 });
      const paged = performance.now();
      const filtered = await pickWorkspacePath({ ...request, query: 'item-2047' });
      const done = performance.now();
      expect(first).toMatchObject({ status: 'listing', nextOffset: 100 });
      expect(page).toMatchObject({ status: 'listing', nextOffset: null });
      if (page.status === 'listing') expect(page.entries).toHaveLength(48);
      expect(filtered).toMatchObject({ status: 'listing', entries: [{ name: 'item-2047' }], nextOffset: null });
      if (process.platform !== 'win32') expect(reads).toHaveBeenCalledTimes(1);
      console.info(`Picker 2048 entries (${process.platform}): initial ${(indexed - start).toFixed(1)} ms; page ${(paged - indexed).toFixed(1)} ms; filter ${(done - paged).toFixed(1)} ms`);
    } finally { reads.mockRestore(); }
  }, 60_000);

  it.skipIf(process.platform === 'win32')('bounds unusually large directory scans', async () => {
    const root = await fixture();
    for (let start = 0; start < 10_001; start += 100) {
      await Promise.all(Array.from({ length: Math.min(100, 10_001 - start) }, (_, index) =>
        fs.mkdir(path.join(root, 'entry ' + (start + index)))));
    }
    const listing = await pickWorkspacePath({ action: 'browse', mode: 'directory', path: root });
    expect(listing).toMatchObject({ status: 'listing', truncated: true, nextOffset: 100 });
    if (listing.status === 'listing') expect(listing.entries).toHaveLength(100);
  }, 30_000);

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('maps a permission error without revealing the OS error', async () => {
    const root = await fixture();
    const blocked = path.join(root, 'no-access');
    await fs.mkdir(blocked);
    await fs.chmod(blocked, 0);
    try {
      await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: blocked }))
        .resolves.toEqual({ status: 'error', reason: 'permission' });
    } finally {
      await fs.chmod(blocked, 0o700);
    }
  });

  it.skipIf(process.platform === 'win32')('preserves spaces in POSIX selections and rejects attachment-ambiguous backslashes', async () => {
    const root = await fixture();
    const spaced = path.join(root, 'dir with a trailing space ');
    await fs.mkdir(spaced);
    await expect(pickWorkspacePath({ action: 'select', mode: 'directory', path: spaced }))
      .resolves.toEqual({ status: 'selected', path: spaced, kind: 'directory' });
    const ambiguous = path.join(root, 'literal\\backslash.txt');
    await fs.writeFile(ambiguous, '');
    await expect(pickWorkspacePath({ action: 'select', mode: 'file', path: ambiguous }, root))
      .resolves.toEqual({ status: 'error', reason: 'not-selectable' });
  });

  it.skipIf(process.platform !== 'win32')('warms once and reuses actual Windows PowerShell across never-opened folders and a fresh selection', async () => {
    const root = await fixture();
    const rows = await Promise.all(['第一', 'second', 'third'].map(async name => {
      const folder = path.join(root, name);
      await fs.mkdir(path.join(folder, 'marker ' + name), { recursive: true });
      return { name, folder };
    }));
    closeWorkspacePicker();
    const start = performance.now();
    const pid = await warmWorkspacePicker();
    const bootMs = performance.now() - start;
    expect(pid).toBeGreaterThan(0);
    const browseTimes: number[] = [];
    for (const { name, folder } of rows) {
      const begin = performance.now();
      const result = await pickWorkspacePath({ action: 'browse', mode: 'directory', path: folder });
      browseTimes.push(performance.now() - begin);
      expect(result).toMatchObject({ status: 'listing', path: folder, entries: [{ name: 'marker ' + name }] });
      expect(await warmWorkspacePicker()).toBe(pid);
    }
    const beginSelect = performance.now();
    await expect(pickWorkspacePath({ action: 'select', mode: 'directory', path: rows[0]!.folder }))
      .resolves.toEqual({ status: 'selected', kind: 'directory', path: rows[0]!.folder });
    const selectMs = performance.now() - beginSelect;
    expect(await warmWorkspacePicker()).toBe(pid);
    console.info(`Windows picker startup ${Math.round(bootMs)} ms; three distinct uncached folders ${browseTimes.map(x => Math.round(x)).join(', ')} ms; fresh select ${Math.round(selectMs)} ms`);
  }, 75_000);

  it.skipIf(process.platform !== 'win32')('filters real Windows Hidden attributes without opening a dialog', async () => {
    const root = await fixture();
    const hidden = path.join(root, 'hidden without dot');
    await fs.mkdir(hidden);
    const systemRoot = process.env.SystemRoot;
    if (!systemRoot) throw new Error('Windows test environment is missing SystemRoot');
    const attrib = path.join(systemRoot, 'System32', 'attrib.exe');
    await promisify(execFile)(attrib, ['+H', hidden], { shell: false, windowsHide: true });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: root }))
      .resolves.toMatchObject({ status: 'listing', entries: [] });
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: root, showHidden: true }))
      .resolves.toMatchObject({ status: 'listing', entries: [{ name: 'hidden without dot', kind: 'directory', path: hidden, hidden: true }] });
  }, 15_000);

  it.skipIf(process.platform !== 'win32')('rejects UNC and device syntax without probing it; rejects ADS, reserved and drive-relative names', async () => {
    for (const value of ['\\\\does-not-exist.invalid\\share', '\\\\.\\pipe\\inaccessible', '\\\\?\\C:\\hidden']) {
      await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: value }))
        .resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
    }
    for (const value of ['C:relative', 'C:\\safe:stream', 'C:\\NUL.txt', 'C:\\alt.\\file']) {
      await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: value }))
        .resolves.toEqual({ status: 'error', reason: 'invalid-path' });
    }
  });

  it.skipIf(process.platform !== 'win32')('exposes vetted Windows drives, rejects an unknown drive, and caps parent navigation at the drive root', async () => {
    const fixtureRoot = await fixture();
    const driveRoot = path.parse(fixtureRoot).root;
    const initial = await pickWorkspacePath({ action: 'browse', mode: 'directory', path: driveRoot });
    expect(initial).toMatchObject({ status: 'listing', parentPath: null, breadcrumbs: [{ name: driveRoot, path: driveRoot }] });
    if (initial.status !== 'listing') return;
    const available = initial.locations.filter(location => location.kind === 'drive').map(({ path: value }) => value);
    expect(available).toContain(driveRoot);
    const free = [...'ZYXWVUTSRQPONMLKJIHGFEDCBA'].map((letter) => letter + ':\\').find((drive) => !available.includes(drive));
    if (!free) return;
    await expect(pickWorkspacePath({ action: 'browse', mode: 'directory', path: free }))
      .resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
  }, 10_000);
});
