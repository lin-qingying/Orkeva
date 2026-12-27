import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalWorkspaceFs } from '../infrastructure/fs/workspace-fs.js';
import type { LocalGitClient } from '../infrastructure/git/git-client.js';
import type { ProjectService } from '../services/project-service.js';
import { createProjectRoutes } from './projects.js';

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-project-file-preview-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

it('returns actual attachment truncation while leaving ordinary project preview full and shape-compatible', async () => {
  const project = { id: 'example', repoPath: root, createdAt: 42 };
  const requireAttachmentRoot = vi.fn(async () => root);
  const route = createProjectRoutes({
    getProject: async () => project,
    requireRegisteredProject: () => project,
    requireAttachmentRoot,
  } as unknown as ProjectService, new LocalWorkspaceFs(), {} as LocalGitClient);

  const file = 'report.md';
  const full = ('a'.repeat(313) + '\n').repeat(68) + 'b'.repeat(243);
  await fs.writeFile(path.join(root, file), full);

  const attachment = await route.request('/example/file-content?path=report.md&expectedProjectCreatedAt=42');
  expect(attachment.status).toBe(200);
  expect(await attachment.json()).toEqual({ path: file, content: full.slice(0, 16_000), truncated: true });
  expect(requireAttachmentRoot).toHaveBeenCalledTimes(2);

  const ordinary = await route.request('/example/file-content?path=report.md');
  expect(ordinary.status).toBe(200);
  expect(await ordinary.json()).toEqual({ path: file, content: full });
  expect(requireAttachmentRoot).toHaveBeenCalledTimes(2);

  await fs.writeFile(path.join(root, file), full.slice(0, 16_000));
  const exact = await route.request('/example/file-content?path=report.md&expectedProjectCreatedAt=42');
  expect(await exact.json()).toEqual({ path: file, content: full.slice(0, 16_000), truncated: false });

  const wrong = await route.request('/example/file-content?path=report.md&expectedProjectCreatedAt=41');
  expect(wrong.status).toBe(409);
  expect(requireAttachmentRoot).toHaveBeenCalledTimes(4);
});
