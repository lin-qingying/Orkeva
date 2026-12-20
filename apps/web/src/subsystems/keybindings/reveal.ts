import { useSyncExternalStore } from 'react';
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
    case 'Backspace':
      // Match the legacy Delete binding on platforms whose delete key emits Backspace.
      return 'Delete';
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

type Listener = () => void;

const EMPTY: readonly string[] = [];
const listeners = new Set<Listener>();
let rawHeld: string[] = [];
let canonicalHeld: readonly string[] = EMPTY;
let trackingStarted = false;

function sameTokens(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((token, i) => token === b[i]);
}

function publish() {
  const next = canonicalizeHeld(rawHeld);
  if (sameTokens(next, canonicalHeld)) return;
  canonicalHeld = next;
  for (const listener of listeners) listener();
}

function resetHeld() {
  if (rawHeld.length === 0) return;
  rawHeld = [];
  publish();
}

function onKeyDown(e: KeyboardEvent) {
  const token = heldKeyToken(e.key);
  if (!token || rawHeld.includes(token)) return;
  rawHeld = [...rawHeld, token];
  publish();
}

function onKeyUp(e: KeyboardEvent) {
  const token = heldKeyToken(e.key);
  if (!token || !rawHeld.includes(token)) return;
  rawHeld = rawHeld.filter((t) => t !== token);
  publish();
}

function onVisibilityChange() {
  if (document.visibilityState === 'hidden') resetHeld();
}

/**
 * Starts global held-key tracking once. Safe to call repeatedly and on the server.
 */
export function startHeldKeyTracking(): void {
  if (trackingStarted || typeof window === 'undefined') return;
  trackingStarted = true;
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', resetHeld);
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function subscribeHeldKeys(listener: Listener): () => void {
  listeners.add(listener);
  startHeldKeyTracking();
  return () => {
    listeners.delete(listener);
  };
}

/** Synchronous canonical token snapshot of the keys currently held down. */
export function getHeldKeyTokens(): readonly string[] {
  return canonicalHeld;
}

function getServerHeldSnapshot(): readonly string[] {
  return EMPTY;
}

/**
 * Canonical tokens of the keys currently held down, e.g. ["Mod", "Shift"].
 */
export function useHeldKeyTokens(): readonly string[] {
  return useSyncExternalStore(subscribeHeldKeys, getHeldKeyTokens, getServerHeldSnapshot);
}
