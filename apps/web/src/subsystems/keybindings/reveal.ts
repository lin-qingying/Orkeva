import { useSyncExternalStore } from 'react';
import { isGestureModifier, parseGestureExpression } from './gesture-expression';
import { shortcutKeyEventId, shortcutKeyFromEvent, type ShortcutEventKey } from './input-engine';
import { isShortcutCaptureActive, isWorkbenchShortcutInputSuspended } from './recording';
import { isMacPlatform } from './registry';

/**
 * Normalizes a KeyboardEvent.key into a combo token comparable with registry combos.
 * Returns null for keys that should not participate in prefix matching.
 */
export function heldKeyToken(key: string, mac: boolean = isMacPlatform()): string | null {
  if (!key) return null;
  switch (key) {
    case 'Control':
      // Combos encode the primary modifier as "Mod"; the secondary Ctrl stays literal.
      return mac ? 'Control' : 'Mod';
    case 'Meta':
      return mac ? 'Mod' : 'Meta';
    case 'Shift':
    case 'Alt':
      return key;
    case 'OS':
      return 'Meta';
    default:
      return key === ' ' ? 'Space' : key.length === 1 ? key.toUpperCase() : key;
  }
}

const MODIFIER_ORDER = ['Mod', 'Shift', 'Alt'] as const;
const MODIFIER_TOKENS = new Set(['Mod', 'Shift', 'Alt', 'Control', 'Meta']);

export function isModifierToken(token: string): boolean {
  return MODIFIER_TOKENS.has(token);
}

export function hasBaseKey(tokens: readonly string[]): boolean {
  return tokens.some((token) => !MODIFIER_TOKENS.has(token));
}

/**
 * Reorders held tokens so modifiers come first in canonical combo order
 * (Mod, Shift, Alt), matching how combos are recorded and registered.
 * Non-modifier keys keep their press order so arbitrary prefixes ("1" then "2") work.
 */
export function canonicalizeHeld(tokens: readonly string[]): string[] {
  const modifiers = MODIFIER_ORDER.filter((m) => tokens.includes(m));
  const extras = tokens.filter((t) => !MODIFIER_TOKENS.has(t) || (t !== 'Mod' && t !== 'Shift' && t !== 'Alt'));
  return [...modifiers, ...extras];
}

/**
 * Returns how many held tokens prefix-match the combo, or -1 when the combo
 * is not covered by the currently held keys.
 */
export function getRevealProgress(
  combo: string,
  heldTokens: readonly string[],
): number {
  if (!combo || heldTokens.length === 0) return -1;
  const parts = combo.split('+');
  const held = canonicalizeHeld(heldTokens);
  if (held.length > parts.length) return -1;
  for (let i = 0; i < held.length; i++) {
    const part = parts[i];
    const token = held[i];
    if (part === undefined || token === undefined) return -1;
    if (part.toLowerCase() !== token.toLowerCase()) return -1;
  }
  return held.length;
}

/**
 * True when every key of the combo is currently held and nothing else is.
 */
export function comboMatchesHeldTokens(
  combo: string,
  heldTokens: readonly string[],
): boolean {
  if (!combo) return false;
  return getRevealProgress(combo, heldTokens) === combo.split('+').length;
}

/**
 * Physical keys that match the first stroke, represented by canonical token indices.
 * Modifiers form an unordered subset until a base key is held. At that point all
 * modifiers must be present and base keys must follow the canonical prefix order.
 */
export function getHeldShortcutMatch(combo: string, keys: readonly ShortcutEventKey[]): readonly number[] | null {
  if (!keys.length) return null;
  const gesture = parseGestureExpression(combo);
  if (!gesture) return null;
  const tokens = gesture.kind === 'tap' ? [gesture.token]
    : gesture.kind === 'sequence' ? gesture.steps[0]!.tokens : gesture.chord.tokens;
  if (keys.length > tokens.length) return null;

  const modifiers: number[] = [];
  const base: number[] = [];
  tokens.forEach((token, index) => (isGestureModifier(token) ? modifiers : base).push(index));
  const heldModifiers = keys.filter(key => key.modifier !== null);
  const heldBase = keys.filter(key => key.modifier === null);
  if (heldModifiers.length > modifiers.length || heldBase.length > base.length ||
      heldBase.length > 0 && heldModifiers.length !== modifiers.length ||
      !heldBase.every((key, index) => key.aliases.has(tokens[base[index]!]!))) return null;

  // When one key is both a generic and side-specific modifier, highlight the
  // most specific available token. If necessary, backtrack so no key is reused.
  const specificity = (index: number) => /^(?:Code:|Left|Right)/.test(tokens[index]!) ? 1 : 0;
  modifiers.sort((a, b) => specificity(b) - specificity(a));
  const matched = base.slice(0, heldBase.length);
  function assign(keyIndex: number, used: number): boolean {
    if (keyIndex === heldModifiers.length) return true;
    const key = heldModifiers[keyIndex]!;
    for (const index of modifiers) {
      const bit = 1 << index;
      if (used & bit || !key.aliases.has(tokens[index]!)) continue;
      matched.push(index);
      if (assign(keyIndex + 1, used | bit)) return true;
      matched.pop();
    }
    return false;
  }
  return assign(0, 0) ? matched.sort((a, b) => a - b) : null;
}

