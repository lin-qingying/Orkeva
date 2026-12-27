import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppSettingsSchema, ModelPricingSchema, ProviderConfigSchema } from '@orkeva/shared';
import { ModelsCatalogService } from '../infrastructure/catalog/models-dev.js';
import { outboundFetch } from '../infrastructure/net/outbound-fetch.js';
import { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { createProviderRoutes } from '../routes/providers.js';

vi.mock('../infrastructure/net/outbound-fetch.js', () => ({ outboundFetch: vi.fn() }));

const a = 'vendor-and-group/model/a';
const b = 'model-b';
const missing = 'missing/no-catalog';
const empty = 'empty/pricing';
const corrupt = 'corrupt/pricing';
const here = 'first';
const elsewhere = 'second';
const apiBase = '/api/providers';
const settings = AppSettingsSchema.parse({});
const manualPrice = ModelPricingSchema.parse({ input: 2, output: 4, cacheRead: 5, reasoning: 7, currency: 'CNY', source: 'manual', overridden: true });
const catalogPrice = ModelPricingSchema.parse({ input: 0, output: 19, reasoning: 11 });
const otherCatalogPrice = ModelPricingSchema.parse({ input: 501, output: 502 });
const secretFixture = 'pricing-only-fake-unchanged-token';

let dir: string;
let store: LocalProviderStore;
let catalog: ModelsCatalogService;
let app: Hono;
const catalogFact = (id: string, providerKey: string, pricing: unknown) => ({
  id, providerKey, modalities: { input: ['text'], output: ['text'] }, capabilities: {},
  reasoningConfig: { supportedEfforts: [] }, limit: {}, pricing,
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-price-fixture-'));
  fs.mkdirSync(path.join(dir, 'cache'));
  fs.writeFileSync(path.join(dir, 'cache', 'models-catalog.json'), JSON.stringify({
    syncedAt: Date.now(), providerCount: 2,
    models: [
      catalogFact(a, 'preset-first', catalogPrice),
      catalogFact(a, 'preset-second', otherCatalogPrice),
      catalogFact(empty, 'preset-first', { currency: 'USD', source: 'catalog', overridden: false }),
      catalogFact(corrupt, 'preset-first', { ...catalogPrice, output: 'untrusted cached value' }),
    ],
  }));
  catalog = new ModelsCatalogService(dir, () => settings.network);
  store = new LocalProviderStore(dir, () => settings.network, catalog);
  for (const id of [here, elsewhere]) {
    store.upsert(ProviderConfigSchema.parse({
      id, name: 'Saved local fixture ' + id, presetId: 'preset-' + id,
      keys: [{ id: 'key', apiKey: secretFixture }], customHeaders: { 'x-local-fixture': 'not-disclosed' },
      models: [a, b, missing, empty, corrupt].map(modelId => ({
        id: modelId, pricing: manualPrice, displayName: 'Retained ' + modelId,
        userEdited: true, limit: { context: 65000 }, temperatureOverride: 0.2,
      })),
    }));
  }
  app = new Hono().route(apiBase, createProviderRoutes(store));
});
afterEach(() => {
  expect(outboundFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});
const file = () => fs.readFileSync(path.join(dir, 'providers.json'), 'utf8');
const patch = (body: unknown, providerId = here) => app.request(apiBase + '/' + providerId + '/model-pricing', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});
const change = (modelId: string, expected: number | null, value: number | null) => ({
  modelId, operation: { kind: 'manual', expectedCurrency: 'CNY', changes: { input: { expected, value } } },
});
const reset = (modelId: string, expectedPricing = manualPrice) => ({ modelId, operation: { kind: 'reset', expectedPricing } });

describe('durable per-model pricing without a browser-provided model array', () => {
  it('keeps model B saved when A later resets, without bypassing the stored preset or returning settings/secrets', async () => {
    const formerA = store.getRaw(here)!.models[0]!;
    const formerB = store.getRaw(here)!.models[1]!;
    const unaffected = store.getRaw(elsewhere);
    const capturedA = reset(a);
    const updatedB = await patch(change(b, 2, 77));
    expect(updatedB.status).toBe(200);
    expect(await updatedB.json()).toEqual({ modelId: b, pricing: { ...manualPrice, input: 77 } });
    const updatedA = await patch(capturedA);
    expect(updatedA.status).toBe(200);
    const body = await updatedA.text();
    expect(JSON.parse(body)).toEqual({ modelId: a, pricing: catalogPrice });
    expect(body).not.toContain(secretFixture);
    expect(body).not.toContain('x-local-fixture');
    expect(store.getRaw(here)!.models[0]).toEqual({ ...formerA, pricing: catalogPrice });
    expect(store.getRaw(here)!.models[1]).toEqual({ ...formerB, pricing: { ...manualPrice, input: 77 } });
    expect(store.getRaw(elsewhere)).toEqual(unaffected);
    expect(new LocalProviderStore(dir, () => settings.network, catalog).getRaw(here)).toEqual(store.getRaw(here));
    expect(fs.readdirSync(dir).sort()).toEqual(['cache', 'providers.json']);
  });

  it('merges only changed manual fields and explicitly clears one without dropping unrepresented reasoning', async () => {
    expect((await patch(change(a, 2, 9))).status).toBe(200);
    const next = await patch({ modelId: a, operation: { kind: 'manual', expectedCurrency: 'CNY', changes: {
      cacheRead: { expected: 5, value: null }, output: { expected: 4, value: 3 },
    } } });
    expect(next.status).toBe(200);
    expect(await next.json()).toEqual({ modelId: a, pricing: {
      input: 9, output: 3, reasoning: 7, currency: 'CNY', source: 'manual', overridden: true,
    } });
  });

  it('rejects same leaves, currency mismatches and stale reset snapshots without writing; exposes only the exact current row', async () => {
    expect((await patch(change(a, 2, 9))).status).toBe(200);
    const original = file();
    const wrongCurrency = change(a, 9, 17);
    wrongCurrency.operation.expectedCurrency = 'USD';
    for (const attempt of [change(a, 2, 11), wrongCurrency, reset(a)]) {
      const result = await patch(attempt);
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ code: 'pricing_conflict', current: { modelId: a, pricing: { ...manualPrice, input: 9 } } });
      expect(file()).toBe(original);
    }
  });

  it('fails closed for absent, empty and invalid cached catalog pricing without resetting the existing row', async () => {
    const original = file();
    for (const modelId of [missing, empty, corrupt]) {
      const attempt = await patch(reset(modelId));
      expect(attempt.status).toBe(422);
      expect(await attempt.json()).toMatchObject({ code: 'catalog_pricing_unavailable' });
      expect(file()).toBe(original);
    }
  });

  it('does not accept injected model arrays or immutable fields; exact unknown provider/model names cannot write', async () => {
    const original = file();
    const bad = change(a, 2, 5);
    for (const injection of [
      { ...bad, models: [] },
      { ...bad, operation: { ...bad.operation, changes: { reasoning: { expected: 7, value: 0 } } } },
      { ...bad, operation: { ...bad.operation, changes: { input: { expected: -2, value: 5 } } } },
      { ...bad, operation: { ...bad.operation, changes: {} } },
    ]) expect((await patch(injection)).status).toBe(400);
    expect((await patch(change('unknown', 2, 5))).status).toBe(404);
    expect((await patch(bad, 'unregistered')).status).toBe(404);
    expect(file()).toBe(original);
  });

  it('does not expose an uncommitted price if replacing the saved file fails', () => {
    const original = file();
    const previous = store.getRaw(here);
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Fixture refuses replacement'); });
    expect(() => store.patchModelPricing(here, {
      modelId: a, operation: { kind: 'manual', expectedCurrency: 'CNY', changes: { input: { expected: 2, value: 12 } } },
    })).toThrow('Fixture refuses replacement');
    expect(store.getRaw(here)).toEqual(previous);
    expect(file()).toBe(original);
    expect(fs.readdirSync(dir).sort()).toEqual(['cache', 'providers.json']);
  });
});

