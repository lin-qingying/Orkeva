import { canonicalGestureExpression, gestureToken, isGestureModifier } from '../../subsystems/keybindings/gesture-expression';
import { isMacPlatform } from '../../subsystems/keybindings/registry';

export interface CaptureCallbacks {
  step: (value: string) => void;
  preview: (value: string) => void;
  cancel: () => void;
  accept?: () => void;
}

interface CaptureOptions {
  /** In tap mode a bare key can become a tap gesture before it is committed. */
  tap?: boolean;
  /** Focusable dialog fields pause on blur/Tab instead of closing the whole dialog. */
  pauseOnBlur?: boolean;
}

const mouseButtons = ['', 'Middle', 'Right', 'Back', 'Forward'] as const;
const unsafeKeys = /^(?:Dead|Process|Unidentified|AltGraph|Compose)$/i;

/** Listen only to the focusable recording surface supplied by the caller. */
export function startGestureCapture(
  surface: EventTarget,
  callbacks: CaptureCallbacks,
  interval: number,
  mac = isMacPlatform(),
  physical = false,
  options: CaptureOptions = {},
): () => void {
  const bases = new Map<string, string>();
  const modifierKeys = new Map<string, string>();
  let composing = false;
  let disposed = false;
  let chord = '';
  let tapKey = '';
  let tapCount = 0;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;
  let mouseTimer: ReturnType<typeof setTimeout> | undefined;
  let mouseDraft: { button: number; combo: string } | null = null;

  const pressedKey = (e: KeyboardEvent) => e.code && e.code !== 'Unidentified' ? e.code : e.key;
  const mods = (e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>) =>
    [e.ctrlKey ? (mac ? 'Ctrl' : 'Mod') : '', e.metaKey ? (mac ? 'Mod' : 'Meta') : '',
      e.shiftKey ? 'Shift' : '', e.altKey ? 'Alt' : ''].filter(Boolean);
  const combo = (parts: readonly string[]) => canonicalGestureExpression(parts.join('+')) ?? '';
  const modified = (e: KeyboardEvent) => e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
  const tab = (e: KeyboardEvent) => e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey;
  const ignore = (e: KeyboardEvent) => composing || e.isComposing || e.keyCode === 229 ||
    unsafeKeys.test(e.key) || Boolean(e.getModifierState?.('AltGraph'));
  const tapMode = options.tap ?? !physical;

  function consume(e: Event) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function clearTap() {
    clearTimeout(tapTimer);
    tapTimer = undefined;
    tapKey = '';
    tapCount = 0;
  }
  function clearMouse() {
    clearTimeout(mouseTimer);
    mouseTimer = undefined;
    mouseDraft = null;
  }
  function clear() {
    bases.clear();
    modifierKeys.clear();
    chord = '';
    clearTap();
    clearMouse();
    callbacks.preview('');
  }
  function cancel() {
    clear();
    if (!options.pauseOnBlur) dispose();
    callbacks.cancel();
  }
  function publish(value: string) {
    callbacks.preview('');
    if (value && !disposed) callbacks.step(value);
  }
  function queueTap(value: string) {
    if (tapKey !== value) clearTap();
    clearTimeout(tapTimer);
    tapKey = value;
    tapCount += 1;
    callbacks.preview(tapCount > 1 ? `Tap:${tapCount}:${tapKey}` : tapKey);
    if (tapCount >= 8) flushTap();
    else tapTimer = setTimeout(flushTap, interval);
  }
  function flushTap() {
    const result = tapCount > 1 ? `Tap:${tapCount}:${tapKey}` : isGestureModifier(tapKey) ? '' : tapKey;
    clearTap();
    publish(result);
  }

  function down(event: Event) {
    const e = event as KeyboardEvent;
    if (disposed) return;
    if (ignore(e)) { clear(); return; }
    if (tab(e)) {
      if (options.pauseOnBlur) clear();
      else cancel();
      return;
    }
    if (!modified(e) && e.key === 'Escape') {
      consume(e);
      if (!e.repeat) cancel();
      return;
    }
    if (callbacks.accept && !modified(e) && e.key === 'Enter' && e.code !== 'NumpadEnter' && e.location !== 3) {
      consume(e);
      if (e.repeat || bases.size > 0 || mouseDraft) return;
      // Finishing a pending tap changes the draft. A separate Enter commits
      // the displayed result rather than saving the previous React value.
      if (tapCount > 0) flushTap();
      else callbacks.accept();
      return;
    }
    const numpad = e.code?.startsWith('Numpad') && gestureToken(e.code);
    const logical = numpad || gestureToken(e.key);
    const physicalKey = physical && e.code ? gestureToken('Code:' + e.code) : null;
    const token = physical ? physicalKey : logical;
    if (!token) return;
    const id = pressedKey(e);
    consume(e);
    if (e.repeat || bases.has(id) || modifierKeys.has(id)) return;
    const modifier = Boolean(logical && isGestureModifier(logical));
    if (modifier) {
      modifierKeys.set(id, token);
      // Pressing a modifier while the ordinary keys are still held may complete a simultaneous chord.
      if (bases.size) chord = combo([...mods(e), ...bases.values()]);
      callbacks.preview(chord || combo(mods(e)) || token);
      return;
    }
    bases.set(id, token);
    chord = combo([...mods(e), ...bases.values()]);
    if (chord !== tapKey) clearTap();
    else clearTimeout(tapTimer);
    callbacks.preview(chord);
  }

  function up(event: Event) {
    const e = event as KeyboardEvent;
    if (disposed) return;
    if (ignore(e)) { clear(); return; }
    const id = pressedKey(e);
    if (bases.has(id)) {
      consume(e);
      bases.delete(id);
      if (!bases.size) {
        const final = chord;
        chord = '';
        // Committing on the last non-modifier up permits Ctrl+K then Ctrl+C
        // while Ctrl remains held. Preserve the widest simultaneous base chord.
        if (tapMode && final && !final.includes('+')) queueTap(final);
        else { clearTap(); publish(final); }
        // Modifiers used in this chord cannot become isolated taps on release.
        for (const key of modifierKeys.keys()) modifierKeys.set(key, '');
      }
      return;
    }
    const modifier = modifierKeys.get(id);
    if (modifier === undefined) return;
    consume(e);
    modifierKeys.delete(id);
    if (bases.size || modifierKeys.size || !modifier) return;
    if (tapMode) queueTap(modifier);
    else if (physical) publish(modifier);
    else callbacks.preview('');
  }

  function mouseDown(event: Event) {
    const e = event as MouseEvent;
    const button = mouseButtons[e.button];
    if (!button || composing || e.getModifierState?.('AltGraph')) return;
    consume(e);
    clear();
    const value = combo([...mods(e), 'Mouse:' + button]);
    if (!value) return;
    mouseDraft = { button: e.button, combo: value };
    callbacks.preview(value);
  }
  function finishMouse() {
    const value = mouseDraft?.combo;
    clearMouse();
    if (value) publish(value);
  }
  function mouseUp(event: Event) {
    if (mouseDraft?.button !== (event as MouseEvent).button) return;
    consume(event);
    // Prefer auxclick, which owns the native link action. Older browsers may
    // omit it; keep the surface mounted through the related mouse events.
    clearTimeout(mouseTimer);
    mouseTimer = setTimeout(finishMouse, 0);
  }
  function auxiliary(event: Event) {
    if (mouseDraft?.button !== (event as MouseEvent).button) return;
    consume(event);
    finishMouse();
  }
  function contextmenu(event: Event) {
    if (mouseDraft?.button === 2 && (event as MouseEvent).button === 2) consume(event);
  }

  const compositionStart = () => { composing = true; clear(); };
  const compositionEnd = () => { composing = false; clear(); };
  const onBlur = () => {
    composing = false;
    if (options.pauseOnBlur) clear();
    else cancel();
  };
  const listeners = {
    keydown: down, keyup: up, mousedown: mouseDown, mouseup: mouseUp,
    auxclick: auxiliary, contextmenu, compositionstart: compositionStart,
    compositionend: compositionEnd, blur: onBlur,
  };
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTap();
    clearMouse();
    bases.clear();
    modifierKeys.clear();
    for (const [type, fn] of Object.entries(listeners)) surface.removeEventListener(type, fn, { capture: true });
  }
  for (const [type, fn] of Object.entries(listeners)) surface.addEventListener(type, fn, { capture: true });
  return dispose;
}
