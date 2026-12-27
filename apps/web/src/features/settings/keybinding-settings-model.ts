import type { KeymapBinding, KeymapPatch, KeymapSettings } from '@orkeva/shared';
import { gestureConflictKind, type GestureConflictKind } from '../../subsystems/keybindings/gesture-expression';
import { isMacPlatform } from '../../subsystems/keybindings/registry';
import { workbenchBindingsMaySharePickerScope } from '../../subsystems/keybindings/workbench-scope';
import { compileWhen, whenOverlap } from '../../subsystems/keybindings/context';

export type Layer = 'user' | 'profile' | 'workspace';
export function readLayer(map: KeymapSettings, layer: Layer, workspaceId: string | null): KeymapPatch[] {
  if (layer === 'user') return map.user;
  return layer === 'profile' ? map.profiles.find(p => p.id === map.activeProfileId)?.patches ?? []
    : map.workspaces.find(w => w.workspaceId === workspaceId)?.patches ?? [];
}
export function writeLayer(map: KeymapSettings, layer: Layer, workspaceId: string | null, patches: KeymapPatch[]): KeymapSettings {
  if (layer === 'user') return { ...map, user: patches };
  if (layer === 'profile') {
    if (!map.profiles.some(p => p.id === map.activeProfileId)) throw new Error('No active profile');
    return { ...map, profiles: map.profiles.map(p => p.id === map.activeProfileId ? { ...p, patches } : p) };
  }
  if (!workspaceId) throw new Error('No active workspace');
  const present = map.workspaces.some(w => w.workspaceId === workspaceId);
  return { ...map, workspaces: present
    ? map.workspaces.flatMap(w => w.workspaceId !== workspaceId ? [w] : patches.length ? [{ ...w, patches }] : [])
    : patches.length ? [...map.workspaces, { workspaceId, patches }] : map.workspaces };
}
export function belongsTo(p: KeymapPatch, id: string): boolean {
  return (p.op === 'bind' ? p.binding.id : p.id) === id;
}
export function validCondition(source: string): boolean {
  try { compileWhen(source); return true; } catch { return false; }
}
export function matchesSearch(query: string, fields: readonly (string | undefined)[]): boolean {
  const tokens = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const text = fields.filter(Boolean).join(' ').toLowerCase();
  return tokens.every(token => text.includes(token));
}
export interface Overlap { id: string; type: GestureConflictKind | 'conditional' }

const outsideSettings = new Set(['global', 'window', 'application', 'canvas', 'workspace', 'component', 'assistant', 'terminal']);

export function bindingOverlaps(proposed: KeymapBinding, all: readonly KeymapBinding[]): Overlap[] {
  const platform = isMacPlatform() ? 'mac' : 'other';
  return all.flatMap(other => {
    if (other.id === proposed.id || !other.combo || !workbenchBindingsMaySharePickerScope(proposed, other)) return [];
    if (other.scope === 'settings' && outsideSettings.has(proposed.scope) ||
      proposed.scope === 'settings' && outsideSettings.has(other.scope)) return [];
    const kind = gestureConflictKind(proposed.combo, other.combo, platform);
    if (!kind) return [];
    let overlap: ReturnType<typeof whenOverlap>;
    try { overlap = whenOverlap(proposed.when, other.when); } catch { return []; }
    if (overlap === 'disjoint') return [];
    const type = kind !== 'exact' ? kind : overlap === 'unknown' || proposed.when !== other.when ||
      other.scope !== proposed.scope ? 'conditional' : 'exact';
    return [{ id: other.id, type }];
  });
}