const patchRate = (body: unknown, providerId = here) => app.request(apiBase + '/' + providerId + '/price-rate', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('provider rate compare-and-set with persisted independent model pricing', () => {
  it('commits and reverts only the owning rate without changing newer model prices or any credentials', async () => {
    const rate = await patchRate({ expected: 1, value: 2 });
    expect(rate.status).toBe(200);
    expect(await rate.json()).toEqual({ priceRate: 2 });
    expect((await patch(change(b, 2, 77))).status).toBe(200);
    const current = store.getRaw(here)!;
    const otherProvider = store.getRaw(elsewhere);
    const revert = await patchRate({ expected: 2, value: 1 });
    expect(revert.status).toBe(200);
    expect(await revert.json()).toEqual({ priceRate: 1 });
    const disk = new LocalProviderStore(dir, () => settings.network, catalog);
    expect(disk.getRaw(here)).toEqual({ ...current, priceRate: 1 });
    expect(disk.getRaw(here)?.keys[0]?.apiKey).toBe(secretFixture);
    expect(disk.getRaw(here)?.models.find(model => model.id === b)?.pricing?.input).toBe(77);
    expect(disk.getRaw(elsewhere)).toEqual(otherProvider);
  });

  it('rejects a second writer on the same starting rate without altering persisted data; returns only that rate', async () => {
    expect((await patchRate({ expected: 1, value: 53 })).status).toBe(200);
    const before = file();
    const conflict = await patchRate({ expected: 1, value: 67 });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({
      code: 'provider_rate_conflict',
      error: 'The saved provider rate changed. Review the latest rate before retrying.',
      current: { priceRate: 53 },
    });
    expect(file()).toBe(before);
    expect(store.getRaw(here)?.priceRate).toBe(53);
    expect((await patchRate({ expected: 1, value: 67 }, elsewhere)).status).toBe(200);
    expect(store.getRaw(elsewhere)?.priceRate).toBe(67);
    expect((await patchRate({ expected: 53, value: 67 })).status).toBe(200);
  });

  it('skips durable writes for a matching no-op, and rejects invalid and unknown targets without changing bytes', async () => {
    const rename = vi.spyOn(fs, 'renameSync');
    const before = file();
    const unchanged = await patchRate({ expected: 1, value: 1 });
    expect(unchanged.status).toBe(200);
    expect(await unchanged.json()).toEqual({ priceRate: 1 });
    for (const bad of [
      { value: 3 }, { expected: 1, value: 0 }, { expected: -1, value: 2 }, { expected: 1, value: Infinity },
      { expected: 1, value: 1000.01 }, { expected: '1', value: 2 }, { expected: 1, value: 2, models: [] },
    ]) {
      const result = await patchRate(bad);
      expect(result.status).toBe(400);
      expect(await result.json()).toMatchObject({ code: 'invalid_provider_rate' });
    }
    const missingProvider = await patchRate({ expected: 1, value: 2 }, 'missing-provider');
    expect(missingProvider.status).toBe(404);
    expect(await missingProvider.json()).toMatchObject({ code: 'provider_not_found' });
    expect(rename).not.toHaveBeenCalled();
    expect(file()).toBe(before);
  });

  it('reuses durable rollback when the atomic write fails', () => {
    const before = file();
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('Fixture rejects file replacement'); });
    expect(() => store.patchProviderRate(here, { expected: 1, value: 2 })).toThrow('Fixture rejects file replacement');
    expect(file()).toBe(before);
    expect(store.getRaw(here)?.priceRate).toBe(1);
    expect(fs.readdirSync(dir).sort()).toEqual(['cache', 'providers.json']);
  });
});

