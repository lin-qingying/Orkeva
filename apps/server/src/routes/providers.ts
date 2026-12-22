import { Hono } from 'hono';
import { z } from 'zod';
import {
  ModelPricingMutationRequestSchema,
  ProviderConfigSchema,
  ProviderEndpointsSchema,
  ProviderKeyAccountSchema,
  ProviderRateMutationRequestSchema,
} from '@orkeva/shared';
import { PROVIDER_PRESETS } from '../infrastructure/providers/presets.js';
import {
  ProviderCredentialSourceError,
  ProviderCustomHeaderSourceError,
  ProviderModelIdentityConflict,
  type LocalProviderStore,
  type ProviderUpdate,
} from '../infrastructure/providers/provider-store.js';

const keyDraft = ProviderKeyAccountSchema.extend({ apiKey: z.string().optional() });
const providerCreate = ProviderConfigSchema.extend({
  keys: z.array(keyDraft).optional(),
  customHeaders: ProviderConfigSchema.shape.customHeaders.removeDefault().optional(),
});
const providerUpdate = ProviderConfigSchema.partial().extend({
  endpoints: ProviderEndpointsSchema.partial().optional(),
  keys: z.array(keyDraft).optional(),
});

// Existing clients can still replace models as before. The General editor
// explicitly gives current per-model prices their own durable owner.
const providerConfigurationUpdate = providerUpdate.extend({ preserveModelPricing: z.literal(true).optional() });

export function createProviderRoutes(providerStore: LocalProviderStore) {
  const router = new Hono();

  router.onError((err, c) => {
    if (err instanceof ProviderCredentialSourceError) {
      return c.json({ error: err.message, code: 'PROVIDER_CREDENTIAL_SOURCE_REQUIRED' }, 409);
    }
    if (err instanceof ProviderCustomHeaderSourceError) {
      return c.json({ error: err.message, code: 'PROVIDER_CUSTOM_HEADER_SOURCE_REQUIRED' }, 409);
    }
    if (err instanceof ProviderModelIdentityConflict) {
      return c.json({ error: err.message, code: 'provider_model_identity_conflict' }, 409);
    }
    throw err;
  });

  router.get('/presets', (c) => {
    return c.json({ presets: PROVIDER_PRESETS });
  });

  router.get('/', (c) => {
    return c.json({ providers: providerStore.listPublic() });
  });

  router.post('/', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = providerCreate.safeParse({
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
    const parsed = providerConfigurationUpdate.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid provider update', issues: parsed.error.issues }, 400);
    }
    const { preserveModelPricing, ...patch } = parsed.data;
    const provider = providerStore.patch(c.req.param('id'), patch, preserveModelPricing);
    if (!provider) return c.json({ error: 'Provider not found' }, 404);
    return c.json({ provider });
  });

  router.patch('/:id/price-rate', async (c) => {
    const parsed = ProviderRateMutationRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ code: 'invalid_provider_rate', error: 'Invalid provider rate request.' }, 400);
    const result = providerStore.patchProviderRate(c.req.param('id'), parsed.data);
    switch (result.kind) {
      case 'updated': return c.json({ priceRate: result.priceRate });
      case 'not_found': return c.json({ code: 'provider_not_found', error: 'Provider not found.' }, 404);
      case 'conflict': return c.json({
        code: 'provider_rate_conflict',
        error: 'The saved provider rate changed. Review the latest rate before retrying.',
        current: { priceRate: result.priceRate },
      }, 409);
    }
  });

  router.patch('/:id/model-pricing', async (c) => {
    const parsed = ModelPricingMutationRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ code: 'invalid_model_pricing', error: 'Invalid model pricing request.' }, 400);
    const updated = providerStore.patchModelPricing(c.req.param('id'), parsed.data);
    switch (updated.kind) {
      case 'updated': return c.json(updated.result);
      case 'not_found': return c.json({ code: 'model_pricing_not_found', error: 'Provider or model not found.' }, 404);
      case 'pricing_conflict': return c.json({
        code: 'pricing_conflict', error: 'The saved model pricing changed. Reopen the editor to review the latest rates.',
        current: updated.current,
      }, 409);
      case 'catalog_pricing_unavailable': return c.json({
        code: 'catalog_pricing_unavailable', error: 'No synced catalog pricing is available for this model.',
      }, 422);
    }
  });

  router.delete('/:id', (c) => {
    const deleted = providerStore.delete(c.req.param('id'));
    if (!deleted) return c.json({ error: 'Provider not found' }, 404);
    return c.json({ ok: true });
  });

  router.post('/:id/fetch-models', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = providerUpdate.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid provider override', issues: parsed.error.issues }, 400);
    }
    const res = await providerStore.fetchModels(c.req.param('id'), parsed.data);
    return c.json(res);
  });

  router.post('/:id/test-model', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      modelId?: string;
      override?: Record<string, unknown>;
    };
    if (!body.modelId) return c.json({ error: 'Missing modelId' }, 400);
    let overrideParsed: ProviderUpdate | undefined;
    if (body.override) {
      const parsed = providerUpdate.safeParse(body.override);
      if (!parsed.success) {
        return c.json({ error: 'Invalid provider override', issues: parsed.error.issues }, 400);
      }
      overrideParsed = parsed.data;
    }
    const result = await providerStore.testModel(
      c.req.param('id'),
      body.modelId,
      overrideParsed,
    );
    return c.json({ result });
  });

  return router;
}
