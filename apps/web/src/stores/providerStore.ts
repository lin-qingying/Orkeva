import { create } from 'zustand';
import { editableModelPricingFields, sameModelPricing } from '@orkeva/shared';
import type {
  CatalogStatus,
  ModelPricing,
  ModelPricingMutationRequest,
  ModelPricingMutationResponse,
  ProviderConfig,
  ProviderPreset,
  ProviderProbeResult,
} from '@orkeva/shared';
import { apiClient, ModelPricingMutationError } from '../services/api-client';

function mergeManualPricingResponse(
  opening: ModelPricing | undefined,
  local: ModelPricing | undefined,
  pricing: ModelPricing | null,
  operation: Extract<ModelPricingMutationRequest['operation'], { kind: 'manual' }>,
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
  presets: ProviderPreset[];
  catalogStatus: CatalogStatus | null;
  loading: boolean;
  syncingCatalog: boolean;
  loadProviders: () => Promise<void>;
  syncCatalog: () => Promise<CatalogStatus>;
  createProvider: (input: Omit<ProviderConfig, 'id'> & { id?: string }) => Promise<ProviderConfig>;
  updateProvider: (id: string, patch: Partial<ProviderConfig>) => Promise<ProviderConfig>;
  patchModelPricing: (id: string, input: ModelPricingMutationRequest) => Promise<ModelPricingMutationResponse>;
  deleteProvider: (id: string) => Promise<void>;
  fetchModels: (
    id: string,
    override?: Partial<ProviderConfig>,
  ) => Promise<{ result: ProviderProbeResult; provider?: ProviderConfig }>;
}

export const useProviderStore = create<ProviderState>((set, get) => {
  const pricingRequests = new Map<string, { providerId: string }>();

  return {
    providers: [],
    presets: [],
    catalogStatus: null,
    loading: false,
    syncingCatalog: false,

    loadProviders: async () => {
      set({ loading: true });
      try {
        const [{ providers }, { presets }, { status }] = await Promise.all([
          apiClient.listProviders(),
          apiClient.listProviderPresets(),
          apiClient.getCatalogStatus(),
        ]);
        set({ providers, presets, catalogStatus: status, loading: false });
      } catch {
        set({ loading: false });
      }
    },

    syncCatalog: async () => {
      set({ syncingCatalog: true });
      try {
        const { status, providers } = await apiClient.syncCatalog();
        set({ catalogStatus: status, providers, syncingCatalog: false });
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

    updateProvider: async (id, patch) => {
      const rateOnly = patch.priceRate !== undefined && Object.keys(patch).length === 1;
      const { provider } = await apiClient.updateProvider(id, patch);
      set((s) => ({
        providers: s.providers.map((p) => p.id !== id ? p : rateOnly ? { ...p, priceRate: provider.priceRate } : provider),
      }));
      return provider;
    },

    patchModelPricing: async (id, input) => {
      const key = JSON.stringify([id, input.modelId]);
      if (pricingRequests.has(key)) {
        throw new ModelPricingMutationError('pricing_in_progress', 'A pricing change for this model is already pending.');
      }
      const opening = get().providers.find(provider => provider.id === id)?.models.find(model => model.id === input.modelId);
      if (!opening) throw new ModelPricingMutationError('model_pricing_not_found', 'Provider or model not found.');
      const owner = { providerId: id };
      pricingRequests.set(key, owner);
      const merge = (result: ModelPricingMutationResponse, applied: boolean) => {
        if (result.modelId !== input.modelId || pricingRequests.get(key) !== owner) return;
        set(state => {
          const provider = state.providers.find(p => p.id === id);
          const model = provider?.models.find(m => m.id === input.modelId);
          if (!provider || !model) return state;
          let pricing = result.pricing ?? undefined;
          if (!sameModelPricing(model.pricing, opening.pricing)) {
            if (!applied || input.operation.kind !== 'manual') return state;
            const merged = mergeManualPricingResponse(opening.pricing, model.pricing, result.pricing, input.operation);
            if (!merged) return state;
            pricing = merged;
          }
          return { providers: state.providers.map(p => p !== provider ? p : {
            ...p, models: p.models.map(m => m !== model ? m : { ...m, pricing }),
          }) };
        });
      };
      try {
        const result = await apiClient.patchModelPricing(id, input);
        if (result.modelId !== input.modelId) throw new Error('Unexpected model pricing response.');
        merge(result, true);
        return result;
      } catch (error) {
        // Refresh only the named row while the UI keeps the conflicted draft for review.
        if (error instanceof ModelPricingMutationError && error.reason === 'pricing_conflict' && error.current) merge(error.current, false);
        throw error;
      } finally {
        if (pricingRequests.get(key) === owner) pricingRequests.delete(key);
      }
    },

    deleteProvider: async (id) => {
      await apiClient.deleteProvider(id);
      for (const [key, request] of pricingRequests) if (request.providerId === id) pricingRequests.delete(key);
      set((s) => ({ providers: s.providers.filter((p) => p.id !== id) }));
    },

    fetchModels: async (id, override) => {
      const res = await apiClient.fetchProviderModels(id, override);
      if (res.provider) {
        set((s) => ({
          providers: s.providers.map((p) => (p.id === id ? res.provider! : p)),
        }));
      }
      return res;
    },
  };
});
