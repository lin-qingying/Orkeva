import { create } from 'zustand';
import type {
  CatalogStatus,
  ProviderConfig,
  ProviderPreset,
  ProviderProbeResult,
} from '@orkeva/shared';
import { apiClient } from '../services/api-client';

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
  deleteProvider: (id: string) => Promise<void>;
  fetchModels: (
    id: string,
    override?: Partial<ProviderConfig>,
  ) => Promise<{ result: ProviderProbeResult; provider?: ProviderConfig }>;
}

export const useProviderStore = create<ProviderState>((set) => ({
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
    const { provider } = await apiClient.updateProvider(id, patch);
    set((s) => ({
      providers: s.providers.map((p) => (p.id === id ? provider : p)),
    }));
    return provider;
  },

  deleteProvider: async (id) => {
    await apiClient.deleteProvider(id);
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
}));
