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
});
