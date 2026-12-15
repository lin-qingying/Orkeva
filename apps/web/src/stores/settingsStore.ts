import { create } from 'zustand';
import type { AppSettings } from '@orkeva/shared';
import { apiClient } from '../services/api-client';

interface SettingsState {
  settings: AppSettings | null;
  loading: boolean;
  syncStatus: 'idle' | 'saving' | 'saved' | 'error';
  loadSettings: () => Promise<void>;
  /** Optimistic instant auto-save with sequence guard — newer edits are never overwritten by stale responses */
  patchSettings: (patch: Partial<AppSettings>) => Promise<void>;
  resetSettings: () => Promise<void>;
}

let savedTimer: ReturnType<typeof setTimeout> | null = null;
let patchSeq = 0;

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
    const seq = ++patchSeq;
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
      // Ignore stale responses if a newer patch has already been dispatched
      if (seq !== patchSeq) return;
      set({ settings, syncStatus: 'saved' });
      if (savedTimer) clearTimeout(savedTimer);
      savedTimer = setTimeout(() => {
        if (seq === patchSeq && get().syncStatus === 'saved') {
          set({ syncStatus: 'idle' });
        }
      }, 1400);
    } catch {
      if (seq === patchSeq) {
        set({ syncStatus: 'error' });
      }
    }
  },

  resetSettings: async () => {
    const seq = ++patchSeq;
    set({ syncStatus: 'saving' });
    try {
      const { settings } = await apiClient.resetSettings();
      if (seq === patchSeq) {
        set({ settings, syncStatus: 'saved' });
      }
    } catch (err) {
      if (seq === patchSeq) {
        set({ syncStatus: 'error' });
      }
      throw err;
    }
  },
}));
