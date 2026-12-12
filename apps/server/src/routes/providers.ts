import { Hono } from 'hono';
import { ProviderConfigSchema } from '@orkeva/shared';
import { PROVIDER_PRESETS } from '../infrastructure/providers/presets.js';
import type { LocalProviderStore } from '../infrastructure/providers/provider-store.js';

export function createProviderRoutes(providerStore: LocalProviderStore) {
  const router = new Hono();

  router.get('/presets', (c) => {
    return c.json({ presets: PROVIDER_PRESETS });
  });

  router.get('/', (c) => {
    return c.json({ providers: providerStore.listPublic() });
  });

  router.post('/', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = ProviderConfigSchema.safeParse({
      id: `prov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      ...body,
    });
    if (!parsed.success) {
      return c.json({ error: 'Invalid provider configuration', issues: parsed.error.issues }, 400);
    }
    const provider = providerStore.upsert(parsed.data);
    return c.json({ provider }, 201);
  });

  router.patch('/:id', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const provider = providerStore.patch(c.req.param('id'), body);
    if (!provider) return c.json({ error: 'Provider not found' }, 404);
    return c.json({ provider });
  });

  router.delete('/:id', (c) => {
    const deleted = providerStore.delete(c.req.param('id'));
    if (!deleted) return c.json({ error: 'Provider not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:id/fetch-models', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const res = await providerStore.fetchModels(c.req.param('id'), body);
    return c.json(res);
  });

  router.post('/:id/test-model', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      modelId?: string;
      override?: Record<string, unknown>;
    };
    if (!body.modelId) return c.json({ error: 'Missing modelId' }, 400);
    const result = await providerStore.testModel(
      c.req.param('id'),
      body.modelId,
      body.override,
    );
    return c.json({ result });
  });

  return router;
}
