import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from './api-client';

const sessionFetch = vi.hoisted(() => vi.fn());
vi.mock('./local-session', () => ({ sessionFetch }));

describe('native folder selector transport', () => {
  beforeEach(() => sessionFetch.mockReset());

  it('requests the guarded native selector explicitly and leaves the returned path intact', async () => {
    const path = 'D:\\代码\\项目 e\u0301';
    sessionFetch.mockResolvedValueOnce(Response.json({ status: 'selected', path }));
    await expect(apiClient.selectWorkspaceFolder()).resolves.toEqual({ status: 'selected', path });
    expect(sessionFetch).toHaveBeenCalledExactlyOnceWith('/api/workspace/select-folder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Orkeva-Folder-Picker': '1' },
      body: '{}',
    });
  });

  it('retains the existing read-only browsing endpoint for other callers', async () => {
    sessionFetch.mockResolvedValueOnce(Response.json({ currentPath: '/项目', parentPath: '/', folders: [] }));
    await expect(apiClient.browseFolders('/项目')).resolves.toHaveProperty('currentPath', '/项目');
    expect(sessionFetch).toHaveBeenCalledExactlyOnceWith('/api/workspace/folders?path=%2F%E9%A1%B9%E7%9B%AE', {
      headers: { 'Content-Type': 'application/json' },
    });
  });
});
