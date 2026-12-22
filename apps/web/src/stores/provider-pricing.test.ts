import { ModelPricingSchema, ProviderConfigSchema, type ModelPricing, type ModelPricingMutationResponse } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, ModelPricingMutationError } from '../services/api-client';
import { useProviderStore } from './providerStore';

const state = useProviderStore.getState;
const base = ModelPricingSchema.parse({ currency: 'CNY', source: 'manual', overridden: true, input: 2, output: 4, reasoning: 7 });
const fromCatalog = ModelPricingSchema.parse({ input: 11, output: 13 });
const provider = () => ProviderConfigSchema.parse({
  id: 'fixture', name: 'Fixture', models: ['A', 'B'].map(id => ({ id, displayName: id, pricing: base })),
});
const manual = (modelId: string, value: number) => ({
  modelId, operation: { kind: 'manual' as const, expectedCurrency: 'CNY' as const, changes: { input: { expected: 2, value } } },
});
const reset = (modelId: string) => ({ modelId, operation: { kind: 'reset' as const, expectedPricing: base } });
const price = (id: string) => state().providers[0]?.models.find(m => m.id === id)?.pricing;
function setPrice(id: string, pricing: ModelPricing) {
  useProviderStore.setState({ providers: state().providers.map(p => ({
    ...p, models: p.models.map(m => m.id === id ? { ...m, pricing } : m),
  })) });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => useProviderStore.setState({ providers: [provider()] }));
afterEach(() => vi.restoreAllMocks());

describe('single-target pricing result merge', () => {
  it('keeps the later B edit when A reset returns last, and rejects another request for the same row', async () => {
    const resetA = deferred<ModelPricingMutationResponse>();
    const patch = vi.spyOn(apiClient, 'patchModelPricing').mockReturnValueOnce(resetA.promise)
      .mockResolvedValueOnce({ modelId: 'B', pricing: { ...base, input: 77 } });
    const pending = state().patchModelPricing('fixture', reset('A'));
    await expect(state().patchModelPricing('fixture', manual('A', 80))).rejects.toMatchObject({ reason: 'pricing_in_progress' });
    await state().patchModelPricing('fixture', manual('B', 77));
    resetA.resolve({ modelId: 'A', pricing: fromCatalog });
    await pending;
    expect(patch).toHaveBeenCalledTimes(2);
    expect(price('A')).toEqual(fromCatalog);
    expect(price('B')).toEqual({ ...base, input: 77 });
  });

  it('merges only an edited leaf if another leaf changed while that successful manual request was pending', async () => {
    const result = deferred<ModelPricingMutationResponse>();
    vi.spyOn(apiClient, 'patchModelPricing').mockReturnValueOnce(result.promise);
    const pending = state().patchModelPricing('fixture', manual('A', 9));
    setPrice('A', { ...base, reasoning: 93 });
    result.resolve({ modelId: 'A', pricing: { ...base, input: 9 } });
    await pending;
    expect(price('A')).toEqual({ ...base, input: 9, reasoning: 93 });
  });

  it.each([
    { ...base, input: 456 }, { ...base, currency: 'USD' as const },
  ])('keeps a newer touched leaf or currency rather than applying an old manual response', async latest => {
    const result = deferred<ModelPricingMutationResponse>();
    vi.spyOn(apiClient, 'patchModelPricing').mockReturnValueOnce(result.promise);
    const pending = state().patchModelPricing('fixture', manual('A', 9));
    setPrice('A', latest);
    result.resolve({ modelId: 'A', pricing: { ...base, input: 9 } });
    await pending;
    expect(price('A')).toEqual(latest);
  });

  it('does not replace a locally refreshed same-model price with an older complete reset response', async () => {
    const result = deferred<ModelPricingMutationResponse>();
    vi.spyOn(apiClient, 'patchModelPricing').mockReturnValueOnce(result.promise);
    const pending = state().patchModelPricing('fixture', reset('A'));
    const latest = { ...base, cacheRead: 77 };
    setPrice('A', latest);
    result.resolve({ modelId: 'A', pricing: fromCatalog });
    await pending;
    expect(price('A')).toEqual(latest);
  });

  it('refreshes only the stale target price on a conflict while still rejecting the draft save', async () => {
    const current = { modelId: 'A', pricing: { ...base, input: 13 } };
    vi.spyOn(apiClient, 'patchModelPricing').mockRejectedValueOnce(new ModelPricingMutationError('pricing_conflict', 'Changed', current));
    await expect(state().patchModelPricing('fixture', manual('A', 39))).rejects.toMatchObject({ reason: 'pricing_conflict' });
    expect(price('A')).toEqual(current.pricing);
    expect(price('B')).toEqual(base);
  });

  it('keeps new prices if an older whole-provider multiplier response arrives later', async () => {
    const stale = deferred<{ provider: ReturnType<typeof provider> }>();
    vi.spyOn(apiClient, 'updateProvider').mockReturnValueOnce(stale.promise);
    vi.spyOn(apiClient, 'patchModelPricing').mockResolvedValueOnce({ modelId: 'B', pricing: { ...base, input: 77 } });
    const rate = state().updateProvider('fixture', { priceRate: 2 });
    await state().patchModelPricing('fixture', manual('B', 77));
    stale.resolve({ provider: { ...provider(), priceRate: 2 } });
    await rate;
    expect(state().providers[0]?.priceRate).toBe(2);
    expect(price('B')?.input).toBe(77);
  });
});
