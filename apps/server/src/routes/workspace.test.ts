import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkspaceNativePickerResponseSchema, type WorkspacePickerRequest, type WorkspacePickerResponse, WorkspacePickerResponseSchema } from '@orkeva/shared';
import { Hono } from 'hono';
import type { NativeWorkspacePicker } from '../infrastructure/fs/native-workspace-picker.js';
import { describe, expect, it, vi } from 'vitest';
import { WorkspaceBindingError } from '../services/workspace-binding.js';
import { createWorkspaceRoutes } from './workspace.js';

const endpoint = 'http://127.0.0.1:3210/api/workspace/picker';
const host = '127.0.0.1:5173';
const origin = `http://${host}`;
const headers = {
  host, origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json',
  'x-orkeva-workspace-picker': '1',
};
const browse = { action: 'browse', mode: 'directory' } as const;
const listing: WorkspacePickerResponse = {
  status: 'listing',
  path: '/selected/path',
  parentPath: '/selected',
  breadcrumbs: [{ name: 'path', path: '/selected/path' }],
  locations: [{ kind: 'root', path: '/' }],
  entries: [{ kind: 'directory', name: 'repo', path: '/selected/path/repo', hidden: false }],
  nextOffset: null,
  truncated: false,
};

function fixture(result: WorkspacePickerResponse = listing) {
  const pick = vi.fn(async (_request: WorkspacePickerRequest, _projectRoot?: string, _signal?: AbortSignal) => result);
  const requireRegisteredProject = vi.fn((_id: string) => ({ repoPath: '/server/registered' }));
  const app = new Hono().route('/api/workspace', createWorkspaceRoutes({ requireRegisteredProject }, pick));
  return { app, pick, requireRegisteredProject };
}

