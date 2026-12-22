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

const allowedButtonRepeats = new WeakSet<KeyboardEvent>();

function isRepeatedActivation(event: KeyboardEvent): boolean {
  return event.type === 'keydown' && event.cancelable && event.repeat &&
    (event.key === 'Enter' || event.key === ' ') && !isProtectedEditorKey(event);
}

export function suppressRepeatedButtonClick(event: {
  nativeEvent: KeyboardEvent;
  defaultPrevented: boolean;
  preventDefault(): void;
}): boolean {
  const key = event.nativeEvent;
  if (event.defaultPrevented || key.defaultPrevented || !isRepeatedActivation(key)) return false;
  event.preventDefault();
  if (!key.defaultPrevented) return false;
  suppressedButtonClicks.add(key);
  return true;
}

export function takeSuppressedButtonClick(event: KeyboardEvent): boolean {
  return suppressedButtonClicks.delete(event);
}

/** The opt-in follows this one event, not markup that could alter app-wide behavior. */
export function allowRepeatedButtonClick(event: KeyboardEvent): void {
  if (isRepeatedActivation(event)) allowedButtonRepeats.add(event);
}

const nativeButtonInputTypes = new Set(['button', 'submit', 'reset', 'image']);

/** Fallback for real native controls that don't render the shared Button. */
export function suppressRawRepeatedButtonClick(event: KeyboardEvent, target: Element | null): boolean {
  if (allowedButtonRepeats.delete(event) || event.defaultPrevented || !isRepeatedActivation(event)) return false;
  const win = target?.ownerDocument?.defaultView;
  if (!win || !(target instanceof win.HTMLButtonElement ||
      target instanceof win.HTMLInputElement && nativeButtonInputTypes.has(target.type))) return false;
  if (target.isContentEditable || target.matches(':disabled')) return false;
  event.preventDefault();
  return event.defaultPrevented;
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
