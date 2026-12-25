import { create } from 'zustand';
import {
  editableModelPricingFields, ModelPricingMutationRequestSchema, ProviderPriceRateSchema, sameModelPricing,
} from '@orkeva/shared';
import type {
  CatalogStatus,
  ModelPricing,
  ModelPricingMutationRequest,
  ModelPricingMutationResponse,
  ProviderConfig,
  ProviderPreset,
  ProviderProbeResult,
} from '@orkeva/shared';
import { apiClient, ModelPricingMutationError, ProviderRateConflict } from '../services/api-client';

export type ProviderRateCommitResult =
  | { status: 'saved' | 'unchanged' | 'superseded' | 'failed' }
  | { status: 'conflict'; priceRate: number };

export type ProviderRateIssue =
  | { value: number; status: 'conflict'; priceRate: number }
  | { value: number; status: 'failed' };

type ManualModelPricingOperation = Extract<ModelPricingMutationRequest['operation'], { kind: 'manual' }>;

export type ModelPricingIssue = Readonly<{
  operation: ManualModelPricingOperation;
  reason: 'failed' | 'pricing_conflict' | 'invalid_model_pricing';
}>;

export const modelPricingRowKey = (providerId: string, modelId: string) => JSON.stringify([providerId, modelId]);

interface ModelPricingOwner {
  retainIssue: boolean;
}

interface RateIntent {
  value: number;
  promise: Promise<ProviderRateCommitResult>;
  settle: (result: ProviderRateCommitResult) => void;
}

interface RateQueue {
  active: RateIntent;
  next?: RateIntent;
}

function rateIntent(value: number): RateIntent {
  let settle!: RateIntent['settle'];
  const promise = new Promise<ProviderRateCommitResult>(resolve => { settle = resolve; });
  return { value, promise, settle };
}

function mergeManualPricingResponse(
  opening: ModelPricing | undefined,
  local: ModelPricing | undefined,
  pricing: ModelPricing | null,
  operation: ManualModelPricingOperation,
): ModelPricing | undefined {
  const fields = editableModelPricingFields.filter(field => operation.changes[field] !== undefined);
  if (!pricing || (local?.currency ?? 'USD') !== operation.expectedCurrency ||
      pricing.currency !== operation.expectedCurrency ||
      fields.some(field => local?.[field] !== opening?.[field])) return;
  const next = { ...local, currency: pricing.currency, source: pricing.source, overridden: pricing.overridden };
  for (const field of fields) {
    if (pricing[field] === undefined) delete next[field];
    else next[field] = pricing[field];
  }
  return next;
}

interface ProviderState {
  providers: ProviderConfig[];
  providerRateIssues: ReadonlyMap<string, ProviderRateIssue>;
  modelPricingIssues: ReadonlyMap<string, ModelPricingIssue>;
  presets: ProviderPreset[];
  catalogStatus: CatalogStatus | null;
  loading: boolean;
  syncingCatalog: boolean;
  loadProviders: () => Promise<void>;
  syncCatalog: () => Promise<CatalogStatus>;
  createProvider: (input: Omit<ProviderConfig, 'id'> & { id?: string }) => Promise<ProviderConfig>;
  updateProvider: (id: string, patch: Partial<ProviderConfig>, preserveModelPricing?: true) => Promise<ProviderConfig>;
  commitProviderRate: (id: string, value: number) => Promise<ProviderRateCommitResult>;
  patchModelPricing: (id: string, input: ModelPricingMutationRequest) => Promise<ModelPricingMutationResponse>;
  discardModelPricingIssue: (providerId: string, modelId: string) => void;
  deleteProvider: (id: string) => Promise<void>;
  fetchModels: (
    id: string,
    override?: Partial<ProviderConfig>,
  ) => Promise<{ result: ProviderProbeResult; provider?: ProviderConfig }>;
}

