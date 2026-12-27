import { CHAT_FILE_PREVIEW_CHARS } from '@orkeva/shared';
import { execFile } from 'node:child_process';
import { Hono } from 'hono';
import { CreateProjectRequestSchema, UpdateProjectRequestSchema } from '@orkeva/shared';
import type { ProjectService } from '../services/project-service.js';
import type { LocalWorkspaceFs } from '../infrastructure/fs/workspace-fs.js';
import type { LocalGitClient } from '../infrastructure/git/git-client.js';

export function createProjectRoutes(
  projectService: ProjectService,
  fsPort: LocalWorkspaceFs,
  gitClient: LocalGitClient,
) {
  const router = new Hono();

  router.get('/', async (c) => {
    const projects = await projectService.listProjects();
    return c.json({ projects });
  });

  router.get('/:id', async (c) => {
    const project = await projectService.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    return c.json({ project });
  });

  router.post('/', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CreateProjectRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid project payload', issues: parsed.error.issues }, 400);
    }
    try {
      const receipt = await projectService.registerProject(parsed.data);
      return c.json(receipt, receipt.disposition === 'created' ? 201 : 200);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to create project' }, 400);
    }
  });

  router.patch('/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = UpdateProjectRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid project update', issues: parsed.error.issues }, 400);
    }
    const project = await projectService.updateProject(c.req.param('id'), parsed.data);
    if (!project) return c.json({ error: 'Project not found' }, 404);
    return c.json({ project });
  });

  router.delete('/:id', (c) => {
    const deleted = projectService.deleteProject(c.req.param('id'));
    if (!deleted) return c.json({ error: 'Project not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:id/open-folder', async (c) => {
    const project = await projectService.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    try {
      if (process.platform === 'win32') execFile('explorer.exe', [project.repoPath]);
      else if (process.platform === 'darwin') execFile('open', [project.repoPath]);
      else execFile('xdg-open', [project.repoPath]);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to open folder' }, 500);
    }
  });

  // Search files inside a project for `@file` mentions in Rich Composer
  router.get('/:id/files', async (c) => {
    const project = await projectService.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const query = c.req.query('q') ?? '';
    const files = await fsPort.searchFiles(project.repoPath, query, 24);
    return c.json({ files });
  });

  // Read file content snippet for read-only workspace file preview
  router.get('/:id/file-content', async (c) => {
    const id = c.req.param('id');
    const expected = c.req.query('expectedProjectCreatedAt');
    const project = expected === undefined ? await projectService.getProject(id) : projectService.requireRegisteredProject(id);
    if (!project) return c.json({ error: 'Project not found' }, 404);
    if (expected !== undefined && String(project.createdAt) !== expected)
      return c.json({ error: 'The selected project is no longer available.' }, 409);
    const relPath = c.req.query('path') ?? '';
    if (!relPath) return c.json({ error: 'Missing path parameter' }, 400);
    const root = expected === undefined ? project.repoPath : await projectService.requireAttachmentRoot(id, project.createdAt);
    if (expected === undefined) {
      const content = await fsPort.readFileSnippet(root, relPath, 300);
      if (content === null) return c.json({ error: 'File not found' }, 404);
      return c.json({ path: relPath, content });
    }
    const preview = await fsPort.readFilePreview(root, relPath, 300, CHAT_FILE_PREVIEW_CHARS);
    if (await projectService.requireAttachmentRoot(id, project.createdAt) !== root)
      return c.json({ error: 'The selected project is no longer available.' }, 409);
    if (preview === null) return c.json({ error: 'File not found' }, 404);
    return c.json({ path: relPath, ...preview });
  });

  // Real Git changed files & unified diff for a project
  router.get('/:id/git-changes', async (c) => {
    const project = await projectService.getProject(c.req.param('id'));
    if (!project) return c.json({ error: 'Project not found' }, 404);
    const [changes, diff] = await Promise.all([
      gitClient.listChangedFiles(project.repoPath),
      gitClient.getUnifiedDiff(project.repoPath),
    ]);
    return c.json({ changes, diff });
  });

  return router;
}