function request(app: Hono, body: unknown = browse, changes: Record<string, string | undefined> = {}) {
  const outgoing = new Headers(headers);
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) outgoing.delete(key);
    else outgoing.set(key, value);
  }
  return app.request(endpoint, {
    method: 'POST', headers: outgoing,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

describe('workspace chooser protocol', () => {
  it('accepts the original same-origin Vite Host rather than the backend request URL port', async () => {
    const { app, pick, requireRegisteredProject } = fixture();
    const response = await request(app, browse);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(WorkspacePickerResponseSchema.parse(await response.json())).toEqual(listing);
    expect(pick).toHaveBeenCalledExactlyOnceWith(browse, undefined, expect.any(AbortSignal));
    expect(requireRegisteredProject).not.toHaveBeenCalled();
  });

  it('passes the authenticated request signal to the picker for prompt cancellation', async () => {
    const { app, pick } = fixture();
    const cancellation = new AbortController();
    const raw = new Request(endpoint, { method: 'POST', headers, body: JSON.stringify(browse), signal: cancellation.signal });
    pick.mockImplementationOnce(async (_request, _projectRoot, signal) => {
      expect(signal).toBe(raw.signal);
      cancellation.abort();
      expect(signal?.aborted).toBe(true);
      return { status: 'error', reason: 'unavailable' };
    });
    expect(await (await app.fetch(raw)).json()).toEqual({ status: 'error', reason: 'unavailable' });
    expect(pick).toHaveBeenCalledOnce();
  });

  it('accepts v4 localhost, explicit opt-in JSON UTF-8, and missing Fetch Metadata', async () => {
    const { app, pick } = fixture();
    const response = await request(app, browse, {
      host: 'localhost:5173', origin: 'http://localhost:5173',
      'sec-fetch-site': undefined, 'content-type': 'application/json; charset="utf-8"',
    });
    expect(response.status).toBe(200);
    expect(pick).toHaveBeenCalledOnce();
  });

  it.each<Record<string, string | undefined>>([
    { origin: undefined }, { host: undefined }, { origin: 'null' },
    { 'x-orkeva-workspace-picker': undefined }, { 'x-orkeva-workspace-picker': 'true' },
    { origin: 'http://127.0.0.1:3210' }, { origin: 'http://localhost:5173' },
    { origin: 'https://127.0.0.1:5173' }, { origin: origin + '/' },
    { 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'none' },
    { host: 'example.invalid:5173', origin: 'http://example.invalid:5173' },
    { host: 'localhost.example.invalid:5173', origin: 'http://localhost.example.invalid:5173' },
    { host: 'localhost:65536', origin: 'http://localhost:65536' },
    { host: undefined, 'x-forwarded-host': host, 'x-forwarded-proto': 'http' },
  ])('rejects invalid local origin/required headers before touching the project or filesystem: %j', async (changes) => {
    const { app, pick, requireRegisteredProject } = fixture();
    const response = await request(app, { ...browse, projectId: 'registered' }, changes);
    expect(response.status).toBe(403);
    expect(pick).not.toHaveBeenCalled();
    expect(requireRegisteredProject).not.toHaveBeenCalled();
  });

  it('returns before reading a denied request body', async () => {
    const { app, pick } = fixture();
    const raw = new Request(endpoint, {
      method: 'POST', headers: { ...headers, origin: 'https://example.invalid' }, body: 'malformed',
    });
    const response = await app.fetch(raw);
    expect(response.status).toBe(403);
    expect(raw.bodyUsed).toBe(false);
    expect(pick).not.toHaveBeenCalled();
  });

  it.each([undefined, 'text/plain', 'application/x-www-form-urlencoded', 'application/json, text/plain'])(
    'rejects missing/invalid JSON content type before the project lookup: %j',
    async (type) => {
      const { app, pick, requireRegisteredProject } = fixture();
      const response = await request(app, { ...browse, projectId: 'registered' }, { 'content-type': type });
      expect(response.status).toBe(415);
      expect(pick).not.toHaveBeenCalled();
      expect(requireRegisteredProject).not.toHaveBeenCalled();
    },
  );

  it('caps both announced and actual bytes, including when Content-Length is absent or inaccurate', async () => {
    const { app, pick, requireRegisteredProject } = fixture();
    expect((await request(app, browse, { 'content-length': '32769' })).status).toBe(413);
    const oversized = JSON.stringify({ ...browse, projectId: 'registered' }) + ' '.repeat(32768);
    expect((await request(app, oversized)).status).toBe(413);
    expect((await request(app, oversized, { 'content-length': '3' })).status).toBe(413);
    expect(pick).not.toHaveBeenCalled();
    expect(requireRegisteredProject).not.toHaveBeenCalled();
  });

  it.each([
    '{', '', { action: 'unknown', mode: 'file' }, { ...browse, mode: 'symlink' },
    { ...browse, rootPath: '/caller' }, { ...browse, projectId: 'x'.repeat(129) },
    { ...browse, path: 'a'.repeat(4097) }, { ...browse, path: 'dir\0file' },
    { ...browse, query: 'q'.repeat(257) }, { ...browse, sort: 'created' },
    { ...browse, offset: -1 }, { ...browse, offset: 100001 }, { ...browse, offset: 0.5 },
    { ...browse, extensions: ['a/b'] }, { ...browse, extensions: Array(33).fill('.md') },
    { ...browse, relativePath: 'caller-entry' },
  ])('rejects malformed or unbounded inputs: %j', async (input) => {
    const { app, pick, requireRegisteredProject } = fixture();
    expect((await request(app, input)).status).toBe(400);
    expect(pick).not.toHaveBeenCalled();
    expect(requireRegisteredProject).not.toHaveBeenCalled();
  });

  it('blocks file browse/selection without a registered project, and missing explicit selection paths', async () => {
    const { app, pick, requireRegisteredProject } = fixture();
    expect(await (await request(app, { action: 'browse', mode: 'file' })).json())
      .toEqual({ status: 'error', reason: 'not-selectable' });
    expect(await (await request(app, { action: 'select', mode: 'file', path: '/chosen/file' })).json())
      .toEqual({ status: 'error', reason: 'not-selectable' });
    expect(await (await request(app, { action: 'select', mode: 'directory' })).json())
      .toEqual({ status: 'error', reason: 'invalid-path' });
    expect(pick).not.toHaveBeenCalled();
    expect(requireRegisteredProject).not.toHaveBeenCalled();
  });

  it('injects only the server-registered root for either mode and passes file-relative paths from the server', async () => {
    const selected = { status: 'selected', kind: 'file', path: '/server/registered/docs/a.md', relativePath: 'docs/a.md' } as const;
    expect(WorkspacePickerResponseSchema.safeParse({ ...selected, relativePath: undefined }).success).toBe(false);
    const { app, pick, requireRegisteredProject } = fixture(selected);
    const select = { action: 'select', mode: 'file', projectId: 'registered', path: selected.path, extensions: ['.MD'] };
    const response = await request(app, select);
    expect(response.status).toBe(200);
    expect(WorkspacePickerResponseSchema.parse(await response.json())).toEqual(selected);
    expect(requireRegisteredProject).toHaveBeenCalledExactlyOnceWith('registered');
    expect(pick).toHaveBeenCalledExactlyOnceWith(select, '/server/registered', expect.any(AbortSignal));

    const scopedDirectory = { ...browse, projectId: 'registered', query: 'one', offset: 2, sort: 'name-desc', showHidden: true };
    pick.mockResolvedValueOnce(listing);
    expect(await (await request(app, scopedDirectory)).json()).toEqual(listing);
    expect(pick).toHaveBeenLastCalledWith(scopedDirectory, '/server/registered', expect.any(AbortSignal));
  });

  it('returns a typed not-found error without consulting the filesystem for an unknown project', async () => {
    const { app, pick, requireRegisteredProject } = fixture();
    requireRegisteredProject.mockImplementation(() => { throw new WorkspaceBindingError('project details', 404); });
    const response = await request(app, { action: 'browse', mode: 'file', projectId: 'missing' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'error', reason: 'not-found' });
    expect(pick).not.toHaveBeenCalled();
  });

  it('does not expose unexpected filesystem failures', async () => {
    const { app, pick } = fixture();
    pick.mockRejectedValueOnce(new Error('private filesystem detail'));
    expect(await (await request(app)).json()).toEqual({ status: 'error', reason: 'unavailable' });
  });

  it('removes GET and native alternatives and does not handle CORS preflight', async () => {
    const { app, pick } = fixture();
    expect((await app.request(endpoint)).status).toBe(404);
    expect((await app.request(endpoint.replace('/picker', '/folders'))).status).toBe(404);
    expect((await app.request(endpoint.replace('/picker', '/select-folder'), { method: 'POST', headers })).status).toBe(404);
    const preflight = await app.request(endpoint, { method: 'OPTIONS', headers });
    expect(preflight.status).toBe(404);
    expect(preflight.headers.has('access-control-allow-origin')).toBe(false);
    expect(pick).not.toHaveBeenCalled();
  });

  it.each(['../repo-extra/note.md', '/root/note.md', 'dir\\note.md', 'dir//note.md'])(
    'rejects a malformed project-relative selection %j before accessing the filesystem', async relativePath => {
      const { app, pick, requireRegisteredProject } = fixture();
      const result = await request(app, { action: 'select', mode: 'file', projectId: 'registered', relativePath });
      expect(result.status).toBe(400);
      expect(requireRegisteredProject).not.toHaveBeenCalled();
      expect(pick).not.toHaveBeenCalled();
    },
  );

  it('keeps real file selection inside the registered canonical root', async () => {
    const parent = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'orkeva-picker-route-'));
    try {
      const project = path.join(parent, 'repo');
      const sibling = path.join(parent, 'repo-extra');
      const inside = path.join(project, 'note.md');
      const outside = path.join(sibling, 'note.md');
      await fs.mkdir(project);
      await fs.mkdir(sibling);
      await fs.writeFile(inside, 'fixture');
      await fs.writeFile(outside, 'fixture');
      const app = new Hono().route('/api/workspace', createWorkspaceRoutes({
        requireRegisteredProject: () => ({ repoPath: project }),
      }));
      const pickFile = { action: 'select', mode: 'file', projectId: 'registered' };
      const started = performance.now();
      const selected = await (await request(app, { ...pickFile, relativePath: 'note.md' })).json();
      if (process.platform === 'win32' && process.env.CI) {
        console.info(`Windows picker first guarded file selection: ${Math.round(performance.now() - started)} ms`);
      }
      expect(WorkspacePickerResponseSchema.parse(selected)).toEqual({
        status: 'selected', kind: 'file', path: await fs.realpath(inside), relativePath: 'note.md',
      });
      const rejected = await (await request(app, { ...pickFile, path: outside })).json();
      expect(rejected).toMatchObject({ status: 'error' });
      expect(rejected).not.toHaveProperty('path');
    } finally {
      await fs.rm(parent, { recursive: true, force: true });
    }
    // This is the only route case that starts the real Windows metadata helper.
  }, process.platform === 'win32' ? 20_000 : undefined);
});