export const useProviderStore = create<ProviderState>((set, get) => {
  const pricingRequests = new Map<string, ModelPricingOwner>();
  const rateQueues = new Map<string, RateQueue>();
  const settledRateVersions = new Map<string, number>();
  let rateVersion = 0;

  // A list or catalog refresh started before our successful narrow write may
  // still return a pre-write ProviderConfig. Its other fields remain useful.
  const preserveSettledRate = (provider: ProviderConfig, startedAt: number) => {
    if ((settledRateVersions.get(provider.id) ?? 0) <= startedAt) return provider;
    const current = get().providers.find(entry => entry.id === provider.id);
    return current ? { ...provider, priceRate: current.priceRate } : provider;
  };

  async function persistRate(id: string, queue: RateQueue, value: number): Promise<ProviderRateCommitResult> {
    // Take expected at transport time, never when a queued intent was entered:
    // 1 -> pending 2 -> explicit 1 is a revert, not an unchanged blur.
    const expected = get().providers.find(provider => provider.id === id)?.priceRate;
    if (expected === undefined) return { status: 'failed' };
    if (expected === value) return { status: 'unchanged' };
    const merge = (priceRate: number) => {
      if (rateQueues.get(id) !== queue) return;
      set(state => {
        const current = state.providers.find(provider => provider.id === id);
        if (!current || (current.priceRate !== expected && current.priceRate !== priceRate)) return state;
        settledRateVersions.set(id, ++rateVersion);
        if (current.priceRate === priceRate) return state;
        return { providers: state.providers.map(provider => provider === current ? { ...provider, priceRate } : provider) };
      });
    };
    try {
      const result = await apiClient.patchProviderRate(id, { expected, value });
      if (result.priceRate !== value) return { status: 'failed' };
      merge(result.priceRate);
      return { status: 'saved' };
    } catch (error) {
      if (!(error instanceof ProviderRateConflict)) return { status: 'failed' };
      merge(error.priceRate);
      return { status: 'conflict', priceRate: error.priceRate };
    }
  }

  const setRateIssue = (id: string, issue?: ProviderRateIssue) => {
    set(state => {
      if (issue ? !state.providers.some(provider => provider.id === id) : !state.providerRateIssues.has(id)) return state;
      const providerRateIssues = new Map(state.providerRateIssues);
      if (issue) providerRateIssues.set(id, issue);
      else providerRateIssues.delete(id);
      return { providerRateIssues };
    });
  };

  async function drainRateQueue(id: string, queue: RateQueue) {
    while (rateQueues.get(id) === queue) {
      const active = queue.active;
      const outcome = await persistRate(id, queue, active.value);
      if (rateQueues.get(id) !== queue) return;
      const next = queue.next;
      if (outcome.status === 'conflict' || !next) {
        // A competing same-field edit requires explicit review. Keep the
        // latest submitted number (not typed text) available across Settings
        // remounts, but never rebase it into an automatic retry.
        rateQueues.delete(id);
        if (outcome.status === 'conflict') {
          setRateIssue(id, { value: (next ?? active).value, ...outcome });
        } else if (outcome.status === 'failed') {
          setRateIssue(id, { value: active.value, status: 'failed' });
        }
        active.settle(outcome);
        next?.settle(outcome);
        return;
      }
      queue.active = next;
      queue.next = undefined;
      active.settle(outcome);
    }
  }

  const updateModelPricingIssue = (key: string, issue?: ModelPricingIssue) => {
    set(state => {
      if (!issue && !state.modelPricingIssues.has(key)) return state;
      const modelPricingIssues = new Map(state.modelPricingIssues);
      if (issue) modelPricingIssues.set(key, issue);
      else modelPricingIssues.delete(key);
      return { modelPricingIssues };
    });
  };

  /** Removal during a write drops its transport owner. Recreating the same
   * provider/model ID later cannot inherit any old response or retry draft. */
  const replaceProviderMembership = (state: ProviderState, providers: ProviderConfig[]) => {
    if (!pricingRequests.size && !state.modelPricingIssues.size) return { providers };
    const live = new Set(providers.flatMap(provider => provider.models.map(model => modelPricingRowKey(provider.id, model.id))));
    for (const key of pricingRequests.keys()) {
      if (!live.has(key)) pricingRequests.delete(key);
    }
    const modelPricingIssues = new Map([...state.modelPricingIssues].filter(([key]) => live.has(key)));
    return modelPricingIssues.size === state.modelPricingIssues.size ? { providers } : { providers, modelPricingIssues };
  };

  return {
    providers: [],
    providerRateIssues: new Map(),
    modelPricingIssues: new Map(),
    presets: [],
    catalogStatus: null,
    loading: false,
    syncingCatalog: false,

    loadProviders: async () => {
      const startedAt = rateVersion;
      set({ loading: true });
      try {
        const [{ providers }, { presets }, { status }] = await Promise.all([
          apiClient.listProviders(),
          apiClient.listProviderPresets(),
          apiClient.getCatalogStatus(),
        ]);
        const latest = providers.map(provider => preserveSettledRate(provider, startedAt));
        set(state => ({ ...replaceProviderMembership(state, latest), presets, catalogStatus: status, loading: false }));
      } catch {
        set({ loading: false });
      }
    },

    syncCatalog: async () => {
      const startedAt = rateVersion;
      set({ syncingCatalog: true });
      try {
        const { status, providers } = await apiClient.syncCatalog();
        const latest = providers.map(provider => preserveSettledRate(provider, startedAt));
        set(state => ({ ...replaceProviderMembership(state, latest), catalogStatus: status, syncingCatalog: false }));
        return status;
      } catch (err) {
        set({ syncingCatalog: false });
        throw err;
      }
    },

    createProvider: async (input) => {
      const { provider } = await apiClient.createProvider(input);
      set((s) => ({ providers: [...s.providers, provider] }));
      return provider;
    },

    updateProvider: async (id, patch, preserveModelPricing) => {
      const rateOnly = patch.priceRate !== undefined && Object.keys(patch).length === 1;
      const startedAt = rateVersion;
      const { provider } = await apiClient.updateProvider(id, patch, preserveModelPricing);
      const refresh = patch.priceRate === undefined ? preserveSettledRate(provider, startedAt) : provider;
      set(state => replaceProviderMembership(state,
        state.providers.map(p => p.id !== id ? p : rateOnly ? { ...p, priceRate: provider.priceRate } : refresh),
      ));
      return provider;
    },

    commitProviderRate: (id, value) => {
      if (!ProviderPriceRateSchema.safeParse(value).success) return Promise.resolve({ status: 'failed' });
      const queue = rateQueues.get(id);
      if (queue) {
        if (queue.next?.value === value) return queue.next.promise;
        queue.next?.settle({ status: 'superseded' });
        queue.next = undefined;
        if (queue.active.value === value) return queue.active.promise;
        const next = rateIntent(value);
        queue.next = next;
        return next.promise;
      }
      const active = rateIntent(value);
      const initial = { active };
      rateQueues.set(id, initial);
      setRateIssue(id);
      void drainRateQueue(id, initial);
      return active.promise;
    },

    patchModelPricing: async (id, input) => {
      const parsed = ModelPricingMutationRequestSchema.safeParse(input);
      if (!parsed.success) throw new ModelPricingMutationError('invalid_model_pricing', 'Invalid model pricing request.');
      // Detached, validated values; never keep a live editor or its raw input.
      const request = parsed.data;
      const { modelId, operation } = request;
      const key = modelPricingRowKey(id, modelId);
      if (pricingRequests.has(key)) {
        throw new ModelPricingMutationError('pricing_in_progress', 'A pricing change for this model is already pending.');
      }
      const opening = get().providers.find(provider => provider.id === id)?.models.find(model => model.id === modelId);
      if (!opening) throw new ModelPricingMutationError('model_pricing_not_found', 'Provider or model not found.');
      const owner: ModelPricingOwner = { retainIssue: true };
      pricingRequests.set(key, owner);
      if (operation.kind === 'manual') updateModelPricingIssue(key);
      const merge = (result: ModelPricingMutationResponse, applied: boolean) => {
        if (result.modelId !== modelId || pricingRequests.get(key) !== owner) return;
        set(state => {
          const provider = state.providers.find(p => p.id === id);
          const model = provider?.models.find(m => m.id === modelId);
          if (!provider || !model) return state;
          let pricing = result.pricing ?? undefined;
          if (!sameModelPricing(model.pricing, opening.pricing)) {
            if (!applied || operation.kind !== 'manual') return state;
            const merged = mergeManualPricingResponse(opening.pricing, model.pricing, result.pricing, operation);
            if (!merged) return state;
            pricing = merged;
          }
          return { providers: state.providers.map(p => p !== provider ? p : {
            ...p, models: p.models.map(m => m !== model ? m : { ...m, pricing }),
          }) };
        });
      };
      try {
        const result = await apiClient.patchModelPricing(id, request);
        if (result.modelId !== modelId) throw new Error('Unexpected model pricing response.');
        merge(result, true);
        if (pricingRequests.get(key) === owner) updateModelPricingIssue(key);
        return result;
      } catch (error) {
        const reason = error instanceof ModelPricingMutationError ? error.reason : 'failed';
        // The conflict's exact row updates the live authority, independent of
        // whether the editor moved or explicitly discarded its failed intent.
        if (reason === 'pricing_conflict' && error instanceof ModelPricingMutationError && error.current) {
          merge(error.current, false);
        }
        if (pricingRequests.get(key) === owner) {
          if (reason === 'model_pricing_not_found') updateModelPricingIssue(key);
          else if (owner.retainIssue && operation.kind === 'manual' &&
              get().providers.find(provider => provider.id === id)?.models.some(model => model.id === modelId)) {
            const changes: ManualModelPricingOperation['changes'] = {};
            for (const field of editableModelPricingFields) {
              const change = operation.changes[field];
              if (change && change.expected !== change.value) changes[field] = change;
            }
            if (Object.keys(changes).length) updateModelPricingIssue(key, {
              operation: { ...operation, changes },
              reason: reason === 'pricing_conflict' || reason === 'invalid_model_pricing' ? reason : 'failed',
            });
          }
        }
        throw error;
      } finally {
        if (pricingRequests.get(key) === owner) pricingRequests.delete(key);
      }
    },

    discardModelPricingIssue: (providerId, modelId) => {
      const key = modelPricingRowKey(providerId, modelId);
      const owner = pricingRequests.get(key);
      if (owner) owner.retainIssue = false;
      updateModelPricingIssue(key);
    },

    deleteProvider: async (id) => {
      await apiClient.deleteProvider(id);
      const queue = rateQueues.get(id);
      if (queue) {
        rateQueues.delete(id);
        queue.active.settle({ status: 'superseded' });
        queue.next?.settle({ status: 'superseded' });
      }
      settledRateVersions.delete(id);
      setRateIssue(id);
      set(state => replaceProviderMembership(state, state.providers.filter(p => p.id !== id)));
    },

    fetchModels: async (id, override) => {
      const startedAt = rateVersion;
      const res = await apiClient.fetchProviderModels(id, override);
      if (res.provider && !override) {
        const refresh = preserveSettledRate(res.provider, startedAt);
        set(state => replaceProviderMembership(state, state.providers.map(p => p.id === id ? refresh : p)));
      }
      return res;
    },
  };
});
