import { isDefinitelySystemReserved, selectShortcutBindings } from './candidate-selection';
import { FILE_PICKER_SCOPE, isFilePickerShortcut } from './file-picker-shortcut-definitions';
import { isGestureModifier, parseGestureExpression } from './gesture-expression';
import type { ShortcutEventKey } from './input-engine';
import { getHeldShortcutMatch } from './reveal';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';

type Platform = 'mac' | 'other';
type GestureShape = { family: string; steps: readonly (readonly string[])[] };
type DisplayIndex = ReadonlyMap<string, readonly EffectiveKeybinding[]>;
export type ShortcutPresentation = {
  configured: DisplayIndex;
  active: DisplayIndex;
  discovery: DisplayIndex;
  ranked: Candidates;
};
type Candidates = readonly EffectiveKeybinding[];
export type ShortcutPresentationFrame = { context: WorkbenchShortcutContext; bindings: Candidates; catalog?: Candidates };

function shape(combo: string, platform: Platform, initialMatches?: readonly number[]): GestureShape | undefined {
  const parsed = parseGestureExpression(combo);
  if (!parsed) return undefined;
  const steps = (parsed.kind === 'sequence' ? parsed.steps.map(step => step.tokens) :
    parsed.kind === 'tap' ? [[parsed.token]] : [parsed.chord.tokens])
    .map((step, index) => (index === 0 && initialMatches ? step.filter((_, i) => !initialMatches.includes(i)) : step).map(token => token === 'Mod' ? platform === 'mac' ? 'Meta' : 'Ctrl' : token));
  const base = (token: string) => token
    .replace(/^Code:(Control|Shift|Alt|Meta)(Left|Right)$/, (_, key: string) => key === 'Control' ? 'Ctrl' : key)
    .replace(/^(Left|Right)(Ctrl|Shift|Alt|Meta)$/, '$2');
  const phase = parsed.kind === 'tap' ? 'tap:' + parsed.count : parsed.kind === 'hold' ? 'hold:' + parsed.ms : parsed.kind;
  return { family: phase + ':' + JSON.stringify(steps.map(step => step.map(base).sort())), steps };
}

function implies(narrow: string, broad: string) {
  if (narrow === broad) return true;
  const [, key, side] = /^Code:(Control|Shift|Alt|Meta)(Left|Right)$/.exec(narrow) ?? [];
  const named = key && side ? side + (key === 'Control' ? 'Ctrl' : key) : narrow;
  return named === broad || /^(Left|Right)(Ctrl|Shift|Alt|Meta)$/.test(named) && named.replace(/^(Left|Right)/, '') === broad;
}

function fullyCovered(broad: GestureShape, narrow: GestureShape) {
  return narrow.steps.every((step, stroke) => {
    const other = broad.steps[stroke]!;
    function assign(index: number, used: number): boolean {
      return index === step.length || other.some((token, j) => {
        const bit = 1 << j;
        return !(used & bit) && implies(step[index]!, token) && assign(index + 1, used | bit);
      });
    }
    return assign(0, 0);
  });
}

function displayable(binding: EffectiveKeybinding, platform: Platform) {
  const gesture = parseGestureExpression(binding.combo);
  if (!gesture || isDefinitelySystemReserved(binding.combo, platform) || (binding.scope === FILE_PICKER_SCOPE) !== isFilePickerShortcut(binding.commandId)) return false;
  if (binding.scope !== FILE_PICKER_SCOPE) return true;
  const gestureShape = shape(binding.combo, platform)!;
  // Keep Tab and Shift+Tab native even if an imported assignment lists them.
  return !gestureShape.steps.some(tokens => tokens.some(t => t === 'Tab' || t === 'Code:Tab') &&
    !tokens.some(t => isGestureModifier(t) && !/Shift/.test(t)));
}