export function getHeldShortcutProgress(combo: string, keys: readonly ShortcutEventKey[]): number {
  return getHeldShortcutMatch(combo, keys)?.length ?? -1;
}

type Listener = () => void;
const EMPTY: readonly ShortcutEventKey[] = [];
const listeners = new Set<Listener>();
const held = new Map<string, ShortcutEventKey>();
let snapshot: readonly ShortcutEventKey[] = EMPTY;
let trackingUsers = 0;
let composing = false;
let overflowed = false;

function publish() {
  snapshot = held.size && !overflowed ? [...held.values()] : EMPTY;
  for (const listener of listeners) listener();
}

export function resetHeldShortcutKeys() {
  if (held.size === 0) return;
  held.clear();
  overflowed = false;
  publish();
}

type HintEvent = Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'target'> &
  Partial<Pick<KeyboardEvent, 'getModifierState' | 'composedPath'>>;

function belongsToEditable(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false;
  const editable = target.closest('input, textarea, select, [contenteditable], [role="textbox"]');
  if (!editable) return false;
  return editable.getAttribute('contenteditable') !== 'false';
}

/** Hint state is not a second keyboard input stream for fields or IME. */
export function isHintCaptureBlocked(event: HintEvent): boolean {
  if (event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph')) return true;
  if (/^(Dead|Process|Unidentified|AltGraph|Compose)$/i.test(event.key)) return true;
  return event.composedPath?.().some(belongsToEditable) || belongsToEditable(event.target);
}

function onKeyDown(e: KeyboardEvent) {
  if (composing || document.visibilityState === 'hidden' || isShortcutCaptureActive() ||
      isWorkbenchShortcutInputSuspended() || isHintCaptureBlocked(e)) {
    resetHeldShortcutKeys();
    return;
  }
  const id = shortcutKeyEventId(e);
  if (e.repeat || held.has(id)) return;
  const key = shortcutKeyFromEvent(e, isMacPlatform());
  if (key.aliases.size === 0) return;
  // Shortcut chords are bounded to six keys; longer unmatched bursts cannot reveal one.
  if (held.size >= 7) {
    overflowed = true;
    publish();
    return;
  }
  held.set(id, key);
  publish();
}

function onKeyUp(e: KeyboardEvent) {
  if (isHintCaptureBlocked(e)) {
    resetHeldShortcutKeys();
    return;
  }
  if (held.delete(shortcutKeyEventId(e))) {
    if (held.size === 0) overflowed = false;
    publish();
  }
}

function resetSurface() {
  composing = false;
  resetHeldShortcutKeys();
}
function startComposition() {
  composing = true;
  resetHeldShortcutKeys();
}
function onVisibilityChange() {
  if (document.visibilityState === 'hidden') resetSurface();
}

/** Track only while at least one hint surface is subscribed. */
export function startHeldKeyTracking(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (++trackingUsers === 1) {
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('focusout', resetSurface, true);
    window.addEventListener('focusin', resetSurface, true);
    window.addEventListener('compositionstart', startComposition, true);
    window.addEventListener('compositionend', resetSurface, true);
    window.addEventListener('blur', resetSurface);
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    if (--trackingUsers === 0) {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('focusout', resetSurface, true);
      window.removeEventListener('focusin', resetSurface, true);
      window.removeEventListener('compositionstart', startComposition, true);
      window.removeEventListener('compositionend', resetSurface, true);
      window.removeEventListener('blur', resetSurface);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      resetSurface();
    }
  };
}

function subscribeHeldKeys(listener: Listener): () => void {
  listeners.add(listener);
  const stopTracking = startHeldKeyTracking();
  return () => {
    listeners.delete(listener);
    stopTracking();
  };
}

/** Logical and physical aliases of presently held keys; no key history. */
export function getHeldShortcutKeys(): readonly ShortcutEventKey[] {
  return snapshot;
}

export function useHeldShortcutKeys(): readonly ShortcutEventKey[] {
  return useSyncExternalStore(subscribeHeldKeys, getHeldShortcutKeys, () => EMPTY);
}
