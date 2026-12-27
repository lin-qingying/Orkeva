import { ModelPricingSchema, ProviderConfigSchema, type ModelPricing, type ModelPricingMutationResponse } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, ModelPricingMutationError } from '../services/api-client';
import { modelPricingRowKey, useProviderStore } from './providerStore';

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
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
beforeEach(() => useProviderStore.setState({ providers: [provider()], modelPricingIssues: new Map() }));
afterEach(() => vi.restoreAllMocks());

describe('single-target pricing result merge', () => {
  it('scopes same model ID across providers and explicitly replaces membership on a new provider creation', async () => {
    const initial = provider();
    useProviderStore.setState({ providers: [initial, { ...initial, id: 'other' }] });
    const a = state().getModelPricingMembership('fixture', 'A');
    const other = state().getModelPricingMembership('other', 'A');
    expect(a).toBeDefined();
    expect(other).toBeDefined();
    expect(a).not.toBe(other);
    vi.spyOn(apiClient, 'createProvider').mockResolvedValueOnce({ provider: initial });
    await state().createProvider(initial);
    expect(state().getModelPricingMembership('fixture', 'A')).not.toBe(a);
    expect(state().getModelPricingMembership('other', 'A')).toBe(other);
  });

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

const issue = (modelId: string, providerId = 'fixture') => state().modelPricingIssues.get(modelPricingRowKey(providerId, modelId));

describe('retaining only the failed submitted Model Pricing intent', () => {
  it('records detached changed values only, including a clear; progress in B and another provider stays independent', async () => {
    useProviderStore.setState({ providers: [provider(), { ...provider(), id: 'second' }] });
    const waiting = deferred<ModelPricingMutationResponse>();
    const transport = vi.spyOn(apiClient, 'patchModelPricing').mockReturnValueOnce(waiting.promise)
      .mockResolvedValueOnce({ modelId: 'B', pricing: { ...base, input: 77 } })
      .mockResolvedValueOnce({ modelId: 'A', pricing: { ...base, input: 71 } });
    const input = {
      ...manual('A', 32.125), operation: {
        kind: 'manual' as const, expectedCurrency: 'CNY' as const, changes: {
          input: { expected: 2, value: 32.125 }, output: { expected: 4, value: null }, cacheWrite: { expected: null, value: null },
        },
      },
    };
    const slow = expect(state().patchModelPricing('fixture', input)).rejects.toThrow('offline');
    input.operation.changes.input.value = 999;
    expect(issue('A')).toBeUndefined();
    await state().patchModelPricing('fixture', manual('B', 77));
    await state().patchModelPricing('second', manual('A', 71));
    waiting.reject(new Error('offline'));
    await slow;
    expect(issue('A')).toEqual({ reason: 'failed', operation: {
      kind: 'manual', expectedCurrency: 'CNY', changes: { input: { expected: 2, value: 32.125 }, output: { expected: 4, value: null } },
    } });
    expect(issue('B')).toBeUndefined();
    expect(issue('A', 'second')).toBeUndefined();
    expect(price('A')).toEqual(base);
    expect(price('B')?.input).toBe(77);
    expect(transport).toHaveBeenCalledTimes(3); // no retry on failure/subscription/remount
  });

  it('keeps failed intent on a 409, refreshes exact current value, and clears only on later accepted retry', async () => {
    const newer = { ...base, input: 13 };
    const retry = deferred<ModelPricingMutationResponse>();
    const transport = vi.spyOn(apiClient, 'patchModelPricing').mockRejectedValueOnce(
      new ModelPricingMutationError('pricing_conflict', 'Changed', { modelId: 'A', pricing: newer }),
    ).mockReturnValueOnce(retry.promise);
    await expect(state().patchModelPricing('fixture', manual('A', 32))).rejects.toMatchObject({ reason: 'pricing_conflict' });
    expect(issue('A')?.reason).toBe('pricing_conflict');
    expect(issue('A')?.operation.changes.input).toEqual({ expected: 2, value: 32 });
    expect(price('A')).toEqual(newer);
    expect(price('B')).toEqual(base);
    expect(transport).toHaveBeenCalledTimes(1);
    const affirmed = {
      modelId: 'A', operation: {
        kind: 'manual' as const, expectedCurrency: 'CNY' as const, changes: { input: { expected: 13, value: 32 } },
      },
    };
    const pending = state().patchModelPricing('fixture', affirmed);
    expect(issue('A')).toBeUndefined();
    expect(transport).toHaveBeenNthCalledWith(2, 'fixture', affirmed);
    retry.resolve({ modelId: 'A', pricing: { ...newer, input: 32 } });
    await pending;
    expect(price('A')?.input).toBe(32);
    expect(issue('A')).toBeUndefined();
  });

  it.each([false, true])('explicit Cancel fences pending failure without dropping the in-flight owner (success=%s)', async success => {
    const waiting = deferred<ModelPricingMutationResponse>();
    const transport = vi.spyOn(apiClient, 'patchModelPricing').mockReturnValueOnce(waiting.promise);
    const pending = state().patchModelPricing('fixture', manual('A', 32));
    const outcome = success ? expect(pending).resolves.toMatchObject({ modelId: 'A' }) : expect(pending).rejects.toThrow('offline');
    state().discardModelPricingIssue('fixture', 'A');
    await expect(state().patchModelPricing('fixture', manual('A', 77))).rejects.toMatchObject({ reason: 'pricing_in_progress' });
    if (success) waiting.resolve({ modelId: 'A', pricing: { ...base, input: 32 } });
    else waiting.reject(new Error('offline'));
    await outcome;
    expect(issue('A')).toBeUndefined();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(price('A')?.input).toBe(success ? 32 : 2);
  });

  it('rejects malformed input without sending or replacing a prior issue; terminal not-found retires it', async () => {
    const transport = vi.spyOn(apiClient, 'patchModelPricing')
      .mockRejectedValueOnce(new ModelPricingMutationError('invalid_model_pricing', 'Invalid'))
      .mockRejectedValueOnce(new ModelPricingMutationError('model_pricing_not_found', 'Missing'));
    await expect(state().patchModelPricing('fixture', manual('A', 32))).rejects.toMatchObject({ reason: 'invalid_model_pricing' });
    expect(issue('A')?.reason).toBe('invalid_model_pricing');
    await expect(state().patchModelPricing('fixture', manual('A', Number.NaN))).rejects.toMatchObject({ reason: 'invalid_model_pricing' });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(issue('A')?.operation.changes.input?.value).toBe(32);
    await expect(state().patchModelPricing('fixture', manual('A', 33))).rejects.toMatchObject({ reason: 'model_pricing_not_found' });
    expect(issue('A')).toBeUndefined();
  });

  it('retains a manual issue across a failed reset but retires it on a successful reset or explicit discard', async () => {
    vi.spyOn(apiClient, 'patchModelPricing').mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new ModelPricingMutationError('catalog_pricing_unavailable', 'Missing catalog'))
      .mockResolvedValueOnce({ modelId: 'A', pricing: fromCatalog })
      .mockRejectedValueOnce(new Error('B offline'));
    await expect(state().patchModelPricing('fixture', manual('A', 32))).rejects.toThrow('offline');
    await expect(state().patchModelPricing('fixture', reset('A'))).rejects.toMatchObject({ reason: 'catalog_pricing_unavailable' });
    expect(issue('A')?.operation.changes.input?.value).toBe(32);
    await state().patchModelPricing('fixture', reset('A'));
    expect(issue('A')).toBeUndefined();
    await expect(state().patchModelPricing('fixture', manual('B', 34))).rejects.toThrow('B offline');
    state().discardModelPricingIssue('fixture', 'B');
    expect(issue('B')).toBeUndefined();
  });

  it.each(['model', 'provider'])('removing the %s retires an issue and a stale owner even if IDs are later reused', async kind => {
    const initial = provider();
    const initialMembership = state().getModelPricingMembership('fixture', 'B');
    expect(initialMembership).toBeDefined();
    expect(state().getModelPricingMembership('fixture', 'B')).toBe(initialMembership);
    const stalled = deferred<ModelPricingMutationResponse>();
    vi.spyOn(apiClient, 'patchModelPricing').mockRejectedValueOnce(new Error('A offline')).mockReturnValueOnce(stalled.promise)
      .mockResolvedValueOnce({ modelId: 'B', pricing: { ...base, input: 90 } });
    await expect(state().patchModelPricing('fixture', manual('A', 32))).rejects.toThrow('A offline');
    const oldB = expect(state().patchModelPricing('fixture', manual('B', 33))).rejects.toThrow('B offline');
    if (kind === 'provider') {
      vi.spyOn(apiClient, 'deleteProvider').mockResolvedValueOnce({ ok: true });
      await state().deleteProvider('fixture');
      vi.spyOn(apiClient, 'createProvider').mockResolvedValueOnce({ provider: initial });
      await state().createProvider(initial);
    } else {
      const update = vi.spyOn(apiClient, 'updateProvider')
        .mockResolvedValueOnce({ provider: { ...initial, models: [] } }).mockResolvedValueOnce({ provider: initial });
      await state().updateProvider('fixture', { models: [] }, true);
      await state().updateProvider('fixture', { models: initial.models }, true);
      expect(update).toHaveBeenCalledTimes(2);
    }
    expect(issue('A')).toBeUndefined();
    const replacementMembership = state().getModelPricingMembership('fixture', 'B');
    expect(replacementMembership).toBeDefined();
    expect(replacementMembership).not.toBe(initialMembership);
    await state().patchModelPricing('fixture', manual('B', 90));
    stalled.reject(new Error('B offline'));
    await oldB;
    expect(issue('B')).toBeUndefined();
    expect(price('B')?.input).toBe(90);
  });
});
