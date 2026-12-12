import { Hono } from 'hono';
import type { LocalWorkspaceFs } from '../infrastructure/fs/workspace-fs.js';

export function createWorkspaceRoutes(fsPort: LocalWorkspaceFs) {
  const router = new Hono();

  // Built-in local folder browser for attaching real repositories
  router.get('/folders', async (c) => {
    const targetPath = c.req.query('path');
    const listing = await fsPort.browseLocalFolders(targetPath);
    return c.json(listing);
  });

  return router;
}
