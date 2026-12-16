import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorktreeManager } from '../infrastructure/git/worktree-manager.js';

const execute = promisify(execFile);
async function git(cwd: string, ...args: string[]) {
  const result = await execute('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args,
  ], { cwd });
  return result.stdout.trim();
}

describe('worktree integrity (real local Git, disposable files)', () => {
  let root: string;
  let main: string;
  let data: string;
  let manager: WorktreeManager;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-worktree-test-'));
    main = path.join(root, 'main');
    data = path.join(root, 'data');
    manager = new WorktreeManager(data);
    await fs.mkdir(main);
    await git(main, 'init', '-q');
    await fs.writeFile(path.join(main, 'one.txt'), 'first version');
    await fs.writeFile(path.join(main, 'two.bin'), Buffer.from([1, 0, 2]));
    await git(main, 'add', '.');
    await git(main, 'commit', '-qm', 'initial');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  async function create(name = 'fork') {
    const fork = await manager.createWorktree(main, 'task', name);
    if (!fork) throw new Error('expected a new isolated worktree');
    return fork.worktreePath;
  }

  it('persists the exact dirty baseline and applies only changes made after forking', async () => {
    await fs.writeFile(path.join(main, 'one.txt'), 'staged');
    await git(main, 'add', 'one.txt');
    await fs.writeFile(path.join(main, 'one.txt'), 'unstaged');
    const inherited = '草稿 空格.txt';
    await fs.writeFile(path.join(main, inherited), 'untracked');
    const wt = await create();
    expect(await fs.readFile(path.join(wt, 'one.txt'), 'utf8')).toBe('unstaged');
    expect(await fs.readFile(path.join(wt, inherited), 'utf8')).toBe('untracked');
    await fs.writeFile(path.join(main, 'one.txt'), 'later edit');
    await fs.writeFile(path.join(main, inherited), 'later draft');
    const bytes = Buffer.from([7, 0, 0, 255]);
    await fs.writeFile(path.join(wt, 'two.bin'), bytes);
    await fs.writeFile(path.join(wt, 'new file.txt'), 'actually changed');

    const restored = new WorktreeManager(data);
    const result = await restored.applyWorktreeToMain(main, wt, [
      { path: 'one.txt', role: 'deleted' },
      { path: inherited, role: 'modified' },
    ]);
    expect(result.appliedFiles.sort()).toEqual(['new file.txt', 'two.bin']);
    expect(result.deletedFiles).toEqual([]);
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('later edit');
    expect(await fs.readFile(path.join(main, inherited), 'utf8')).toBe('later draft');
    expect(await fs.readFile(path.join(main, 'two.bin'))).toEqual(bytes);
    expect(await git(main, 'show', ':one.txt')).toBe('staged');
    expect(await restored.applyWorktreeToMain(main, wt)).toEqual({ appliedFiles: [], deletedFiles: [] });
  });

  it('includes staged renames and deletions, even when the fork reverts to clean HEAD', async () => {
    const renamed = '重命名 file.txt';
    await git(main, 'mv', 'one.txt', renamed);
    await git(main, 'rm', '-q', 'two.bin');
    const wt = await create();
    expect(await fs.readFile(path.join(wt, renamed), 'utf8')).toBe('first version');
    await expect(fs.stat(path.join(wt, 'one.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.stat(path.join(wt, 'two.bin'))).rejects.toMatchObject({ code: 'ENOENT' });
    await fs.rename(path.join(wt, renamed), path.join(wt, 'one.txt'));
    await git(wt, 'restore', 'two.bin');
    expect(await git(wt, 'status', '--porcelain')).toBe('');
    const result = await manager.applyWorktreeToMain(main, wt);
    expect(result.appliedFiles.sort()).toEqual(['one.txt', 'two.bin']);
    expect(result.deletedFiles).toEqual([renamed]);
    await expect(fs.stat(path.join(main, renamed))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(main, 'two.bin'))).toEqual(Buffer.from([1, 0, 2]));
  });

  it('handles an unstaged deletion and a rename of an originally untracked file', async () => {
    await fs.unlink(path.join(main, 'one.txt'));
    await fs.writeFile(path.join(main, 'draft.md'), 'my draft');
    const wt = await create();
    await expect(fs.stat(path.join(wt, 'one.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
    const renamed = process.platform === 'win32' ? 'renamed.txt' : '  new -> file\n.txt';
    await fs.rename(path.join(wt, 'draft.md'), path.join(wt, renamed));
    await fs.unlink(path.join(wt, 'two.bin'));
    const result = await manager.applyWorktreeToMain(main, wt);
    expect(result.appliedFiles).toEqual([renamed]);
    expect(result.deletedFiles.sort()).toEqual(['draft.md', 'two.bin']);
    expect(await fs.readFile(path.join(main, renamed), 'utf8')).toBe('my draft');
  });

  it.each(['modify', 'delete', 'create'])('preflights all files before a %s conflict', async (kind) => {
    const wt = await create();
    const filename = kind === 'create' ? 'zz.txt' : 'two.bin';
    await fs.writeFile(path.join(wt, 'one.txt'), 'should not be published');
    if (kind === 'delete') await fs.unlink(path.join(wt, filename));
    else await fs.writeFile(path.join(wt, filename), 'fork');
    await fs.writeFile(path.join(main, filename), 'user change');
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/冲突/);
    expect(await fs.readFile(path.join(main, filename), 'utf8')).toBe('user change');
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
  });

  it('rejects an incomplete fork instead of running on HEAD; never destroys an existing fork', async () => {
    await fs.writeFile(path.join(main, 'draft.md'), 'untracked');
    const failing = vi.spyOn(fs, 'copyFile').mockRejectedValueOnce(new Error('simulated copy failure'));
    expect(await manager.createWorktree(main, 'task', 'fork')).toBeNull();
    failing.mockRestore();
    const wt = await create();
    await fs.writeFile(path.join(wt, 'draft.md'), 'unique data');
    expect(await manager.createWorktree(main, 'task', 'fork')).toBeNull();
    expect(await fs.readFile(path.join(wt, 'draft.md'), 'utf8')).toBe('unique data');
  });

  it('refuses an old or corrupt baseline and preserves its files even during cleanup', async () => {
    const wt = await create();
    await fs.writeFile(path.join(wt, 'one.txt'), 'pending');
    const manifest = path.join(await git(wt, 'rev-parse', '--absolute-git-dir'), 'orkeva-fork-v1.json');
    const record = JSON.parse(await fs.readFile(manifest, 'utf8'));
    record.baseline.files = [];
    await fs.writeFile(manifest, JSON.stringify(record));
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/基线/);
    await fs.unlink(manifest);
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/基线/);
    await manager.cleanupTaskWorktrees(main, 'task');
    expect(await fs.readFile(path.join(wt, 'one.txt'), 'utf8')).toBe('pending');
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
  });

  it('protects untracked edits and committed changes from task cleanup; cleans an untouched fork', async () => {
    const clean = await create('clean');
    const dirty = await create('dirty');
    const committed = await create('committed');
    await fs.writeFile(path.join(dirty, 'draft'), 'not yet saved');
    await git(committed, 'commit', '-qm', 'keep this commit', '--allow-empty');
    await manager.cleanupTaskWorktrees(main, 'task');
    await expect(fs.stat(clean)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(dirty, 'draft'), 'utf8')).toBe('not yet saved');
    expect(await git(committed, 'log', '-1', '--format=%s')).toBe('keep this commit');
  });

  it.skipIf(process.platform === 'win32')('retains executable-only changes without changing the bytes', async () => {
    await fs.chmod(path.join(main, 'one.txt'), 0o644);
    const wt = await create();
    await fs.chmod(path.join(wt, 'one.txt'), 0o755);
    expect((await manager.applyWorktreeToMain(main, wt)).appliedFiles).toEqual(['one.txt']);
    expect((await fs.stat(path.join(main, 'one.txt'))).mode & 0o777).toBe(0o755);
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
  });

  it('refuses to publish to a different branch even at the same commit', async () => {
    const wt = await create();
    await fs.writeFile(path.join(wt, 'one.txt'), 'draft');
    await git(main, 'switch', '-qc', 'unrelated-branch');
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/版本/);
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
  });

  it('keeps ignored local files on cleanup and never imports them into the source', async () => {
    await fs.writeFile(path.join(main, '.gitignore'), 'local.txt\n');
    await git(main, 'add', '.gitignore');
    await git(main, 'commit', '-qm', 'ignore scratch');
    const wt = await create();
    await fs.writeFile(path.join(wt, 'local.txt'), 'local only');
    expect(await manager.applyWorktreeToMain(main, wt)).toEqual({ appliedFiles: [], deletedFiles: [] });
    await manager.cleanupTaskWorktrees(main, 'task');
    expect(await fs.readFile(path.join(wt, 'local.txt'), 'utf8')).toBe('local only');
    await expect(fs.stat(path.join(main, 'local.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a partially checked-out source instead of turning absent paths into deletions', async () => {
    await git(main, 'update-index', '--skip-worktree', 'one.txt');
    expect(await manager.createWorktree(main, 'task', 'fork')).toBeNull();
  });

  it.each(['main', 'fork'])('refuses adoption after %s develops a sparse index', async (side) => {
    const wt = await create();
    const directory = side === 'main' ? main : wt;
    await fs.writeFile(path.join(wt, 'draft.txt'), 'must stay in the fork');
    await git(directory, 'update-index', '--skip-worktree', 'one.txt');
    if (side === 'fork') await fs.unlink(path.join(wt, 'one.txt'));
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/稀疏/);
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
    expect(await fs.readFile(path.join(wt, 'draft.txt'), 'utf8')).toBe('must stay in the fork');
    await expect(fs.stat(path.join(main, 'draft.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['main', 'fork'])('refuses adoption after an unresolved merge in %s', async (side) => {
    await git(main, 'switch', '-qc', 'topic');
    await fs.writeFile(path.join(main, 'one.txt'), 'topic');
    await git(main, 'commit', '-qam', 'topic');
    await git(main, 'switch', '-q', '-');
    await fs.writeFile(path.join(main, 'one.txt'), 'ours');
    await git(main, 'commit', '-qam', 'ours');
    const wt = await create();
    const directory = side === 'main' ? main : wt;
    await expect(git(directory, 'merge', '--no-edit', 'topic')).rejects.toThrow();
    const unresolved = await git(directory, 'ls-files', '--unmerged');
    expect(unresolved).toContain('one.txt');
    const mainBytes = await fs.readFile(path.join(main, 'one.txt'));
    await fs.writeFile(path.join(wt, 'work'), 'keep this');
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/冲突/);
    expect(await fs.readFile(path.join(main, 'one.txt'))).toEqual(mainBytes);
    expect(await git(directory, 'ls-files', '--unmerged')).toEqual(unresolved);
    expect(await fs.readFile(path.join(wt, 'work'), 'utf8')).toBe('keep this');
    await expect(fs.stat(path.join(main, 'work'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a branch switch inside a fork even at the original commit', async () => {
    const wt = await create();
    await git(wt, 'switch', '-qc', 'other-branch');
    await fs.writeFile(path.join(wt, 'one.txt'), 'other branch');
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/分支/);
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
    expect(await fs.readFile(path.join(wt, 'one.txt'), 'utf8')).toBe('other branch');
  });

  it('rejects a detached fork switched to an unrelated history', async () => {
    const wt = await create();
    const tree = await git(wt, 'rev-parse', 'HEAD^{tree}');
    const other = await git(wt, 'commit-tree', tree, '-m', 'unrelated root');
    await git(wt, 'switch', '--detach', other);
    await fs.writeFile(path.join(wt, 'one.txt'), 'different parent');
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow(/提交/);
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
    expect(await git(wt, 'rev-parse', 'HEAD')).toBe(other);
  });

  it('allows ordinary detached commits descending from the pinned baseline', async () => {
    const wt = await create();
    await fs.writeFile(path.join(wt, 'one.txt'), 'committed draft');
    await git(wt, 'commit', '-qam', 'draft');
    expect((await manager.applyWorktreeToMain(main, wt)).appliedFiles).toEqual(['one.txt']);
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('committed draft');
  });

  it('rolls back previously installed changes on an interrupted publish', async () => {
    const wt = await create();
    await fs.writeFile(path.join(wt, 'one.txt'), 'new first');
    await fs.writeFile(path.join(wt, 'two.bin'), 'new second');
    const link = fs.link;
    vi.spyOn(fs, 'link').mockImplementationOnce(link).mockRejectedValueOnce(new Error('disk full'));
    await expect(manager.applyWorktreeToMain(main, wt)).rejects.toThrow('disk full');
    expect(await fs.readFile(path.join(main, 'one.txt'), 'utf8')).toBe('first version');
    expect(await fs.readFile(path.join(main, 'two.bin'))).toEqual(Buffer.from([1, 0, 2]));
    expect((await fs.readdir(main)).filter((name) => name.startsWith('.orkeva-apply-'))).toEqual([]);
  });
});
