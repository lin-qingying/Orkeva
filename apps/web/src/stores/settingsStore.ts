import { create } from 'zustand';
import type { AppSettings } from '@orkeva/shared';
import { apiClient } from '../services/api-client';

interface SettingsState {
  settings: AppSettings | null;
  loading: boolean;
  syncStatus: 'idle' | 'saving' | 'saved' | 'error';
  loadSettings: () => Promise<void>;
  /** Optimistic instant auto-save — no Save/Cancel footer needed */
  patchSettings: (patch: Partial<AppSettings>) => Promise<void>;
  resetSettings: () => Promise<void>;
}

let savedTimer: ReturnType<typeof setTimeout> | null = null;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: null,
  loading: false,
  syncStatus: 'idle',

  loadSettings: async () => {
    set({ loading: true });
    try {
      const { settings } = await apiClient.getSettings();
      set({ settings, loading: false });
    } catch {
      set({ loading: false });
    }
  },

  patchSettings: async (patch) => {
    const current = get().settings;
    if (current) {
      const optimistic: AppSettings = {
        ...current,
        ...patch,
        appearance: { ...current.appearance, ...(patch.appearance ?? {}) },
        network: { ...current.network, ...(patch.network ?? {}) },
        canvas: { ...current.canvas, ...(patch.canvas ?? {}) },
        roleModels: { ...current.roleModels, ...(patch.roleModels ?? {}) },
        guardrails: { ...current.guardrails, ...(patch.guardrails ?? {}) },
        keybindings: patch.keybindings !== undefined ? patch.keybindings : current.keybindings,
        mcpServers: patch.mcpServers !== undefined ? patch.mcpServers : current.mcpServers,
      };
      set({ settings: optimistic, syncStatus: 'saving' });
    }

    try {
      const { settings } = await apiClient.updateSettings(patch);
      set({ settings, syncStatus: 'saved' });
      if (savedTimer) clearTimeout(savedTimer);
      savedTimer = setTimeout(() => {
        if (get().syncStatus === 'saved') set({ syncStatus: 'idle' });
      }, 1400);
    } catch {
      set({ syncStatus: 'error' });
    }
  },

  resetSettings: async () => {
    set({ syncStatus: 'saving' });
    const { settings } = await apiClient.resetSettings();
    set({ settings, syncStatus: 'saved' });
  },
}));
