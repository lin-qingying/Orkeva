import { ProviderConfigSchema, type ProviderRateMutationResponse } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, ProviderRateConflict } from '../services/api-client';
import { useProviderStore } from './providerStore';

const state = useProviderStore.getState;
const a = 'provider-a';
const b = 'provider-b';
const provider = (id: string, priceRate = 1) => ProviderConfigSchema.parse({
  id, name: id, priceRate, customHeaders: { 'x-fixture': 'local' }, models: [{ id: 'model', pricing: { input: 2 } }],
});
const read = (id: string) => state().providers.find(entry => entry.id === id);
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}
beforeEach(() => useProviderStore.setState({ providers: [provider(a), provider(b)], providerRateIssues: new Map() }));
afterEach(() => vi.restoreAllMocks());

describe('explicit rate changes serialized per provider', () => {
  it('keeps 1 → 2 → 1 even when the second entered value equals the unupdated visible rate', async () => {
    const first = deferred<ProviderRateMutationResponse>();
    const patch = vi.spyOn(apiClient, 'patchProviderRate').mockReturnValueOnce(first.promise).mockResolvedValueOnce({ priceRate: 1 });
    const saved = state().commitProviderRate(a, 2);
    const revert = state().commitProviderRate(a, 1);
    expect(patch.mock.calls).toEqual([[a, { expected: 1, value: 2 }]]);
    expect(read(a)?.priceRate).toBe(1);
    first.resolve({ priceRate: 2 });
    expect(await saved).toEqual({ status: 'saved' });
    expect(await revert).toEqual({ status: 'saved' });
    expect(patch.mock.calls).toEqual([[a, { expected: 1, value: 2 }], [a, { expected: 2, value: 1 }]]);
    expect(read(a)?.priceRate).toBe(1);
  });

  it('deduplicates identical active or queued values, supersedes only unsent intent, and dispatches a different provider independently', async () => {
    const first = deferred<ProviderRateMutationResponse>();
    const patch = vi.spyOn(apiClient, 'patchProviderRate').mockReturnValueOnce(first.promise)
      .mockImplementation(async (_provider, { value }) => ({ priceRate: value }));
    const active = state().commitProviderRate(a, 2);
    expect(state().commitProviderRate(a, 2)).toBe(active);
    const discarded = state().commitProviderRate(a, 3);
    const next = state().commitProviderRate(a, 4);
    expect(state().commitProviderRate(a, 4)).toBe(next);
    expect(await discarded).toEqual({ status: 'superseded' });
    expect(await state().commitProviderRate(b, 20)).toEqual({ status: 'saved' });
    expect(patch.mock.calls).toEqual([[a, { expected: 1, value: 2 }], [b, { expected: 1, value: 20 }]]);
    first.resolve({ priceRate: 2 });
    expect(await active).toEqual({ status: 'saved' });
    expect(await next).toEqual({ status: 'saved' });
    expect(patch.mock.calls[2]).toEqual([a, { expected: 2, value: 4 }]);
    expect(read(a)?.priceRate).toBe(4);
    expect(read(b)?.priceRate).toBe(20);
  });

  it('lets a repeated active value supersede a different unsent intent', async () => {
    const first = deferred<ProviderRateMutationResponse>();
    const patch = vi.spyOn(apiClient, 'patchProviderRate').mockReturnValueOnce(first.promise);
    const active = state().commitProviderRate(a, 2);
    const queued = state().commitProviderRate(a, 3);
    expect(state().commitProviderRate(a, 2)).toBe(active);
    expect(await queued).toEqual({ status: 'superseded' });
    first.resolve({ priceRate: 2 });
    expect(await active).toEqual({ status: 'saved' });
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('does not auto-repeat a conflict; preserves its current value until a later explicit retry', async () => {
    const patch = vi.spyOn(apiClient, 'patchProviderRate')
      .mockRejectedValueOnce(new ProviderRateConflict('Changed elsewhere', 7)).mockResolvedValueOnce({ priceRate: 2 });
    expect(await state().commitProviderRate(a, 2)).toEqual({ status: 'conflict', priceRate: 7 });
    expect(patch.mock.calls).toEqual([[a, { expected: 1, value: 2 }]]);
    expect(read(a)?.priceRate).toBe(7);
    expect(state().providerRateIssues.get(a)).toEqual({ value: 2, status: 'conflict', priceRate: 7 });
    const retry = state().commitProviderRate(a, 2);
    expect(state().providerRateIssues.has(a)).toBe(false);
    expect(await retry).toEqual({ status: 'saved' });
    expect(patch.mock.calls[1]).toEqual([a, { expected: 7, value: 2 }]);
  });

  it('does not strand a newer explicit rate on a generic failure', async () => {
    const first = deferred<ProviderRateMutationResponse>();
    const patch = vi.spyOn(apiClient, 'patchProviderRate').mockReturnValueOnce(first.promise).mockResolvedValueOnce({ priceRate: 3 });
    const active = state().commitProviderRate(a, 2);
    const pending = state().commitProviderRate(a, 3);
    first.reject(new Error('offline'));
    expect(await active).toEqual({ status: 'failed' });
    expect(await pending).toEqual({ status: 'saved' });
    expect(patch.mock.calls).toEqual([[a, { expected: 1, value: 2 }], [a, { expected: 1, value: 3 }]]);
    expect(read(a)?.priceRate).toBe(3);
    expect(state().providerRateIssues.has(a)).toBe(false);
  });

  it('does not silently rebase a queued draft onto an outside rate the user has not reviewed', async () => {
    const first = deferred<ProviderRateMutationResponse>();
    const patch = vi.spyOn(apiClient, 'patchProviderRate').mockReturnValueOnce(first.promise).mockResolvedValueOnce({ priceRate: 3 });
    const active = state().commitProviderRate(a, 2);
    const pending = state().commitProviderRate(a, 3);
    first.reject(new ProviderRateConflict('Changed elsewhere', 9));
    expect(await active).toEqual({ status: 'conflict', priceRate: 9 });
    expect(await pending).toEqual({ status: 'conflict', priceRate: 9 });
    expect(patch.mock.calls).toEqual([[a, { expected: 1, value: 2 }]]);
    expect(read(a)?.priceRate).toBe(9);
    expect(state().providerRateIssues.get(a)).toEqual({ value: 3, status: 'conflict', priceRate: 9 });
    expect(state().providerRateIssues.has(b)).toBe(false);
    expect(await state().commitProviderRate(a, 3)).toEqual({ status: 'saved' });
    expect(state().providerRateIssues.has(a)).toBe(false);
    expect(patch.mock.calls[1]).toEqual([a, { expected: 9, value: 3 }]);
  });

  it('retains only a final explicit failed number for review, and provider deletion retires it', async () => {
    const patch = vi.spyOn(apiClient, 'patchProviderRate').mockRejectedValueOnce(new Error('offline'));
    expect(await state().commitProviderRate(a, 3)).toEqual({ status: 'failed' });
    expect(state().providerRateIssues.get(a)).toEqual({ value: 3, status: 'failed' });
    expect(state().providerRateIssues.has(b)).toBe(false);
    expect(await state().commitProviderRate(a, 1001)).toEqual({ status: 'failed' });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(state().providerRateIssues.get(a)?.value).toBe(3);
    vi.spyOn(apiClient, 'deleteProvider').mockResolvedValueOnce({ ok: true });
    await state().deleteProvider(a);
    expect(state().providerRateIssues.has(a)).toBe(false);
  });

  it('does not send untouched or out-of-range values', async () => {
    const patch = vi.spyOn(apiClient, 'patchProviderRate');
    expect(await state().commitProviderRate(a, 1)).toEqual({ status: 'unchanged' });
    for (const invalid of [0, -1, Infinity, NaN, 1001]) {
      expect(await state().commitProviderRate(a, invalid)).toEqual({ status: 'failed' });
    }
    expect(patch).not.toHaveBeenCalled();
  });

  it('a returning narrow response preserves changed model prices, and stale remount list snapshots cannot revert that rate', async () => {
    const first = deferred<ProviderRateMutationResponse>();
    const oldList = deferred<{ providers: ReturnType<typeof provider>[] }>();
    vi.spyOn(apiClient, 'patchProviderRate').mockReturnValueOnce(first.promise);
    vi.spyOn(apiClient, 'listProviders').mockReturnValueOnce(oldList.promise);
    vi.spyOn(apiClient, 'listProviderPresets').mockResolvedValueOnce({ presets: [] });
    vi.spyOn(apiClient, 'getCatalogStatus').mockResolvedValueOnce({ status: {
      sourceUrl: 'https://catalog.example.invalid/', syncedAt: null, modelCount: 0, providerCount: 0, cacheBytes: 0,
    } });
    const pending = state().commitProviderRate(a, 2);
    const load = state().loadProviders();
    const withEditedModel = provider(a);
    withEditedModel.models[0]!.pricing!.input = 77;
    useProviderStore.setState({ providers: [withEditedModel, provider(b)] });
    first.resolve({ priceRate: 2 });
    expect(await pending).toEqual({ status: 'saved' });
    expect(read(a)?.models[0]?.pricing?.input).toBe(77);
    oldList.resolve({ providers: [{ ...withEditedModel, name: 'Updated name' }, provider(b)] });
    await load;
    expect(read(a)).toMatchObject({ priceRate: 2, name: 'Updated name', customHeaders: { 'x-fixture': 'local' } });
  });

  it('does not dispatch queued work or merge an earlier acknowledgement after provider deletion', async () => {
    const first = deferred<ProviderRateMutationResponse>();
    const patch = vi.spyOn(apiClient, 'patchProviderRate').mockReturnValueOnce(first.promise);
    vi.spyOn(apiClient, 'deleteProvider').mockResolvedValueOnce({ ok: true });
    const active = state().commitProviderRate(a, 2);
    const pending = state().commitProviderRate(a, 3);
    await state().deleteProvider(a);
    expect(await active).toEqual({ status: 'superseded' });
    expect(await pending).toEqual({ status: 'superseded' });
    useProviderStore.setState({ providers: [provider(a, 8), provider(b)] });
    first.resolve({ priceRate: 2 });
    await first.promise;
    expect(patch).toHaveBeenCalledTimes(1);
    expect(read(a)?.priceRate).toBe(8);
  });
});
