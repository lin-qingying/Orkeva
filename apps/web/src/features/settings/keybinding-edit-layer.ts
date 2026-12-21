import type { KeymapPatch, KeymapSettings } from '@orkeva/shared';
import { resolveKeymap, resetKeymapPatch, upsertKeymapPatch, type ResolveKeymapInput } from '../../subsystems/keybindings/keymap';
import type { Layer } from './keybinding-settings-model';

export function resolveKeybindingEditLayer(input: ResolveKeymapInput & { settings: KeymapSettings }, layer: Layer) {
  const { settings, temporaryPatches: _temporaryPatches, ...lower } = input;
  const withoutProfilePatches = settings.profiles.map(profile => ({ ...profile, patches: [] }));
  // The active profile still selects the preset, even when probing beneath its own edits.
  const base = { ...settings, user: [], profiles: withoutProfilePatches, workspaces: [] };
  // A disabled rule cannot contribute a visible keycap, but its base definition can still
  // be the source of the command, scope and last inherited key shown in Binding details.
  const baseBindings = resolveKeymap({
    ...lower, settings: base, legacy: undefined,
    platformPatches: input.platformPatches?.filter(patch => patch.op === 'bind'),
    pluginPatches: input.pluginPatches?.filter(patch => patch.op === 'bind'),
  });
  const inherited = resolveKeymap({
    ...lower, settings: {
      ...base,
      user: layer === 'user' ? [] : settings.user,
      profiles: layer === 'workspace' ? settings.profiles : withoutProfilePatches,
    },
  });
  const inheritedIds = new Set(inherited.filter(binding => binding.combo).map(binding => binding.id));
  return { baseBindings, inheritedIds };
}

export function removeKeybinding(patches: readonly KeymapPatch[], id: string, inheritedIds: ReadonlySet<string>): KeymapPatch[] {
  return inheritedIds.has(id) ? upsertKeymapPatch(patches, { op: 'disable', id }) : resetKeymapPatch(patches, id);
}
