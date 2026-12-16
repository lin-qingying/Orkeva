import { Hono } from 'hono';
import { StorageCategoryIdSchema } from '@orkeva/shared';
import type { DiskStorageService } from '../infrastructure/storage/disk-scanner.js';

export function createStorageRoutes(storageService: DiskStorageService) {
  const router = new Hono();

  router.get('/overview', (c) => {
    return c.json({ storage: storageService.scan() });
  });

  router.post('/clean/:category', (c) => {
    const parsed = StorageCategoryIdSchema.safeParse(c.req.param('category'));
    if (!parsed.success) {
      return c.json({ error: 'Invalid storage category' }, 400);
    }
    const result = storageService.cleanCategory(parsed.data);
    if (!result) {
      return c.json({ error: 'This storage category is protected from bulk cleanup.' }, 403);
    }
    return c.json(result);
  });

  router.post('/open-folder', (c) => {
    const ok = storageService.openDataFolderInOs();
    return c.json({ ok });
  });

  return router;
}
