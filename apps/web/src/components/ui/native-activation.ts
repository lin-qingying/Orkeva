import { isProtectedEditorKey } from './editor-composition';

interface NativeActivationEvent {
  key: string;
  repeat: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

/**
 * Do not let a held button key become a new native click after a popup moves
 * focus from its launcher to an item (or back). The first Enter/Space still
 * belongs to the native button, and navigation keys can repeat normally.
 */
export function consumeRepeatedNativeActivation(event: NativeActivationEvent): boolean {
  if (!event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

// The browser shouldn't manufacture another click, but a user-configured
// Repeat binding still owns keyboard dispatch. This is not an editor/modal
// cancellation and the marker never survives beyond the one native event.
const suppressedButtonClicks = new WeakSet<KeyboardEvent>();

export function suppressRepeatedButtonClick(event: {
  nativeEvent: KeyboardEvent;
  defaultPrevented: boolean;
  preventDefault(): void;
}): boolean {
  const key = event.nativeEvent;
  if (event.defaultPrevented || key.defaultPrevented || key.type !== 'keydown' || !key.cancelable || !key.repeat ||
      (key.key !== 'Enter' && key.key !== ' ') || isProtectedEditorKey(key)) return false;
  event.preventDefault();
  if (!key.defaultPrevented) return false;
  suppressedButtonClicks.add(key);
  return true;
}

export function takeSuppressedButtonClick(event: KeyboardEvent): boolean {
  return suppressedButtonClicks.delete(event);
}

interface OwnedEscapeEvent {
  repeat: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation?(): void;
}

/** Only the current Escape owner calls this, after checking composition and
 * modifiers. Keep repeats in that layer without advancing a second stage. */
export function consumeOwnedEscape(event: OwnedEscapeEvent): boolean {
  event.preventDefault();
  if (event.stopImmediatePropagation) event.stopImmediatePropagation();
  else event.stopPropagation();
  return !event.repeat;
}