function byCommand(bindings: Candidates): DisplayIndex {
  const index = new Map<string, EffectiveKeybinding[]>();
  for (const binding of bindings) {
    const group = index.get(binding.commandId) ?? [];
    group.push(binding);
    index.set(binding.commandId, group);
  }
  for (const [commandId, group] of index) {
    // Prefer the explicit primary binding only after proving it can win.
    group.sort((a, b) => Number(b.id === commandId) - Number(a.id === commandId) || b.sourceRank - a.sourceRank);
  }
  return index;
}

/** Filter only alternatives that cannot win for any input they recognize in this frame.
 * Do not mistake intersecting layout/side aliases or a sequence prefix for a total shadow. */
export function viableShortcutBindings(frame: ShortcutPresentationFrame,
  isEnabled: (binding: EffectiveKeybinding, context: WorkbenchShortcutContext) => boolean): Candidates {
  const platform = frame.context.values.platform === 'mac' ? 'mac' : 'other';
  const { active } = selectShortcutBindings(frame.bindings, frame.context, binding => isEnabled(binding, frame.context));
  const seen = new Map<string, GestureShape[]>();
  return active.filter(binding => {
    if (!displayable(binding, platform)) return false;
    const gesture = shape(binding.combo, platform)!;
    const peers = seen.get(gesture.family) ?? [];
    if (peers.some(prior => fullyCovered(prior, gesture))) return false;
    peers.push(gesture);
    seen.set(gesture.family, peers);
    return true;
  });
}

const byCatalog = new WeakMap<Candidates, Map<Platform, DisplayIndex>>();
export function configuredShortcutIndex(bindings: Candidates, platform: Platform): DisplayIndex {
  let cache = byCatalog.get(bindings);
  if (!cache) { cache = new Map(); byCatalog.set(bindings, cache); }
  const existing = cache.get(platform);
  if (existing) return existing;
  const index = byCommand(bindings.filter(binding => displayable(binding, platform)));
  cache.set(platform, index);
  return index;
}

export function shortcutPresentationIndex(frame: ShortcutPresentationFrame,
  isEnabled: (binding: EffectiveKeybinding, context: WorkbenchShortcutContext) => boolean,
  discovery?: DisplayIndex,
): ShortcutPresentation {
  const platform = frame.context.values.platform === 'mac' ? 'mac' : 'other';
  const configured = configuredShortcutIndex(frame.catalog ?? frame.bindings, platform);
  const ranked = viableShortcutBindings(frame, isEnabled);
  const active = byCommand(ranked);
  return { configured, active, discovery: discovery ?? active, ranked };
}


const emptyHeld = new Map<string, readonly { binding: EffectiveKeybinding; matched: readonly number[] }[]>();
let heldCache: {
  ranked: Candidates; held: readonly ShortcutEventKey[]; platform: Platform;
  result: ReadonlyMap<string, readonly { binding: EffectiveKeybinding; matched: readonly number[] }[]>;
} | undefined;

/** Narrow equivalent partial gestures with the actual pressed physical keys.
 * Example: a left-specific winner needn't hide a generic binding on Right Ctrl. */
export function projectHeldShortcutBindings(ranked: Candidates, held: readonly ShortcutEventKey[], platform: Platform) {
  if (!held.length) return emptyHeld;
  if (heldCache?.ranked === ranked && heldCache.held === held && heldCache.platform === platform) return heldCache.result;
  const groups = new Map<string, { binding: EffectiveKeybinding; matched: readonly number[] }[]>();
  const seen = new Map<string, GestureShape[]>();
  for (const binding of ranked) {
    const matched = getHeldShortcutMatch(binding.combo, held);
    if (!matched) continue;
    const remainder = shape(binding.combo, platform, matched)!;
    const peers = seen.get(remainder.family) ?? [];
    if (peers.some(prior => fullyCovered(prior, remainder))) continue;
    peers.push(remainder);
    seen.set(remainder.family, peers);
    const group = groups.get(binding.commandId) ?? [];
    group.push({ binding, matched });
    groups.set(binding.commandId, group);
  }
  heldCache = { ranked, held, platform, result: groups };
  return groups;
}
