import { AppSettingsSchema, applySettingsPatch, type KeymapPatch } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import {
  EMPTY_KEYMAP, exportKeymap, importKeymap, MAX_KEYMAP_IMPORT_BYTES, resolveKeymap, resolveKeymapDefinitions,
  editBindingCombo, bindingComboForPlatform, resetKeymapPatch, upsertKeymapPatch,
} from './keymap';

const binding = (combo: string, id = 'toggleSidebar'): KeymapPatch => ({
  op: 'bind', binding: { id, commandId: id, combo, scope: 'global' },
});

describe('layered keymap', () => {
  it('layers platform, preset, legacy, user, profile, workspace, and temporary shortcuts', () => {
    const settings = {
      ...EMPTY_KEYMAP,
      activeProfileId: 'work',
      user: [binding('F8')],
      profiles: [{ id: 'work', name: 'Work', presetId: 'vscode' as const, patches: [binding('F9')] }],
      workspaces: [{ workspaceId: 'other', patches: [binding('F10')] }],
    };
    const effective = (options: Partial<Parameters<typeof resolveKeymap>[0]> = {}) =>
      resolveKeymap({
        settings, platform: 'windows', legacy: { toggleAssistant: 'F7' },
        platformPatches: [binding('F6', 'newTask')], pluginPatches: [binding('F4', 'plugin.sample')],
        ...options,
      });
    const source = (result: ReturnType<typeof effective>, id: string) => result.find((item) => item.id === id);
    expect(source(effective(), 'toggleSidebar')).toMatchObject({ combo: 'F9', source: 'profile' });
    expect(source(effective(), 'searchEverywhere')).toMatchObject({ combo: 'Mod+Shift+P', source: 'preset' });
    expect(source(effective(), 'toggleAssistant')).toMatchObject({ combo: 'F7', source: 'legacy' });
    expect(source(effective(), 'plugin.sample')).toMatchObject({ combo: 'F4', source: 'plugin' });
    expect(source(effective({ workspaceId: 'other' }), 'toggleSidebar')).toMatchObject({ combo: 'F10', source: 'workspace' });
    expect(source(effective({
      workspaceId: 'other', temporaryPatches: [{ op: 'disable', id: 'toggleSidebar' }],
    }), 'toggleSidebar')).toBeUndefined();
  });

  it('retains inherited values when resetting a layer and resolves platform alternatives', () => {
    const patches = upsertKeymapPatch([binding('F7')], { op: 'disable', id: 'toggleSidebar' });
    expect(patches).toEqual([{ op: 'disable', id: 'toggleSidebar' }]);
    const alternate: KeymapPatch = {
      op: 'bind', binding: { id: 'alternate', commandId: 'toggleSidebar', scope: 'global', combo: 'F7', platformCombos: { mac: 'F8' } },
    };
    const resolved = resolveKeymap({
      settings: { ...EMPTY_KEYMAP, user: resetKeymapPatch(patches, 'toggleSidebar') },
      legacy: { toggleSidebar: 'F6' }, platform: 'mac', platformPatches: [alternate],
    });
    expect(resolved.find((item) => item.id === 'toggleSidebar')?.combo).toBe('F6');
    expect(resolved.find((item) => item.id === 'alternate')?.combo).toBe('F8');
  });

  it('separates a winning definition from its active platform gesture and edits only that slot', () => {
    const imported = importKeymap(JSON.stringify({
      format: 'orkeva-keybindings', version: 2, keybindings: {}, keymap: { version: 1, user: [
        { op: 'bind', binding: { id: 'toggleSidebar', commandId: 'toggleSidebar', scope: 'global', combo: 'F15',
          platformCombos: { windows: 'F16', mac: 'F17' } } },
        { op: 'bind', binding: { id: 'toggleAssistant', commandId: 'toggleAssistant', scope: 'global', combo: 'F19',
          platformCombos: { windows: '', mac: 'F20' } } },
        { op: 'bind', binding: { id: 'newTask', commandId: 'newTask', scope: 'global', combo: '',
          platformCombos: { windows: 'F21' } } },
      ] },
    }));
    const initial = applySettingsPatch(AppSettingsSchema.parse({}), imported);
    const input = { settings: initial.keymap, platform: 'windows' as const };
    const byId = (id: string) => resolveKeymapDefinitions(input).find(binding => binding.id === id)!;
    expect(byId('toggleSidebar').combo).toBe('F15');
    expect(resolveKeymap(input).find(binding => binding.id === 'toggleSidebar')?.combo).toBe('F16');
    for (const id of ['toggleSidebar', 'toggleAssistant', 'newTask']) {
      const definition = byId(id);
      const { source: _source, sourceRank: _sourceRank, ...binding } = definition;
      const unchanged = editBindingCombo(binding, 'windows', bindingComboForPlatform(binding, 'windows'));
      expect(unchanged).toEqual(binding);
      const changed = editBindingCombo(binding, 'windows', 'F24');
      expect(changed.combo).toBe(binding.combo);
      expect(bindingComboForPlatform(changed, 'mac')).toBe(bindingComboForPlatform(binding, 'mac'));
      expect(bindingComboForPlatform(changed, 'linux')).toBe(bindingComboForPlatform(binding, 'linux'));
      expect(bindingComboForPlatform(changed, 'windows')).toBe('F24');
    }
    expect(resolveKeymap(input).find(binding => binding.id === 'toggleAssistant')?.combo).toBe('');
    expect(resolveKeymap({ ...input, platform: 'linux' }).find(binding => binding.id === 'newTask')?.combo).toBe('');
    expect(applySettingsPatch(AppSettingsSchema.parse({}), importKeymap(exportKeymap(initial)))).toEqual(initial);
    const shared = byId('toggleSidebar');
    expect(editBindingCombo(shared, 'linux', 'F22')).toMatchObject({ combo: 'F22', platformCombos: shared.platformCombos });
    expect(() => importKeymap(JSON.stringify({
      format: 'orkeva-keybindings', version: 2, keybindings: {}, keymap: { version: 1, user: [
        { op: 'bind', binding: { id: 'empty', commandId: 'toggleSidebar', scope: 'global', combo: '', platformCombos: { windows: '' } } },
      ] },
    }))).toThrow();
  });

  it('preserves old preferences and round trips the new format and saved macro', () => {
    const prior = AppSettingsSchema.parse({ keybindings: { newTask: 'F3' } });
    expect(prior.keymap).toEqual(EMPTY_KEYMAP);
    const patch = importKeymap(JSON.stringify({
      format: 'orkeva-keybindings', version: 1, keybindings: { toggleSidebar: '' }, keybindingTapIntervalMs: 900,
    }));
    const imported = applySettingsPatch(prior, patch);
    expect(imported.keybindings).toEqual({ toggleSidebar: '' });
    expect(imported.keybindingTapIntervalMs).toBe(900);
    const changed = AppSettingsSchema.parse({
      ...imported,
      keymap: {
        version: 1,
        user: [binding('F8')],
        macros: [{ id: 'workflow', name: 'Workflow', steps: [{ id: 'newTask', args: { count: 1 }, when: 'canvasFocus' }] }],
      },
    });
    expect(applySettingsPatch(prior, importKeymap(exportKeymap(changed)))).toEqual(changed);
  });

  it('rejects malformed gestures, duplicate layers, prototype keys, and oversized input before writing', () => {
    const modern = (user: unknown, macros?: unknown) => JSON.stringify({
      format: 'orkeva-keybindings', version: 2, keybindings: {}, keymap: { version: 1, user, macros },
    });
    expect(() => importKeymap(modern([binding('Seq:F8>>>>F9')]))).toThrow();
    expect(() => importKeymap(modern([binding('F8'), binding('F9')]))).toThrow();
    expect(() => importKeymap(modern([], [{ id: 'nested', name: 'Nested', steps: [{ id: 'shortcut.runMacro' }] }]))).toThrow();
    expect(() => importKeymap('{"__proto__":{"polluted":true}}')).toThrow('Unsafe');
    expect(() => importKeymap('x'.repeat(MAX_KEYMAP_IMPORT_BYTES + 1))).toThrow('too large');
    expect(() => importKeymap(modern([{ ...binding('F8'), unsafe: 'unknown field' }]))).toThrow();
  });
});
