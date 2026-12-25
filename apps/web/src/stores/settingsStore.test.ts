import { AppSettingsSchema, applySettingsPatch, type UpdateSettingsRequest } from '@orkeva/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  resetSettings: vi.fn(),
}));
vi.mock('../services/api-client', () => ({ apiClient: client }));

import { useSettingsStore } from './settingsStore';

describe('settings store acceptance', () => {
  const original = AppSettingsSchema.parse({ keybindings: { newTask: 'F8' } });

  beforeEach(async () => {
    vi.resetAllMocks();
    client.getSettings.mockResolvedValue({ settings: original });
    await useSettingsStore.getState().loadSettings();
  });

  it('only acknowledges an exact guardrails receipt and retains actual confirmed authority on weak 200', async () => {
    const first = { guardrails: { maxAutoFixRounds: 4 } };
    client.updateSettings.mockResolvedValueOnce({ settings: original });
    await expect(useSettingsStore.getState().patchSettings(first)).resolves.toBe(false);
    expect(useSettingsStore.getState().confirmedGuardrails).toEqual(original.guardrails);
    const pattern = 'qa-fixture-non-executable-marker';
    const second = { guardrails: { blockedCommandPatterns: [...original.guardrails.blockedCommandPatterns, pattern] } };
    client.updateSettings.mockResolvedValueOnce({ settings: original });
    await expect(useSettingsStore.getState().patchSettings(second)).resolves.toBe(false);
    expect(useSettingsStore.getState().confirmedGuardrails).toEqual(original.guardrails);
    const accepted = applySettingsPatch(original, second);
    client.updateSettings.mockResolvedValueOnce({ settings: accepted });
    await expect(useSettingsStore.getState().patchSettings(second)).resolves.toBe(true);
    expect(useSettingsStore.getState().confirmedGuardrails).toEqual(accepted.guardrails);
  });

  it('refreshes the last confirmed guardrail values on an explicit settings reset', async () => {
    const patch = { guardrails: { maxAutoFixRounds: 6 } };
    client.updateSettings.mockResolvedValueOnce({ settings: applySettingsPatch(original, patch) });
    await expect(useSettingsStore.getState().patchSettings(patch)).resolves.toBe(true);
    expect(useSettingsStore.getState().confirmedGuardrails?.maxAutoFixRounds).toBe(6);
    client.resetSettings.mockResolvedValueOnce({ settings: original });
    await useSettingsStore.getState().resetSettings();
    expect(useSettingsStore.getState().confirmedGuardrails).toEqual(original.guardrails);
  });

  it('never promotes a partial guardrail response to confirmed authority and separates optimistic writes', async () => {
    let finish!: (settings: unknown) => void;
    client.updateSettings.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = useSettingsStore.getState().patchSettings({ guardrails: { maxAutoFixRounds: 6 } });
    expect(useSettingsStore.getState().settings?.guardrails.maxAutoFixRounds).toBe(6);
    expect(useSettingsStore.getState().confirmedGuardrails?.maxAutoFixRounds).toBe(3);
    await Promise.resolve();
    finish({ settings: { ...original, guardrails: { maxAutoFixRounds: 6 } } });
    await expect(pending).resolves.toBe(false);
    expect(useSettingsStore.getState().confirmedGuardrails).toEqual(original.guardrails);
    expect(useSettingsStore.getState().settings).toEqual(original);
  });

  it('does not report a rejected keymap write as saved or keep its shortcuts active', async () => {
    client.updateSettings.mockRejectedValue(new Error('settings rejected'));
    const patch = { ...original.keymap, presetId: 'vscode' as const };
    const pending = useSettingsStore.getState().patchSettings({ keymap: patch });
    expect(useSettingsStore.getState().settings?.keymap.presetId).toBe('vscode');
    await expect(pending).resolves.toBe(false);
    expect(useSettingsStore.getState()).toMatchObject({ settings: original, syncStatus: 'error' });
  });

  it('writes requests in order and returns a result for each caller', async () => {
    let finish: () => void = () => {};
    const accepted = { keybindings: { newTask: 'F9' } };
    client.updateSettings.mockImplementationOnce((delta: UpdateSettingsRequest) => new Promise(resolve => {
      finish = () => resolve({ settings: applySettingsPatch(original, delta) });
    })).mockRejectedValueOnce(new Error('settings rejected'));
    const first = useSettingsStore.getState().patchSettings(accepted);
    const second = useSettingsStore.getState().patchSettings({ keybindings: { newTask: 'F10' } });
    await Promise.resolve();
    expect(client.updateSettings).toHaveBeenCalledExactlyOnceWith(accepted);
    finish();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(false);
    expect(useSettingsStore.getState().settings?.keybindings).toEqual(accepted.keybindings);
  });
  it('acknowledges only the requested role leaves and rejects a weak successful receipt', async () => {
    const authority = AppSettingsSchema.parse({ roleModels: { defaultModel: 'removed/model', assistant: 'other/model' } });
    client.getSettings.mockResolvedValueOnce({ settings: authority });
    await useSettingsStore.getState().loadSettings();
    client.updateSettings.mockResolvedValueOnce({ settings: authority });
    await expect(useSettingsStore.getState().patchSettings({ roleModels: { defaultModel: '' } })).resolves.toBe(false);
    expect(useSettingsStore.getState()).toMatchObject({ settings: authority, syncStatus: 'error' });
    const cleared = applySettingsPatch(authority, { roleModels: { defaultModel: '' } });
    client.updateSettings.mockResolvedValueOnce({ settings: cleared });
    await expect(useSettingsStore.getState().patchSettings({ roleModels: { defaultModel: '' } })).resolves.toBe(true);
    expect(useSettingsStore.getState().settings?.roleModels).toMatchObject({ defaultModel: '', assistant: 'other/model' });
  });

  it('does not substitute confirmed autopilot for a rejected plan-first choice', async () => {
    client.updateSettings.mockRejectedValueOnce(new Error('settings rejected'));
    const patch = { canvas: { executionMode: 'plan_first' as const } };
    const pending = useSettingsStore.getState().patchSettings(patch);
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'saving', value: 'plan_first' });
    await expect(pending).resolves.toBe(false);
    expect(useSettingsStore.getState().settings?.canvas.executionMode).toBe('autopilot');
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'failed', value: 'plan_first' });
    client.updateSettings.mockResolvedValueOnce({ settings: applySettingsPatch(original, { locale: 'zh-CN' }) });
    await useSettingsStore.getState().patchSettings({ locale: 'zh-CN' });
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'failed', value: 'plan_first' });
    client.updateSettings.mockResolvedValueOnce({ settings: applySettingsPatch(original, patch) });
    await expect(useSettingsStore.getState().patchSettings(patch)).resolves.toBe(true);
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'ready', value: 'plan_first' });
  });

  it('keeps a newer mode intention while its older request settles', async () => {
    let rejectOld: (err: Error) => void = () => {};
    let finish: (result: unknown) => void = () => {};
    client.updateSettings.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }))
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = useSettingsStore.getState().patchSettings({ canvas: { executionMode: 'plan_first' } });
    const second = useSettingsStore.getState().patchSettings({ canvas: { executionMode: 'autopilot' } });
    await Promise.resolve();
    rejectOld(new Error('503'));
    await expect(first).resolves.toBe(false);
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'saving', value: 'autopilot' });
    finish({ settings: original });
    await expect(second).resolves.toBe(true);
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'ready', value: 'autopilot' });
  });

  it('represents initial unavailability and shares one explicit retry read', async () => {
    useSettingsStore.setState({ settings: null, executionMode: { phase: 'unknown' }, readStatus: 'idle' });
    client.getSettings.mockRejectedValueOnce(new Error('503'));
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState()).toMatchObject({ executionMode: { phase: 'read-error' }, readStatus: 'error' });
    const actual = applySettingsPatch(original, { canvas: { executionMode: 'plan_first' } });
    client.getSettings.mockResolvedValueOnce({ settings: actual });
    const retry = useSettingsStore.getState().loadSettings();
    const concurrent = useSettingsStore.getState().loadSettings();
    expect(retry).toBe(concurrent);
    await retry;
    expect(useSettingsStore.getState()).toMatchObject({ executionMode: { phase: 'ready', value: 'plan_first' }, readStatus: 'loaded' });
    expect(client.getSettings).toHaveBeenCalledTimes(3);
  });

  it('does not treat a mismatched successful response as receipt of a mode selection', async () => {
    client.updateSettings.mockResolvedValueOnce({ settings: original });
    await expect(useSettingsStore.getState().patchSettings({ canvas: { executionMode: 'plan_first' } })).resolves.toBe(false);
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'failed', value: 'plan_first' });
  });

  it('reset receipts cannot override a newer mode change queued behind them', async () => {
    let finish: (result: unknown) => void = () => {};
    client.resetSettings.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const reset = useSettingsStore.getState().resetSettings();
    const patch = { canvas: { executionMode: 'plan_first' as const } };
    client.updateSettings.mockResolvedValueOnce({ settings: applySettingsPatch(original, patch) });
    const selected = useSettingsStore.getState().patchSettings(patch);
    await Promise.resolve();
    finish({ settings: original });
    await reset;
    expect(useSettingsStore.getState().executionMode).not.toEqual({ phase: 'ready', value: 'autopilot' });
    await expect(selected).resolves.toBe(true);
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'ready', value: 'plan_first' });
  });

});
