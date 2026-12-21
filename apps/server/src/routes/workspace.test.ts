import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { NativeFolderPickerResult } from '../infrastructure/fs/native-folder-picker.js';
import { LocalWorkspaceFs } from '../infrastructure/fs/workspace-fs.js';
import { createWorkspaceRoutes } from './workspace.js';

const localOrigin = 'http://127.0.0.1:5173';
const frontendHost = '127.0.0.1:5173';
const backendUrl = 'http://127.0.0.1:3001/api/workspace';
const safeHeaders = {
  host: frontendHost,
  origin: localOrigin,
  'sec-fetch-site': 'same-origin',
  'content-type': 'application/json',
  'x-orkeva-folder-picker': '1',
};

function fixture(result: NativeFolderPickerResult = { status: 'selected', path: '/home/user/project' }) {
  const fsPort = new LocalWorkspaceFs();
  const select = vi.fn(async (): Promise<NativeFolderPickerResult> => result);
  const browse = vi.spyOn(fsPort, 'browseLocalFolders').mockResolvedValue({
    currentPath: '/home/user',
    parentPath: '/home',
    folders: [{ name: 'project', path: '/home/user/project' }],
  });
  return { app: new Hono().route('/api/workspace', createWorkspaceRoutes(fsPort, select)), select, browse };
}

function headers(changes: Record<string, string | undefined> = {}): Headers {
  const result = new Headers(safeHeaders);
  for (const [key, name] of Object.entries(changes)) {
    if (name === undefined) result.delete(key);
    else result.set(key, name);
  }
  return result;
}

const request = (app: Hono, opts: { headers?: Headers; body?: string; method?: string } = {}) =>
  app.request(`${backendUrl}/select-folder`, {
    method: opts.method ?? 'POST',
    headers: opts.headers ?? headers(),
    body: opts.body,
  });

describe('opening a native folder picker from the loopback workbench', () => {
  it('works with the Vite-forwarded frontend host, not the backend URL, without using payload contents', async () => {
    const { app, select, browse } = fixture();
    const response = await request(app, { body: JSON.stringify({ path: '/disregard', startingFolder: '/disregard' }) });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ status: 'selected', path: '/home/user/project' });
    expect(select).toHaveBeenCalledExactlyOnceWith();
    expect(browse).not.toHaveBeenCalled();
  });

  it('accepts localhost on the exact requested port, without a body or Fetch Metadata', async () => {
    const { app, select } = fixture();
    const response = await request(app, { headers: headers({
      host: 'localhost:5173', origin: 'http://localhost:5173',
      'sec-fetch-site': undefined, 'content-type': 'application/json; charset=UTF-8',
    }) });
    expect(response.status).toBe(200);
    expect(select).toHaveBeenCalledExactlyOnceWith();
  });

  it.each<Record<string, string | undefined>>([
    { host: undefined }, { origin: undefined }, { origin: 'null' },
    { 'x-orkeva-folder-picker': undefined }, { 'x-orkeva-folder-picker': 'true' },
    { origin: 'https://127.0.0.1:5173' }, { origin: 'http://127.0.0.1:3001' },
    { origin: 'http://localhost:5173' }, { origin: localOrigin + '/' },
    { origin: 'https://example.invalid' }, { 'sec-fetch-site': 'cross-site' },
    { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' },
    { host: 'example.invalid:5173', origin: 'http://example.invalid:5173' },
    { host: 'localhost.example.invalid:5173', origin: 'http://localhost.example.invalid:5173' },
    { host: 'localhost:65536', origin: 'http://localhost:65536' },
    { host: '[::1]:5173', origin: 'http://[::1]:5173' },
    { host: undefined, 'x-forwarded-host': frontendHost, 'x-forwarded-proto': 'http' },
  ])('rejects untrusted request headers before invoking the OS: %j', async (changes) => {
    const { app, select } = fixture();
    const response = await request(app, { headers: headers(changes) });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'Forbidden' });
    expect(select).not.toHaveBeenCalled();
  });

  it.each([undefined, 'text/plain', 'application/x-www-form-urlencoded', 'application/json, text/plain'])(
    'rejects a non-JSON media type before invoking the OS: %j',
    async (type) => {
      const { app, select } = fixture();
      expect((await request(app, { headers: headers({ 'content-type': type }) })).status).toBe(415);
      expect(select).not.toHaveBeenCalled();
    },
  );

  it.each(['cancelled', 'unavailable', 'busy', 'error'] as const)('returns a typed %s result without a path', async (status) => {
    const { app, select } = fixture({ status });
    const response = await request(app, { body: '{}' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status });
    expect(select).toHaveBeenCalledExactlyOnceWith();
  });

  it('does not expose adapter failure details', async () => {
    const { app, select } = fixture();
    select.mockRejectedValueOnce(new Error('private OS picker error'));
    const response = await request(app);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'error' });
  });

  it('never launches from built-in folder browsing, GET, or a preflight', async () => {
    const { app, select, browse } = fixture();
    const listing = await app.request(`${backendUrl}/folders?path=%2Fhome%2Fuser`);
    expect(listing.status).toBe(200);
    expect(await listing.json()).toMatchObject({ currentPath: '/home/user' });
    expect(browse).toHaveBeenCalledExactlyOnceWith('/home/user');
    expect((await request(app, { method: 'GET' })).status).toBe(404);
    const preflight = await request(app, { method: 'OPTIONS' });
    expect(preflight.status).toBe(404);
    expect(preflight.headers.has('access-control-allow-origin')).toBe(false);
    expect(select).not.toHaveBeenCalled();
  });
});
