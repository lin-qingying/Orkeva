import { isDefinitelySystemReserved, selectShortcutBindings } from './candidate-selection';
import { filePickerNativeGesture } from './file-picker-native-input';
import { FILE_PICKER_SCOPE, isFilePickerShortcut } from './file-picker-shortcut-definitions';
import { gestureConflictKind, isGestureModifier, parseGestureExpression, type GestureExpression } from './gesture-expression';
import { shortcutTokenCoverage, type ShortcutEventKey, type ShortcutTokenCoverage } from './input-engine';
import { getHeldShortcutMatch } from './reveal';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';

type Platform = 'mac' | 'other';
type GestureShape = { family: string; steps: readonly (readonly { token: string; coverage: ShortcutTokenCoverage }[])[] };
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
    .map((step, index) => step.flatMap((token, i) => index === 0 && initialMatches?.includes(i)
      ? [] : [{ token, coverage: shortcutTokenCoverage(token, platform === 'mac') }]));
  const phase = parsed.kind === 'tap' ? 'tap:' + parsed.count : parsed.kind === 'hold' ? 'hold:' + parsed.ms : parsed.kind;
  return { family: phase + ':' + JSON.stringify(steps.map(step => step.map(({ coverage }) => coverage.family).sort())), steps };
}

function fullyCovered(broad: GestureShape, narrow: GestureShape) {
  return narrow.steps.every((step, stroke) => {
    const other = broad.steps[stroke]!;
    function assign(index: number, used: number): boolean {
      return index === step.length || other.some((token, j) => {
        const bit = 1 << j;
        return !(used & bit) && step[index]!.coverage.aliases.has(token.token) && assign(index + 1, used | bit);
      });
    }
    return assign(0, 0);
  });
}

type Projection = {
  binding: EffectiveKeybinding;
  rank: number;
  gesture: GestureExpression;
  shape: GestureShape;
};
function project(binding: EffectiveKeybinding, rank: number, platform: Platform, matched?: readonly number[]): Projection | undefined {
  const gesture = parseGestureExpression(binding.combo);
  const projected = shape(binding.combo, platform, matched);
  return gesture && projected ? { binding, rank, gesture, shape: projected } : undefined;
}
function firstChord(gesture: GestureExpression) {
  return gesture.kind === 'sequence' ? gesture.steps[0]!.canonical :
    gesture.kind === 'tap' ? gesture.token : gesture.chord.canonical;
}
function coversFirstChord(broad: Projection, narrow: Projection): boolean {
  return broad.shape.steps[0]!.length === narrow.shape.steps[0]!.length &&
    fullyCovered({ ...broad.shape, steps: [broad.shape.steps[0]!] }, { ...narrow.shape, steps: [narrow.shape.steps[0]!] });
}
function hasPossibleSequencePeer(candidate: Projection, peers: readonly Projection[], platform: Platform) {
  return peers.some(peer => peer.gesture.kind === 'sequence' &&
    gestureConflictKind(firstChord(peer.gesture), firstChord(candidate.gesture), platform) !== null);
}
function mixedModifierChord(gesture: GestureExpression) {
  return 'chord' in gesture && gesture.chord.tokens.some(isGestureModifier) &&
    gesture.chord.tokens.some(token => !isGestureModifier(token));
}

/**
 * Mirror the engine's phase arbitration, but prove total shadowing by
 * directional coverage rather than guessing a layout or hiding a partially
 * reachable command. Hold anchors ordinary bases (or all members of an
 * all-modifier chord); a down chord may still complete with a modifier last.
 */
function phaseShadowed(candidate: Projection, peers: readonly Projection[], platform: Platform, completedBaseLast = false): boolean {
  if (candidate.gesture.kind === 'hold') {
    return peers.some(peer => peer !== candidate &&
      (peer.gesture.kind === 'sequence' ||
        peer.rank < candidate.rank && (peer.gesture.kind === 'down' || peer.gesture.kind === 'hold')) && coversFirstChord(peer, candidate));
  }
  if (candidate.gesture.kind !== 'down') return false;
  return peers.some(peer => peer.rank < candidate.rank && peer.gesture.kind === 'hold' &&
    coversFirstChord(peer, candidate) &&
    // A modifier can still complete a mixed chord for the direct binding.
    // If modifiers are already held and only bases remain, this specific
    // held-key projection no longer has that alternative.
    (!mixedModifierChord(peer.gesture) ||
      candidate.shape.steps[0]!.length > 0 && peer.shape.steps[0]!.every(({ token }) => !isGestureModifier(token)) ||
      completedBaseLast && peer.shape.steps[0]!.length === 0)) && !hasPossibleSequencePeer(candidate, peers, platform);
}

