import { create } from 'zustand';
import { type AppSettings, type UpdateSettingsRequest } from '@orkeva/shared';
import { apiClient } from '../services/api-client';
import { buildSettingsIntent, readSettingsReceipt, replaySettingsIntents, resetPreferencesPatch,
  settingsAcknowledgePatch, type QueuedSettingsIntent, type SettingsIntent } from './settings-transaction';

/**
 * Static values and independently acknowledged leaves only. Replacement
 * resources must use patchSettingsIntent so they are rebuilt from confirmed
 * authority. Optional never fields also reject named properties on variables
 * (rather than relying on excess-property checks for object literals).
 */
export type DirectSettingsPatch = Omit<UpdateSettingsRequest, 'keymap' | 'keybindings' | 'mcpServers' | 'assistantRouting'> & {
  keymap?: never;
  keybindings?: never;
  mcpServers?: never;
  assistantRouting?: Omit<NonNullable<UpdateSettingsRequest['assistantRouting']>, 'customModelPool'> & {
    customModelPool?: never;
  };
};

// A broad string-keyed dictionary can conceal a replacement at either
// resource boundary; require a concrete typed shape for direct writes.
type HasUnboundedKeys<T> = T extends unknown ? string extends keyof T ? true : false : never;
type BoundedSettingsKeys<T> = true extends HasUnboundedKeys<T> ? never : unknown;
type DirectSettingsArgument<P extends DirectSettingsPatch> =
  P & BoundedSettingsKeys<P> & BoundedSettingsKeys<NonNullable<P['assistantRouting']>>;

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
  /** Independent scalar/acknowledged values; returns the actual acceptance. */
  patchSettings: <P extends DirectSettingsPatch>(patch: DirectSettingsArgument<P>) => Promise<boolean>;
  /** Queued operation evaluated against the confirmed base, not a stale rendered snapshot. */
  patchSettingsIntent: (intent: SettingsIntent) => Promise<boolean>;
  resetSettings: () => Promise<void>;
}

let savedTimer: ReturnType<typeof setTimeout> | null = null;
let patchSeq = 0;
let modeSeq = 0;
let loadingRequest: Promise<void> | null = null;
let confirmedSettings: AppSettings | null = null;
let saving: Promise<unknown> = Promise.resolve();
type PendingWrite = { id: number; intent?: QueuedSettingsIntent };
const pending = new Map<number, PendingWrite>();

function enqueueWrite<T>(write: () => Promise<T>): Promise<T> {
  const next = saving.then(write);
  saving = next.catch(() => undefined);
  return next;
}

export const useSettingsStore = create<SettingsState>((set, get) => {
  const visibleSettings = () => replaySettingsIntents(confirmedSettings, [...pending.values()].flatMap(item => item.intent ? [item.intent] : []));
  const begin = (intent?: QueuedSettingsIntent) => {
    if (!confirmedSettings && get().settings) confirmedSettings = get().settings;
    const id = ++patchSeq;
    pending.set(id, { id, intent });
    if (savedTimer) { clearTimeout(savedTimer); savedTimer = null; }
    set({ settings: visibleSettings(), syncStatus: 'saving' });
    return id;
  };
  const settle = (id: number, accepted: boolean) => {
    pending.delete(id);
    set({ settings: visibleSettings(), syncStatus: pending.size ? 'saving' : accepted ? 'saved' : 'error',
      ...(confirmedSettings ? { readStatus: 'loaded' as const } : {}) });
    if (accepted && !pending.size) {
      const sequence = patchSeq;
      savedTimer = setTimeout(() => {
        if (sequence === patchSeq && get().syncStatus === 'saved') set({ syncStatus: 'idle' });
      }, 1400);
    }
  };
  const observeReceipt = (settings: AppSettings) => {
    confirmedSettings = settings;
    set({ confirmedGuardrails: settings.guardrails });
  };
  const writeIntent = async (intent: QueuedSettingsIntent, explicit = false): Promise<boolean> => {
    // The opening projection determines the user-owned scalar mode feedback.
    // Replacement collection intents are still rebuilt only at dispatch.
    const opening = buildSettingsIntent(intent, get().settings);
    const desired = opening?.canvas?.executionMode;
    const owner = desired === undefined ? undefined : ++modeSeq;
    const id = begin(intent);
    if (desired !== undefined) set({ executionMode: { phase: 'saving', value: desired } });
    return enqueueWrite(async () => {
      let accepted = false;
      try {
        const patch = buildSettingsIntent(intent, confirmedSettings);
        if (patch) {
          // A rebased semantic no-op already has authoritative confirmation.
          // Explicit static writes still preserve their historical request/receipt contract.
          if (!explicit && confirmedSettings && settingsAcknowledgePatch(confirmedSettings, patch)) accepted = true;
          else {
            const result = await apiClient.updateSettings(patch);
            const settings = readSettingsReceipt(result?.settings, patch);
            if (settings) {
              // A well-formed but different result is authority, not acceptance.
              observeReceipt(settings);
              accepted = settingsAcknowledgePatch(settings, patch);
            }
          }
        }
      } catch { /* Retain the last valid confirmed document. */ }
      const mode = confirmedSettings?.canvas.executionMode;
      if (owner !== undefined && owner === modeSeq) {
        set({ executionMode: accepted && mode !== undefined && mode === desired ? { phase: 'ready', value: mode } :
          { phase: 'failed', value: desired! } });
      } else if (owner === undefined && mode !== undefined && !['saving', 'failed'].includes(get().executionMode.phase)) {
        set({ executionMode: { phase: 'ready', value: mode } });
      }
      settle(id, accepted);
      return accepted;
    });
  };

  return {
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
          const { settings: raw } = await apiClient.getSettings();
          const settings = readSettingsReceipt(raw);
          if (!settings) throw new Error('Settings read was not confirmed.');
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
        } finally { loadingRequest = null; }
      })();
      return loadingRequest;
    },

    patchSettings: patch => writeIntent(() => patch, true),
    patchSettingsIntent: intent => writeIntent(base => base ? intent(base) : null),

    resetSettings: async () => {
      const owner = ++modeSeq, previousMode = get().executionMode;
      const id = begin();
      set({ executionMode: { phase: 'saving' } });
      return enqueueWrite(async () => {
        let accepted = false;
        try {
          const expected = confirmedSettings ? resetPreferencesPatch(confirmedSettings) : null;
          const result = await apiClient.resetSettings();
          const settings = readSettingsReceipt(result?.settings);
          if (settings) {
            observeReceipt(settings);
            accepted = expected !== null && settingsAcknowledgePatch(settings, expected);
          }
          if (owner === modeSeq && settings) set({ executionMode: { phase: 'ready', value: settings.canvas.executionMode } });
          if (!accepted) throw new Error('Settings reset was not confirmed.');
        } catch (error) {
          if (owner === modeSeq && !accepted) set({ executionMode: previousMode.phase === 'failed' ? previousMode : { phase: 'read-error' } });
          throw error;
        } finally { settle(id, accepted); }
      });
    },
  };
});
