import { create } from 'zustand';
import { applySettingsPatch, GuardrailSettingsSchema, type AppSettings, type UpdateSettingsRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';

export type ExecutionMode = AppSettings['canvas']['executionMode'];
export type ExecutionModeState =
  | { phase: 'unknown' | 'loading' | 'read-error' }
  | { phase: 'ready' | 'failed'; value: ExecutionMode }
  | { phase: 'saving'; value?: ExecutionMode };

interface SettingsState {
  executionMode: ExecutionModeState;
  settings: AppSettings | null;
  /** Last authoritative guardrails, independent of optimistic settings overlays. */
  confirmedGuardrails: AppSettings['guardrails'] | null;
  loading: boolean;
  readStatus: 'idle' | 'loading' | 'loaded' | 'error';
  syncStatus: 'idle' | 'saving' | 'saved' | 'error';
  loadSettings: () => Promise<void>;
  /** Optimistic auto-save; returns whether the server accepted this specific patch. */
  patchSettings: (patch: UpdateSettingsRequest) => Promise<boolean>;
  resetSettings: () => Promise<void>;
}

let savedTimer: ReturnType<typeof setTimeout> | null = null;
let patchSeq = 0;
let modeSeq = 0;
let loadingRequest: Promise<void> | null = null;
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
  confirmedGuardrails: null,
  executionMode: { phase: 'unknown' },
  loading: false,
  readStatus: 'idle',
  syncStatus: 'idle',

  loadSettings: () => {
    if (loadingRequest) return loadingRequest;
    const seq = patchSeq;
    const modeAttempt = modeSeq;
    const mode = get().executionMode;
    set({
      loading: true, readStatus: 'loading',
      ...((mode.phase === 'unknown' || mode.phase === 'read-error') && { executionMode: { phase: 'loading' } }),
    });
    loadingRequest = (async () => {
      try {
        await saving;
        const { settings } = await apiClient.getSettings();
        if (seq === patchSeq) {
          confirmedSettings = settings;
          const phase = get().executionMode.phase;
          set({
            settings, confirmedGuardrails: settings.guardrails, loading: false, readStatus: 'loaded',
            ...(modeAttempt === modeSeq && phase !== 'failed' && phase !== 'saving' &&
              { executionMode: { phase: 'ready', value: settings.canvas.executionMode } }),
          });
        } else set({ loading: false, readStatus: get().settings ? 'loaded' : 'error',
          ...(modeAttempt === modeSeq && get().executionMode.phase === 'loading' &&
            { executionMode: { phase: 'read-error' } }) });
      } catch {
        const mode = get().executionMode;
        set({ loading: false, readStatus: 'error', ...(modeAttempt === modeSeq && mode.phase === 'loading' &&
          { executionMode: { phase: 'read-error' } }) });
      } finally {
        loadingRequest = null;
      }
    })();
    return loadingRequest;
  },

  patchSettings: async (patch) => {
    const seq = ++patchSeq;
    const desired = patch.canvas?.executionMode;
    const owner = desired === undefined ? undefined : ++modeSeq;
    const current = get().settings;
    if (current && !confirmedSettings) confirmedSettings = current;
    set({ settings: current && applySettingsPatch(current, patch), syncStatus: 'saving',
      ...(desired !== undefined && { executionMode: { phase: 'saving', value: desired } }) });

    try {
      const settings = await enqueueWrite(async () => {
        const result = await apiClient.updateSettings(patch);
        const guardrails = result.settings?.guardrails;
        // A partial or malformed receipt must not replace confirmed protection
        // settings, even if it happens to report HTTP 200.
        if (patch.guardrails && (!guardrails ||
            Object.keys(GuardrailSettingsSchema.shape).some(key => !Object.hasOwn(guardrails, key)) ||
            !GuardrailSettingsSchema.safeParse(guardrails).success)) throw new Error('Invalid guardrail settings receipt');
        confirmedSettings = result.settings;
        if (guardrails) set({ confirmedGuardrails: guardrails });
        const actual = result.settings.canvas.executionMode;
        if (owner !== undefined && owner === modeSeq) {
          set({ executionMode: actual === desired ? { phase: 'ready', value: actual } :
            { phase: 'failed', value: desired! } });
        } else if (owner === undefined && !['saving', 'failed'].includes(get().executionMode.phase)) {
          set({ executionMode: { phase: 'ready', value: actual } });
        }
        return result.settings;
      });
      const modeAccepted = desired === undefined || desired === settings.canvas.executionMode;
      const rolesAccepted = Object.entries(patch.roleModels ?? {}).every(([role, value]) =>
        value === undefined || Object.is(settings.roleModels[role as keyof AppSettings['roleModels']], value));
      const guardrailsAccepted = Object.entries(patch.guardrails ?? {}).every(([field, expected]) => {
        if (expected === undefined) return true;
        const actual = settings.guardrails?.[field as keyof AppSettings['guardrails']];
        return Array.isArray(expected) ? Array.isArray(actual) && actual.length === expected.length &&
          expected.every((value, index) => value === actual[index]) : Object.is(actual, expected);
      });
      const accepted = modeAccepted && rolesAccepted && guardrailsAccepted;
      // Keep newer optimistic edits visible, but still acknowledge this write.
      if (seq !== patchSeq) return accepted;
      set({ settings, readStatus: 'loaded', syncStatus: accepted ? 'saved' : 'error' });
      if (!accepted) return false;
      if (savedTimer) clearTimeout(savedTimer);
      savedTimer = setTimeout(() => {
        if (seq === patchSeq && get().syncStatus === 'saved') {
          set({ syncStatus: 'idle' });
        }
      }, 1400);
      return accepted;
    } catch {
      if (owner !== undefined && owner === modeSeq) set({ executionMode: { phase: 'failed', value: desired! } });
      if (seq === patchSeq) {
        set({ settings: confirmedSettings, syncStatus: 'error' });
      }
      return false;
    }
  },

  resetSettings: async () => {
    const seq = ++patchSeq;
    const owner = ++modeSeq;
    const previousMode = get().executionMode;
    set({ syncStatus: 'saving', executionMode: { phase: 'saving' } });
    try {
      const settings = await enqueueWrite(async () => {
        const result = await apiClient.resetSettings();
        confirmedSettings = result.settings;
        set({ confirmedGuardrails: result.settings.guardrails });
        if (owner === modeSeq) set({ executionMode: { phase: 'ready', value: result.settings.canvas.executionMode } });
        return result.settings;
      });
      if (seq === patchSeq) {
        set({ settings, readStatus: 'loaded', syncStatus: 'saved' });
      }
    } catch (err) {
      if (owner === modeSeq) set({ executionMode: previousMode.phase === 'failed' ? previousMode : { phase: 'read-error' } });
      if (seq === patchSeq) {
        set({ settings: confirmedSettings, syncStatus: 'error' });
      }
      throw err;
    }
  },
}));