export type ShortcutQualification = 'order' | 'release' | 'modifierLast' | 'baseLast' | 'phase';
const byQualification = new WeakMap<DisplayIndex, ReadonlyMap<string, readonly ShortcutQualification[]>>();
export function shortcutQualifications(index: DisplayIndex, binding: EffectiveKeybinding) {
  return byQualification.get(index)?.get(binding.id) ?? [];
}
function registerQualifications(index: DisplayIndex, ranked: Candidates, platform: Platform) {
  const projections = ranked.flatMap((binding, rank) => {
    const candidate = project(binding, rank, platform);
    return candidate ? [candidate] : [];
  });
  const qualifications = new Map<string, readonly ShortcutQualification[]>();
  for (const candidate of projections) {
    const notes = new Set<ShortcutQualification>();
    const gesture = candidate.gesture;
    if (gesture.kind === 'hold' && mixedModifierChord(gesture)) notes.add('baseLast');
    for (const peer of projections) {
      if (peer === candidate) continue;
      const possibleOrder = gesture.kind === 'down' && peer.gesture.kind === 'down' &&
        gesture.chord.tokens.length > peer.gesture.chord.tokens.length;
      const possibleRelease = gesture.kind === 'up' && peer.gesture.kind === 'sequence';
      const possiblePhase = (gesture.kind === 'down' && peer.gesture.kind === 'hold' && peer.rank < candidate.rank) ||
        gesture.kind === 'hold' && (peer.gesture.kind === 'sequence' ||
          peer.rank < candidate.rank && (peer.gesture.kind === 'down' || peer.gesture.kind === 'hold'));
      if (!possibleOrder && !possibleRelease && !possiblePhase) continue;
      const relation = gestureConflictKind(candidate.binding.combo, peer.binding.combo, platform);
      if (relation === 'order' && gesture.kind === 'down' && peer.gesture.kind === 'down' &&
          gesture.chord.tokens.length > peer.gesture.chord.tokens.length) notes.add('order');
      if (relation === 'release' && gesture.kind === 'up' && peer.gesture.kind === 'sequence') notes.add('release');
      if (relation === 'phase' && peer.rank < candidate.rank) {
        if (gesture.kind === 'down' && peer.gesture.kind === 'hold') {
          notes.add(mixedModifierChord(peer.gesture) && !hasPossibleSequencePeer(candidate, projections, platform)
            ? 'modifierLast' : 'phase');
        } else if (gesture.kind === 'hold' && (peer.gesture.kind === 'down' || peer.gesture.kind === 'hold')) notes.add('phase');
      }
      if (relation === 'phase' && gesture.kind === 'hold' && peer.gesture.kind === 'sequence') notes.add('phase');
    }
    if (notes.size) qualifications.set(candidate.binding.id, [...notes]);
  }
  byQualification.set(index, qualifications);
}

function displayable(binding: EffectiveKeybinding, platform: Platform) {
  const gesture = parseGestureExpression(binding.combo);
  if (!gesture || isDefinitelySystemReserved(binding.combo, platform) || (binding.scope === FILE_PICKER_SCOPE) !== isFilePickerShortcut(binding.commandId)) return false;
  // Globally native Tab doesn't reserve hint space even without an active frame.
  return binding.scope !== FILE_PICKER_SCOPE ||
    !filePickerNativeGesture(binding.combo, { typing: false, activation: false }, platform);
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
  const projections = active.flatMap((binding, rank) => {
    const candidate = displayable(binding, platform) ? project(binding, rank, platform) : undefined;
    return candidate ? [candidate] : [];
  });
  const seen = new Map<string, GestureShape[]>();
  return projections.filter(candidate => {
    if (phaseShadowed(candidate, projections, platform)) return false;
    const gesture = candidate.shape;
    const peers = seen.get(gesture.family) ?? [];
    if (peers.some(prior => fullyCovered(prior, gesture))) return false;
    peers.push(gesture);
    seen.set(gesture.family, peers);
    return true;
  }).map(candidate => candidate.binding);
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
  registerQualifications(active, ranked, platform);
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
  const projections = ranked.flatMap((binding, rank) => {
    const matched = getHeldShortcutMatch(binding.combo, held);
    if (!matched) return [];
    const candidate = project(binding, rank, platform, matched);
    return candidate ? [{ ...candidate, matched }] : [];
  });
  for (const candidate of projections) {
    if (phaseShadowed(candidate, projections, platform, held.at(-1)?.modifier === null)) continue;
    const { binding, matched, shape: remainder } = candidate;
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
