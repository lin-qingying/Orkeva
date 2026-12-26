import type { AppSettings, KeymapPatch, KeymapSettings } from '@orkeva/shared';
import type { SettingsIntent } from '../../stores/settings-transaction';
import { resolveKeymapDefinitions, type ResolveKeymapInput } from '../../subsystems/keybindings/keymap';
import { resolveKeybindingEditLayer } from './keybinding-edit-layer';
import { readLayer, writeLayer, type Layer } from './keybinding-settings-model';

export interface KeymapEditScope {
  layer: Layer;
  profileId: string | undefined;
  workspaceId: string | null;
  environment: Omit<ResolveKeymapInput, 'settings' | 'legacy' | 'workspaceId'>;
}

/** Capture layer and profile at invocation. A rejected earlier profile selection
 * cannot redirect a queued operation to the previously selected profile; a
 * later selection cannot affect which workspace ID receives an earlier write. */
export function keymapLayerIntent(scope: KeymapEditScope, edit: (
  current: KeymapPatch[],
  view: ReturnType<typeof resolveKeybindingEditLayer> & { definitions: ReturnType<typeof resolveKeymapDefinitions> },
  base: AppSettings,
) => KeymapPatch[] | null, legacyIds: readonly string[] | 'all' = []): SettingsIntent {
  return base => {
    const map: KeymapSettings = base.keymap;
    if (map.activeProfileId !== scope.profileId ||
        (scope.profileId !== undefined && !map.profiles.some(p => p.id === scope.profileId)) ||
        (scope.layer === 'profile' && !scope.profileId) ||
        (scope.layer === 'workspace' && !scope.workspaceId)) return null;
    const input = { ...scope.environment, settings: map, legacy: base.keybindings, workspaceId: scope.workspaceId ?? undefined };
    const next = edit(readLayer(map, scope.layer, scope.workspaceId),
      { ...resolveKeybindingEditLayer(input, scope.layer), definitions: resolveKeymapDefinitions(input) }, base);
    if (!next) return null;
    const keymap = writeLayer(map, scope.layer, scope.workspaceId, next);
    if (scope.layer !== 'user' || (legacyIds !== 'all' && !legacyIds.length)) return { keymap };
    const keybindings = { ...base.keybindings };
    for (const id of legacyIds === 'all' ? Object.keys(keybindings) : legacyIds) delete keybindings[id];
    return { keymap, keybindings };
  };
}
