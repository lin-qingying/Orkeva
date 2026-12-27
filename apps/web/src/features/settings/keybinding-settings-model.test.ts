import { describe, expect, it } from 'vitest';
import type { KeymapSettings, KeymapBinding } from '@orkeva/shared';
import { bindingOverlaps, matchesSearch, readLayer, validCondition, writeLayer } from './keybinding-settings-model';

const base: KeymapSettings = { version: 1, user: [], profiles: [{ id: 'vim', name: 'Vim', patches: [] }], activeProfileId: 'vim', workspaces: [] };
const b = (id: string, combo: string, when?: string): KeymapBinding => ({ id, commandId: id, combo, scope: 'canvas', when });
describe('editable keymap layers', () => {
  it('round-trips profile and workspace edits without altering the user or other workspaces', () => {
    const p = [{ op: 'disable' as const, id: 'toggleAssistant' }];
    const profile = writeLayer(base, 'profile', 'w', p);
    const ws = writeLayer(profile, 'workspace', 'w', [{ op: 'bind', binding: b('test', 'Hold:500:Space') }]);
    expect(readLayer(ws, 'profile', 'w')).toEqual(p);
    expect(readLayer(ws, 'workspace', 'other')).toEqual([]);
    expect(readLayer(writeLayer(ws, 'workspace', 'w', []), 'workspace', 'w')).toEqual([]);
    expect(readLayer(ws, 'user', 'w')).toEqual([]); expect(base.profiles[0]!.patches).toHaveLength(0);
  });
  it('does not silently write to user when the chosen profile or workspace is unavailable', () => {
    expect(() => writeLayer(base, 'workspace', null, [])).toThrow(); expect(() => writeLayer({ ...base, activeProfileId: undefined }, 'profile', null, [])).toThrow();
  });
  it('searches using ID, category, condition, source and key combination together', () => {
    expect(matchesSearch('workspace ctrl+k', ['git.check', 'Git', 'when', 'Workspace', 'Ctrl+K'])).toBe(true);
    expect(matchesSearch('plugin save', ['save', 'User'])).toBe(false);
  });
  it('distinguishes exact and prefix overlap from shared starters and disjoint predicates', () => {
    const def = b('c', 'Seq:Mod+K>>C', 'edit');
    const found = bindingOverlaps(def, [b('same', 'Seq:Mod+K>>C', 'edit'), b('prefix', 'Mod+K'), b('sibling', 'Seq:Mod+K>>U', 'edit'), b('exclusive', 'Seq:Mod+K>>C', '!edit')]);
    expect(found).toEqual([{ id: 'same', type: 'exact' }, { id: 'prefix', type: 'prefix' }]);
    expect(validCondition('foo && (')).toBe(false);
  });
});

describe('exclusive picker input domain', () => {
  const picker = (id = 'filePicker.refresh', combo = 'F8', when?: string): KeymapBinding => ({
    id, commandId: id, combo, scope: 'file-picker', when,
  });
  it('does not report or replace a binding that cannot compete in the same input domain (both directions)', () => {
    const refresh = picker();
    for (const scope of ['global', 'window', 'application', 'canvas', 'settings', 'modal', 'workspace', 'editor', 'component', 'plugin.dynamic']) {
      const sidebar = { ...b('toggleSidebar', 'F8'), scope, allowWithModal: true, allowWhileTyping: true };
      expect(bindingOverlaps(sidebar, [refresh]), scope).toEqual([]);
      expect(bindingOverlaps(refresh, [sidebar]), scope).toEqual([]);
      expect(bindingOverlaps({ ...sidebar, combo: 'Seq:F8>>C' }, [refresh]), scope).toEqual([]);
      expect(bindingOverlaps({ ...sidebar, combo: 'Code:F8' }, [refresh]), scope).toEqual([]);
    }
  });
  it('still diagnoses genuine competing commands in the picker and normal workbench', () => {
    const refresh = picker();
    expect(bindingOverlaps(refresh, [picker('filePicker.confirm')])).toEqual([{ id: 'filePicker.confirm', type: 'exact' }]);
    expect(bindingOverlaps(refresh, [picker('filePicker.back', 'Seq:F8>>C')])).toEqual([{ id: 'filePicker.back', type: 'prefix' }]);
    expect(bindingOverlaps(picker('filePicker.refresh', 'F8', 'ready'), [picker('filePicker.confirm', 'F8', '!ready')])).toEqual([]);
    const canvas = { ...b('canvas', 'F8'), scope: 'canvas' };
    const global = { ...b('global', 'F8'), scope: 'global' };
    expect(bindingOverlaps(canvas, [global])).toEqual([{ id: 'global', type: 'conditional' }]);
    const custom = { ...b('custom', 'F8'), scope: 'plugin.dynamic' };
    expect(bindingOverlaps(canvas, [custom])).toEqual([{ id: 'custom', type: 'conditional' }]);
  });
});
