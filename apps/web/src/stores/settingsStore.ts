import { create } from 'zustand';
import { applySettingsPatch, type AppSettings, type UpdateSettingsRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';

interface SettingsState {
  settings: AppSettings | null;
  loading: boolean;
  syncStatus: 'idle' | 'saving' | 'saved' | 'error';
  loadSettings: () => Promise<void>;
  /** Optimistic auto-save; returns whether the server accepted this specific patch. */
  patchSettings: (patch: UpdateSettingsRequest) => Promise<boolean>;
  resetSettings: () => Promise<void>;
}

let savedTimer: ReturnType<typeof setTimeout> | null = null;
let patchSeq = 0;
let confirmedSettings: AppSettings | null = null;
let saving: Promise<unknown> = Promise.resolve();

function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const next = saving.then(write);
  // Keep subsequent writes moving even when an earlier request fails.
  saving = next.catch(() => undefined);
  return next;
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: null,
  loading: false,
  syncStatus: 'idle',

  loadSettings: async () => {
    const seq = patchSeq;
    set({ loading: true });
    try {
      await saving;
      const { settings } = await apiClient.getSettings();
      if (seq === patchSeq) {
        confirmedSettings = settings;
        set({ settings, loading: false });
      } else {
        set({ loading: false });
      }
    } catch {
      set({ loading: false });
    }
  },

  patchSettings: async (patch) => {
    const seq = ++patchSeq;
    const current = get().settings;
    if (current && !confirmedSettings) confirmedSettings = current;
    set({ settings: current && applySettingsPatch(current, patch), syncStatus: 'saving' });

    try {
      const settings = await enqueueWrite(async () => {
        const result = await apiClient.updateSettings(patch);
        confirmedSettings = result.settings;
        return result.settings;
      });
      // Keep newer optimistic edits visible, but still acknowledge this write.
      if (seq !== patchSeq) return true;
      set({ settings, syncStatus: 'saved' });
      if (savedTimer) clearTimeout(savedTimer);
      savedTimer = setTimeout(() => {
        if (seq === patchSeq && get().syncStatus === 'saved') {
          set({ syncStatus: 'idle' });
        }
      }, 1400);
      return true;
    } catch {
      if (seq === patchSeq) {
        set({ settings: confirmedSettings, syncStatus: 'error' });
      }
      return false;
    }
  },

  resetSettings: async () => {
    const seq = ++patchSeq;
    set({ syncStatus: 'saving' });
    try {
      const settings = await enqueueWrite(async () => {
        const result = await apiClient.resetSettings();
        confirmedSettings = result.settings;
        return result.settings;
      });
      if (seq === patchSeq) {
        set({ settings, syncStatus: 'saved' });
      }
    } catch (err) {
      if (seq === patchSeq) {
        set({ settings: confirmedSettings, syncStatus: 'error' });
      }
      throw err;
    }
  },
}));