const patchConfiguration = (body: unknown, providerId = here) => app.request(apiBase + '/' + providerId, {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('General provider metadata edits retain independent model prices', () => {
  it('preserves the latest identity-owned price (including absent) while applying picked, alias, add and remove', async () => {
    const old = store.getRaw(here)!;
    expect((await patchRate({ expected: 1, value: 6 })).status).toBe(200);
    expect((await patch(change(a, 2, 13))).status).toBe(200);
    // This existing price was deliberately cleared elsewhere after General opened.
    const stillSaved = store.getRaw(here)!;
    store.patch(here, { models: stillSaved.models.map(model => model.id === b ? { ...model, pricing: undefined } : model) });
    const updated = await patchConfiguration({
      name: 'A genuine General edit', preserveModelPricing: true,
      models: [
        { ...old.models[0], picked: false, displayName: 'Only name and picked change' },
        { ...old.models[1], picked: true },
        { id: 'fresh/model', displayName: 'A new model', pricing: catalogPrice },
      ],
    });
    expect(updated.status).toBe(200);
    const disk = new LocalProviderStore(dir, () => settings.network, catalog).getRaw(here)!;
    expect(disk.priceRate).toBe(6);
    expect(disk.name).toBe('A genuine General edit');
    expect(disk.models.map(model => model.id)).toEqual([a, b, 'fresh/model']);
    expect(disk.models[0]).toMatchObject({ picked: false, displayName: 'Only name and picked change', pricing: { ...manualPrice, input: 13 } });
    expect(disk.models[1]?.pricing).toBeUndefined();
    expect(disk.models[2]?.pricing).toEqual(catalogPrice);
    expect(disk.keys[0]?.apiKey).toBe(secretFixture);
    expect(file()).not.toContain('preserveModelPricing');
  });

  it('leaves default legacy whole-array price updates compatible while rejecting opted-in duplicate IDs', async () => {
    const before = file();
    const duplicate = await patchConfiguration({
      preserveModelPricing: true,
      models: [{ id: a, pricing: catalogPrice }, { id: a, pricing: manualPrice }],
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: 'provider_model_identity_conflict' });
    expect(file()).toBe(before);
    const legacy = await patchConfiguration({ models: [{ id: a, pricing: catalogPrice }] });
    expect(legacy.status).toBe(200);
    expect(store.getRaw(here)?.models[0]?.pricing).toEqual(catalogPrice);
    // If a legacy import saved duplicate identities, this opt-in cannot choose
    // an arbitrary old price. Explicitly removing those models remains possible.
    expect((await patchConfiguration({ models: [{ id: a, pricing: catalogPrice }, { id: a, pricing: manualPrice }] })).status).toBe(200);
    expect((await patchConfiguration({ preserveModelPricing: true, models: [{ id: a }] })).status).toBe(409);
    expect((await patchConfiguration({ preserveModelPricing: true, models: [] })).status).toBe(200);
    expect(store.getRaw(here)?.models).toEqual([]);
  });
});
