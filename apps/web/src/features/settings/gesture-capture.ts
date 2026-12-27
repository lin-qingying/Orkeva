import { canonicalGestureExpression, gestureToken, isGestureModifier } from '../../subsystems/keybindings/gesture-expression';
import { isMacPlatform } from '../../subsystems/keybindings/registry';
import { shortcutKeyFromEvent, shortcutKeyEventId } from '../../subsystems/keybindings/input-engine';

export interface CaptureCallbacks {
  step: (value: string) => void;
  preview: (value: string) => void;
  cancel: () => void;
  accept?: () => void;
}

interface CaptureOptions {
  /** Search waits for a rapid burst to finish before applying its filter. */
  tap?: boolean;
  /** Standalone editor drafts update after each isolated release, without waiting. */
  allowRepeat?: boolean;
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
  const modifierKeys = new Map<string, { token: string; logical: string; side?: string }>();
  let composing = false;
  let disposed = false;
  let chord = '';
  let modifierChord = '';
  let modifiersUsed = false;
  let isolated: { id: string; value: string; at: number } | null = null;
  let burst: { value: string; count: number; at: number } | null = null;
  let tapTimer: ReturnType<typeof setTimeout> | undefined;
  let mouseTimer: ReturnType<typeof setTimeout> | undefined;
  let mouseDraft: { button: number; combo: string } | null = null;

  const pressedKey = shortcutKeyEventId;
  const mods = (e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>) => {
    const families = [
      { held: e.ctrlKey, logical: 'Ctrl', generic: mac ? 'Ctrl' : 'Mod' },
      { held: e.metaKey, logical: 'Meta', generic: mac ? 'Mod' : 'Meta' },
      { held: e.shiftKey, logical: 'Shift', generic: 'Shift' },
      { held: e.altKey, logical: 'Alt', generic: 'Alt' },
    ];
    return families.flatMap(({ held, logical, generic }) => {
      if (!held) return [];
      const known = [...modifierKeys.values()].filter(key => key.logical === logical);
      // Flags can tell us about a modifier held before capture started (or a
      // sticky modifier), but cannot establish a physical side. Never guess it.
      if (physical && known.length) return known.map(key => key.token);
      if (known.length > 1 && known.every(key => key.side)) return known.map(key => key.side!);
      return [generic];
    });
  };
  const combo = (parts: readonly string[]) => canonicalGestureExpression(parts.join('+')) ?? '';
  const modified = (e: KeyboardEvent) => e.ctrlKey || e.metaKey || e.altKey || e.shiftKey;
  const tab = (e: KeyboardEvent) => e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey;
  const ignore = (e: KeyboardEvent) => composing || e.isComposing || e.keyCode === 229 ||
    unsafeKeys.test(e.key) || Boolean(e.getModifierState?.('AltGraph'));
  const captureTaps = options.allowRepeat || (options.tap ?? !physical);

  function consume(e: Event) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function clearTap() {
    clearTimeout(tapTimer);
    tapTimer = undefined;
    isolated = null;
    burst = null;
  }

  function beginCycle(id: string, value: string, at: number, isolatedKey: boolean) {
    if (!captureTaps || !isolatedKey) {
      clearTap();
      return;
    }
    // Use the same press-to-press interval as the live input resolver.
    if (!burst || burst.value !== value || at < burst.at || at - burst.at >= interval) clearTap();
    else {
      clearTimeout(tapTimer);
      tapTimer = undefined;
    }
    isolated = { id, value, at };
  }