describe('native workspace picker route', () => {
  const selected = { status: 'selected', kind: 'file', relativePath: '子目录/文件.md' } as const;
  const requestFile = { action: 'pick', mode: 'file', projectId: 'registered', extensions: ['.md'] };
  const root = 'C:\\Registered';
  const nativeUrl = endpoint.replace(/picker$/, 'native-picker');

  function nativeFixture() {
    const native = vi.fn<NativeWorkspacePicker>().mockResolvedValue(selected);
    const requireRegisteredProject = vi.fn((_id: string) => ({ repoPath: root }));
    const app = new Hono().route('/api/workspace', createWorkspaceRoutes({ requireRegisteredProject }, undefined, native));
    return { native, requireRegisteredProject, app };
  }

  function nativeRequest(app: Hono, body: unknown, extra = {}) {
    return app.request(nativeUrl, {
      method: 'POST', headers: { ...headers, ...extra },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  }

  it('passes a guarded request and its abort signal with the registered file scope', async () => {
    const { app, native, requireRegisteredProject } = nativeFixture();
    const controller = new AbortController();
    const req = new Request(nativeUrl, { method: 'POST', headers, signal: controller.signal, body: JSON.stringify(requestFile) });
    native.mockImplementationOnce(async (_body, _scope, signal) => {
      expect(signal).toBe(req.signal);
      return selected;
    });
    const response = await app.fetch(req);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(WorkspaceNativePickerResponseSchema.parse(await response.json())).toEqual(selected);
    expect(native).toHaveBeenCalledExactlyOnceWith(requestFile, root, req.signal);
    expect(requireRegisteredProject.mock.calls).toEqual([['registered'], ['registered']]);
  });

  it('never exposes results for a project that was changed while the native dialog was open', async () => {
    const { app, native, requireRegisteredProject } = nativeFixture();
    requireRegisteredProject.mockReturnValueOnce({ repoPath: root }).mockReturnValueOnce({ repoPath: 'C:\\Reassigned' });
    const response = await nativeRequest(app, requestFile);
    expect(await response.json()).toEqual({ status: 'error', reason: 'not-selectable' });
    expect(native).toHaveBeenCalledOnce();
  });

  it('guards content and origin before reading any native request or opening the helper', async () => {
    const { app, native, requireRegisteredProject } = nativeFixture();
    const wrongOrigin = new Request(nativeUrl, { method: 'POST',
      headers: { ...headers, origin: 'https://not-the-workbench.invalid' }, body: 'invalid',
    });
    expect((await app.fetch(wrongOrigin)).status).toBe(403);
    expect(wrongOrigin.bodyUsed).toBe(false);
    expect((await nativeRequest(app, requestFile, { 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await nativeRequest(app, requestFile, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await nativeRequest(app, ' '.repeat(32_769))).status).toBe(413);
    expect((await nativeRequest(app, { action: 'pick', mode: 'file' })).status).toBe(400);
    expect((await nativeRequest(app, { ...requestFile, root })).status).toBe(400);
    expect((await nativeRequest(app, { action: 'pick', mode: 'directory', projectId: 'registered' })).status).toBe(400);
    expect((await nativeRequest(app, { ...requestFile, extensions: ['.md;*.exe'] })).status).toBe(400);
    expect((await nativeRequest(app, { action: 'capability', initialPath: root })).status).toBe(400);
    expect(native).not.toHaveBeenCalled();
    expect(requireRegisteredProject).not.toHaveBeenCalled();
  });

  it('never resolves a project or returns a path on a capability request', async () => {
    const { app, native, requireRegisteredProject } = nativeFixture();
    native.mockResolvedValueOnce({ status: 'capability', available: false, reason: 'non-interactive' });
    const response = await nativeRequest(app, { action: 'capability' });
    expect(await response.json()).toEqual({ status: 'capability', available: false, reason: 'non-interactive' });
    expect(requireRegisteredProject).not.toHaveBeenCalled();
    expect(native).toHaveBeenCalledExactlyOnceWith({ action: 'capability' }, undefined, expect.any(AbortSignal));
  });
});
