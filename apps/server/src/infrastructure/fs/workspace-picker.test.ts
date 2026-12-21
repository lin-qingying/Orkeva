import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { pickWorkspacePath } from './workspace-picker.js';

const temporary: string[] = [];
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