  function finishCycle(id: string, value: string, at: number) {
    const press = isolated;
    isolated = null;
    const modifier = isGestureModifier(value);
    if (!press || press.id !== id || press.value !== value || at < press.at || at - press.at >= interval) {
      clearTap();
      if (!modifier || physical) publish(value);
      else callbacks.preview('');
      return;
    }
    const count = Math.min((burst?.count ?? 0) + 1, 8);
    const changed = !burst || count !== burst.count;
    burst = { value, count, at: press.at };
    const result = count > 1 ? `Tap:${count}:${value}` : modifier && !physical ? '' : value;
    if (options.allowRepeat) {
      if (changed) publish(result);
      else callbacks.preview('');
    } else {
      callbacks.preview(result || value);
      if (count >= 8) flushTap();
      else tapTimer = setTimeout(flushTap, interval);
    }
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
    modifierChord = '';
    modifiersUsed = false;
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
  function flushTap() {
    const pending = burst;
    clearTap();
    if (!pending) return;
    const { count, value } = pending;
    publish(count > 1 ? `Tap:${count}:${value}` : isGestureModifier(value) && !physical ? '' : value);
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
      if (burst && !options.allowRepeat) flushTap();
      else { clearTap(); callbacks.accept(); }
      return;
    }
    const numpad = e.code?.startsWith('Numpad') && gestureToken(e.code);
    const logical = numpad || gestureToken(e.key);
    const physicalKey = physical && e.code ? gestureToken('Code:' + e.code) : null;
    const token = physical ? physicalKey : logical;
    if (!token) { clearTap(); return; }
    const id = pressedKey(e);
    consume(e);
    if (e.repeat) { clearTap(); return; }
    if (bases.has(id) || modifierKeys.has(id)) return;
    const modifier = Boolean(logical && isGestureModifier(logical));
    if (modifier) {
      const hasOtherModifiers = (logical !== 'Ctrl' && e.ctrlKey) || (logical !== 'Meta' && e.metaKey) ||
        (logical !== 'Alt' && e.altKey) || (logical !== 'Shift' && e.shiftKey);
      beginCycle(id, token, e.timeStamp, !bases.size && !modifierKeys.size && !hasOtherModifiers);
      const side = [...shortcutKeyFromEvent(e, mac).aliases].find(alias => /^(Left|Right)(Ctrl|Shift|Alt|Meta)$/.test(alias));
      modifierKeys.set(id, { token, logical: logical!, side });
      const activeModifiers = mods(e);
      // Capture the entire simultaneous gesture, preserving observed
      // physical identities when requested, regardless of press order.
      if (bases.size) {
        chord = combo([...activeModifiers, ...bases.values()]);
        modifiersUsed = true;
      } else if (!modifiersUsed && activeModifiers.length > 1) {
        modifierChord = combo(activeModifiers);
      }
      callbacks.preview(chord || combo(activeModifiers) || token);
      return;
    }
    beginCycle(id, token, e.timeStamp, !bases.size && !modifierKeys.size && !modified(e));
    bases.set(id, token);
    modifiersUsed = true;
    modifierChord = '';
    chord = combo([...mods(e), ...bases.values()]);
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
        finishCycle(id, final, e.timeStamp);
        // Preserve actual modifier identity across consecutive strokes, but
        // don't turn their eventual release into a second, isolated gesture.
        if (!modifierKeys.size) modifiersUsed = false;
      }
      return;
    }
    const modifier = modifierKeys.get(id);
    if (modifier === undefined) return;
    consume(e);
    modifierKeys.delete(id);
    if (bases.size || modifierKeys.size) return;
    const pureChord = modifierChord;
    const used = modifiersUsed;
    modifierChord = '';
    modifiersUsed = false;
    if (used) { clearTap(); callbacks.preview(''); return; }
    if (pureChord) { clearTap(); publish(pureChord); return; }
    if (captureTaps) finishCycle(id, modifier.token, e.timeStamp);
    else if (physical) publish(modifier.token);
    else callbacks.preview('');
  }

  function mouseDown(event: Event) {
    const e = event as MouseEvent;
    const button = mouseButtons[e.button];
    if (!button || composing || e.getModifierState?.('AltGraph')) { clearTap(); return; }
    consume(e);
    const value = combo([...mods(e), 'Mouse:' + button]);
    clear();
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
