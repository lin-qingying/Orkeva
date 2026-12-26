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

  it('preserves guardrail authority on a real preferences reset', async () => {
    const patch = { guardrails: { maxAutoFixRounds: 6 } };
    client.updateSettings.mockResolvedValueOnce({ settings: applySettingsPatch(original, patch) });
    await expect(useSettingsStore.getState().patchSettings(patch)).resolves.toBe(true);
    expect(useSettingsStore.getState().confirmedGuardrails?.maxAutoFixRounds).toBe(6);
    const resetAuthority = { ...applySettingsPatch(original, patch), keybindings: {} };
    client.resetSettings.mockResolvedValueOnce({ settings: resetAuthority });
    await useSettingsStore.getState().resetSettings();
    expect(useSettingsStore.getState().confirmedGuardrails).toEqual(resetAuthority.guardrails);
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
    const pending = useSettingsStore.getState().patchSettingsIntent(() => ({ keymap: patch }));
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
    const first = useSettingsStore.getState().patchSettingsIntent(() => accepted);
    const second = useSettingsStore.getState().patchSettingsIntent(() => ({ keybindings: { newTask: 'F10' } }));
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
    finish({ settings: { ...original, keybindings: {} } });
    await reset;
    expect(useSettingsStore.getState().executionMode).not.toEqual({ phase: 'ready', value: 'autopilot' });
    await expect(selected).resolves.toBe(true);
    expect(useSettingsStore.getState().executionMode).toEqual({ phase: 'ready', value: 'plan_first' });
  });

  it('rebases independent queued collection intentions after a rejection, including the visible optimistic projection', async () => {
    let reject!: (error: Error) => void;
    let accept!: (value: unknown) => void;
    client.updateSettings.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }))
      .mockImplementationOnce(() => new Promise(done => { accept = done; }));
    const append = (model: string) => useSettingsStore.getState().patchSettingsIntent(base => ({
      assistantRouting: { customModelPool: [...base.assistantRouting.customModelPool, model] },
    }));
    const a = append('fixture/a'), b = append('fixture/b');
    expect(useSettingsStore.getState().settings?.assistantRouting.customModelPool).toEqual(['fixture/a','fixture/b']);
    await Promise.resolve(); reject(Error('503'));
    expect(await a).toBe(false);
    await vi.waitFor(() => expect(client.updateSettings).toHaveBeenCalledTimes(2));
    expect(client.updateSettings.mock.calls[1]?.[0]).toEqual({assistantRouting:{customModelPool:['fixture/b']}});
    expect(useSettingsStore.getState()).toMatchObject({syncStatus:'saving',settings:{assistantRouting:{customModelPool:['fixture/b']}}});
    accept({settings:applySettingsPatch(original,{assistantRouting:{customModelPool:['fixture/b']}})});
    expect(await b).toBe(true);
    expect(useSettingsStore.getState().settings?.assistantRouting.customModelPool).toEqual(['fixture/b']);
  });

  it('uses valid differing authority to rebase, but never lets missing/defaulted receipt data contaminate confirmation', async () => {
    const a = {assistantRouting:{customModelPool:['fixture/a']}};
    const actual = applySettingsPatch(original,{assistantRouting:{customModelPool:['fixture/server']}});
    client.updateSettings.mockResolvedValueOnce({settings:actual});
    expect(await useSettingsStore.getState().patchSettingsIntent(() => a)).toBe(false);
    expect(useSettingsStore.getState().settings).toEqual(actual);
    // Omitting the requested array would otherwise default it to [].
    const weak = {...actual,assistantRouting:{allowAutoModelSelection:false,modelPoolScope:'all_enabled_providers'}};
    client.updateSettings.mockResolvedValueOnce({settings:weak});
    const cleared = useSettingsStore.getState().patchSettingsIntent(()=>({assistantRouting:{customModelPool:[]}}));
    const later = useSettingsStore.getState().patchSettingsIntent(base=>({assistantRouting:{customModelPool:[...base.assistantRouting.customModelPool,'fixture/b']}}));
    const expected = applySettingsPatch(actual,{assistantRouting:{customModelPool:['fixture/server','fixture/b']}});
    client.updateSettings.mockResolvedValueOnce({settings:expected});
    expect(await cleared).toBe(false);expect(await later).toBe(true);
    expect(client.updateSettings.mock.calls.at(-1)?.[0]).toEqual({assistantRouting:{customModelPool:['fixture/server','fixture/b']}});
    expect(useSettingsStore.getState().settings).toEqual(expected);
  });

  it('rejects an intent for an optimistic target that never became confirmed without dispatching it', async () => {
    let reject!: (error: Error)=>void;
    client.updateSettings.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail;}));
    const create = useSettingsStore.getState().patchSettingsIntent(base=>({keymap:{...base.keymap,profiles:[...base.keymap.profiles,{id:'new',name:'New',patches:[]}]}}));
    const edit = useSettingsStore.getState().patchSettingsIntent(base=>{
      if (!base.keymap.profiles.some(profile=>profile.id==='new')) return null;
      return {keymap:{...base.keymap,profiles:base.keymap.profiles.map(profile=>profile.id==='new'?{...profile,name:'Renamed'}:profile)}};
    });
    await Promise.resolve();reject(Error('503'));expect(await create).toBe(false);expect(await edit).toBe(false);
    expect(client.updateSettings).toHaveBeenCalledTimes(1);
    expect(useSettingsStore.getState().settings?.keymap.profiles).toEqual([]);
  });

  it('does not issue a duplicate replacement for a rebased, already confirmed no-op', async () => {
    const server = {id:'synthetic',name:'Synthetic',command:'never-execute',args:[],env:{TOKEN:'fixture'},enabled:true};
    const patch = {mcpServers:[server]};
    const accepted=applySettingsPatch(original,patch);
    client.updateSettings.mockResolvedValueOnce({settings:accepted});
    expect(await useSettingsStore.getState().patchSettingsIntent(()=>patch)).toBe(true);
    expect(await useSettingsStore.getState().patchSettingsIntent(()=>patch)).toBe(true);
    expect(client.updateSettings).toHaveBeenCalledTimes(1);
    // A missing env property is not an acknowledgement of the default {}.
    const requested={mcpServers:[{...server,env:{}}]};
    client.updateSettings.mockResolvedValueOnce({settings:{...accepted,mcpServers:[{id:server.id,name:server.name,command:server.command,args:[],enabled:true}]}});
    expect(await useSettingsStore.getState().patchSettingsIntent(()=>requested)).toBe(false);
    expect(useSettingsStore.getState().settings).toEqual(accepted);
  });

  it('does not replace a confirmed mutation base with defaults synthesized from an incomplete GET', async () => {
    client.getSettings.mockResolvedValueOnce({settings:{locale:'zh-CN'}});
    await useSettingsStore.getState().loadSettings();
    expect(useSettingsStore.getState()).toMatchObject({settings:original,readStatus:'error'});
    const expected=applySettingsPatch(original,{keybindings:{...original.keybindings,openSettings:'F9'}});
    client.updateSettings.mockResolvedValueOnce({settings:expected});
    expect(await useSettingsStore.getState().patchSettingsIntent(base=>({
      keybindings:{...base.keybindings,openSettings:'F9'},
    }))).toBe(true);
    expect(useSettingsStore.getState().settings?.keybindings).toEqual({newTask:'F8',openSettings:'F9'});
  });

});
