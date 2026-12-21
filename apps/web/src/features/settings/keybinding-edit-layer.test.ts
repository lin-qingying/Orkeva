import { describe, expect, it } from 'vitest';
import { KeymapSettingsSchema, type KeymapBinding, type KeymapPatch } from '@orkeva/shared';
import { resolveKeymap } from '../../subsystems/keybindings/keymap';
import { commandDetailTarget } from './KeybindingTree';
import { removeKeybinding, resolveKeybindingEditLayer } from './keybinding-edit-layer';

const alternate: KeymapBinding = { id: 'redoCanvas.alternate', commandId: 'redoCanvas', scope: 'canvas', combo: 'Ctrl+Y' };
const local: KeymapBinding = { id: 'binding.local', commandId: 'redoCanvas', scope: 'canvas', combo: 'Ctrl+U' };
const row = (binding: KeymapBinding) => ({ binding, title: 'Redo canvas', category: 'canvas', source: 'user', registered: true, editable: true });

describe('disabled alternative metadata and editing layers', () => {
  it('retains disabled platform alternatives in grouped binding details, without showing a live keycap', () => {
    const platformPatches: KeymapPatch[] = [{ op: 'bind', binding: alternate }];
    const settings = KeymapSettingsSchema.parse({ version: 1, user: [{ op: 'disable', id: alternate.id }] });
    const input = { settings, platformPatches, platform: 'windows' as const };
    const effective = resolveKeymap(input).filter(binding => binding.commandId === alternate.commandId);
    expect(effective.some(binding => binding.id === alternate.id)).toBe(false);

    const probe = resolveKeybindingEditLayer(input, 'user');
    const recovered = probe.baseBindings.find(binding => binding.id === alternate.id);
    expect(recovered?.combo).toBe('Ctrl+Y');
    expect(probe.inheritedIds.has(alternate.id)).toBe(true);
    const disabled = row({ ...recovered!, combo: '' });
    const command = { id: alternate.commandId, title: 'Redo canvas', rows: [...effective.map(row), disabled], matchedBindingIds: [] };
    expect(commandDetailTarget(command, id => id === alternate.id)).toEqual({ commandId: alternate.commandId });
    expect(commandDetailTarget(command, () => false)).toEqual({ rowId: alternate.commandId });
  });

  it('removes a local-only patch but masks an inherited profile binding in workspace', () => {
    const patch: KeymapPatch = { op: 'bind', binding: local };
    const settings = KeymapSettingsSchema.parse({
      version: 1, activeProfileId: 'profile',
      profiles: [{ id: 'profile', name: 'Work notes', patches: [patch] }],
    });
    const input = { settings, platform: 'windows' as const };
    const profile = resolveKeybindingEditLayer(input, 'profile');
    const workspace = resolveKeybindingEditLayer(input, 'workspace');
    expect(removeKeybinding([patch], local.id, profile.inheritedIds)).toEqual([]);
    expect(removeKeybinding([], local.id, workspace.inheritedIds)).toEqual([{ op: 'disable', id: local.id }]);
  });
});
