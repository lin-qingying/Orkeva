import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { requirePreviewPort, requirePreviewProfile } from '../preview-profile.js';

const name = 'orkeva-verified-canvas-preview';
const initScript = fileURLToPath(new URL('../../../../scripts/prepare-verified-canvas-preview.mjs', import.meta.url));
const cleanups: string[] = [];
afterEach(() => { while (cleanups.length) rmSync(cleanups.pop()!, { recursive: true, force: true }); });

function fixtures() {
  const root = realpathSync(mkdtempSync(join(os.tmpdir(), 'orkeva-preview-profile-test-')));
  cleanups.push(root);
  const web = join(root, 'web');
  const data = join(root, 'test-' + name);
  mkdirSync(web);
  writeFileSync(join(web, 'index.html'), '<!doctype html><title>Synthetic test</title>');
  writeFileSync(join(web, name + '.json'), JSON.stringify({ format: 1, profile: name }));
  return { root, web, data, env: { ORKEVA_PREVIEW_DATA_DIR: data } };
}

const args = ['--verified-canvas-preview'];
const init = (path: string, ...rest: string[]) => execFileSync(process.execPath, [initScript, path, ...rest], { stdio: 'pipe' });

it('rejects missing explicit entry, development or ordinary data variable without creating a directory', () => {
  const { web, data, env } = fixtures();
  expect(() => requirePreviewProfile(web, [], env)).toThrow('runs only with');
  expect(() => requirePreviewProfile(web, [...args, '--dev'], env)).toThrow('runs only with');
  expect(() => requirePreviewProfile(web, args, { ...env, ORKEVA_DATA_DIR: data })).toThrow('Unset ORKEVA_DATA_DIR');
  expect(() => requirePreviewProfile(web, args, {})).toThrow('Set ORKEVA_PREVIEW_DATA_DIR');
  expect(existsSync(data)).toBe(false);
});

it('accepts the initializer’s existing isolated path only with the matching Web bundle', () => {
  const { web, data, env } = fixtures();
  init(data);
  expect(requirePreviewProfile(web, args, env)).toBe(data);
  expect(existsSync(join(data, 'orkeva.db'))).toBe(false);
  rmSync(join(web, name + '.json'));
  expect(() => requirePreviewProfile(web, args, env)).toThrow('marker');
});

it('refuses unmarked or aliased data directories and database files; it never creates the DB', () => {
  const { web, data, env } = fixtures();
  const other = join(dirname(data), 'ordinary');
  mkdirSync(other);
  expect(() => requirePreviewProfile(web, args, { ORKEVA_PREVIEW_DATA_DIR: other })).toThrow('preview directory');
  const alias = join(dirname(data), 'alias-' + name);
  symlinkSync(other, alias, 'dir');
  expect(() => requirePreviewProfile(web, args, { ORKEVA_PREVIEW_DATA_DIR: alias })).toThrow('canonical path');

  init(data);
  let db = join(data, 'orkeva.db');
  const ordinaryFile = join(other, 'orkeva.db');
  writeFileSync(ordinaryFile, 'synthetic sentinel');
  symlinkSync(ordinaryFile, db);
  expect(() => requirePreviewProfile(web,args,env)).toThrow('independent regular files');
  rmSync(db);
  linkSync(ordinaryFile, db);
  expect(() => requirePreviewProfile(web,args,env)).toThrow('independent regular files');
});

it('does not accept a copied profile marker in another directory', () => {
  const { web, data, env } = fixtures();
  init(data);
  const alias = join(dirname(data), 'other-' + name);
  mkdirSync(alias);
  const marker = '.' + name + '.json';
  writeFileSync(join(alias, marker), readFileSync(join(data, marker)));
  expect(() => requirePreviewProfile(web,args,{ ORKEVA_PREVIEW_DATA_DIR: alias })).toThrow('different location');
  expect(requirePreviewProfile(web,args,env)).toBe(data);
});

it('only copies a standalone backup to a new destination and does not touch the source', () => {
  const { root, web, data, env } = fixtures();
  const backup = join(root, 'offline-backup.db');
  const synthetic = new DatabaseSync(backup);
  synthetic.exec("CREATE TABLE fixture (name TEXT); INSERT INTO fixture VALUES ('ordinary-synthetic')");
  synthetic.close();
  const original = readFileSync(backup);
  writeFileSync(backup + '-wal','synthetic sidecar');
  expect(() => init(data, '--from-offline-backup', backup)).toThrow();
  expect(existsSync(data)).toBe(false);
  rmSync(backup + '-wal');
  init(data, '--from-offline-backup', backup);
  expect(requirePreviewProfile(web,args,env)).toBe(data);
  expect(readFileSync(join(data,'orkeva.db'))).toEqual(original);
  expect(readFileSync(backup)).toEqual(original);
  expect(() => init(data, '--from-offline-backup', backup)).toThrow();
});

it('never marks a destination with an invalid SQLite copy as ready', () => {
  const { root, web, data, env } = fixtures();
  const junk = join(root, 'not-a-db');
  writeFileSync(junk, 'synthetic not SQLite');
  expect(() => init(data, '--from-offline-backup', junk)).toThrow();
  expect(existsSync(join(data, '.' + name + '.json'))).toBe(false);
  expect(() => requirePreviewProfile(web,args,env)).toThrow('marker');
});

it('requires a dedicated preview port without an ordinary port variable or fallback', () => {
  for (const input of [undefined, '', 'abc', '0', '65536', '3210', '5173', '2e4', ' 43210']) {
    expect(() => requirePreviewPort({ ORKEVA_PREVIEW_PORT: input })).toThrow('dedicated port');
  }
  expect(() => requirePreviewPort({ PORT: '3210', ORKEVA_PREVIEW_PORT: '43210' })).toThrow('Unset PORT');
  expect(() => requirePreviewPort({ ORKEVA_WEB_PORT: '5173', ORKEVA_PREVIEW_PORT: '43210' })).toThrow('Unset PORT');
  expect(requirePreviewPort({ ORKEVA_PREVIEW_PORT: '43210' })).toBe(43210);
});

it('prepares a private work directory and fails closed if it was replaced by an alias', () => {
  const { root, web, data, env } = fixtures();
  init(data);
  const project = join(data,'workspace');
  expect(existsSync(project)).toBe(true);
  rmSync(project, { recursive: true });
  symlinkSync(root, project, 'dir');
  expect(() => requirePreviewProfile(web,args,env)).toThrow('workspace folder');
});

it('refuses a backup shared by another hard link', () => {
  const { root, data } = fixtures();
  const source = join(root,'source.db');
  const alias = join(root,'alias.db');
  new DatabaseSync(source).close();
  linkSync(source, alias);
  expect(() => init(data, '--from-offline-backup', alias)).toThrow();
  expect(existsSync(data)).toBe(false);
});
