import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './api-client';

const sessionFetch = vi.hoisted(() => vi.fn());
vi.mock('./local-session', () => ({ sessionFetch }));

describe('scoped workspace picker transport', () => {
  beforeEach(() => sessionFetch.mockReset());

  it('sends the explicit picker marker and retains exact validated paths', async () => {
    const path = '/tmp/项目 e\u0301 ';
    const input = { action: 'select', mode: 'directory', path } as const;
    const result = { status: 'selected', kind: 'directory', path };
    const signal = new AbortController().signal;
    sessionFetch.mockResolvedValueOnce(Response.json(result));
    await expect(apiClient.workspacePicker(input, signal)).resolves.toEqual(result);
    expect(sessionFetch).toHaveBeenCalledExactlyOnceWith('/api/workspace/picker', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Orkeva-Workspace-Picker': '1' },
      body: JSON.stringify(input),
      signal,
    });
  });

  it('retains the server-derived relative path for project file selection', async () => {
    const result = { status: 'selected', kind: 'file', path: 'C:\\work\\src\\项目.ts', relativePath: 'src/项目.ts' };
    sessionFetch.mockResolvedValueOnce(Response.json(result));
    await expect(apiClient.workspacePicker({ action: 'select', mode: 'file', projectId: 'project', path: result.path })).resolves.toEqual(result);
  });

  it('posts a marked native request with cancellation and exact Windows folder path', async () => {
    const path = 'C:\\Orkeva\\项目 e\u0301';
    const input = { action: 'pick', mode: 'directory', initialPath: path } as const;
    const result = { status: 'selected', kind: 'directory', path } as const;
    const signal = new AbortController().signal;
    sessionFetch.mockResolvedValueOnce(Response.json(result));
    await expect(apiClient.workspaceNativePicker(input, signal)).resolves.toEqual(result);
    expect(sessionFetch).toHaveBeenCalledExactlyOnceWith('/api/workspace/native-picker', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Orkeva-Workspace-Picker': '1' },
      body: JSON.stringify(input),
      signal,
    });
  });

  it('does not accept an unscoped or absolute project file response as a selection', async () => {
    sessionFetch.mockResolvedValueOnce(Response.json({ status: 'selected', kind: 'file', relativePath: 'C:\\secret.txt' }));
    await expect(apiClient.workspaceNativePicker({ action: 'pick', mode: 'file', projectId: 'project' })).rejects.toThrow();
  });
});
