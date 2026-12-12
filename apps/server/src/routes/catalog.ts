import { Hono } from 'hono';
import type { ModelsCatalogService } from '../infrastructure/catalog/models-dev.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';

export function createCatalogRoutes(
  catalog: ModelsCatalogService,
  providerStore: LocalProviderStore,
) {
  const router = new Hono();

  router.get('/status', (c) => {
    return c.json({ status: catalog.getStatus() });
  });

  router.post('/sync', async (c) => {
    try {
      const status = await catalog.syncNow();
      const providers = providerStore.reEnrichAllFromCatalog();
      return c.json({ status, providers });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Catalog sync failed' },
        502,
      );
    }
  });

  router.get('/lookup', (c) => {
    const modelId = c.req.query('modelId') ?? '';
    const presetId = c.req.query('presetId');
    const fact = catalog.lookup(modelId, presetId);
    return c.json({ fact });
  });

  return router;
}
