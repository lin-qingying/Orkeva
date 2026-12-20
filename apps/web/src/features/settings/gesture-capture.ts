import { gestureToken } from '../../subsystems/keybindings/gesture-expression';
import { MultiTapDetector } from '../../subsystems/keybindings/multi-tap';
import { isMacPlatform, tapKeyToken } from '../../subsystems/keybindings/registry';

export interface CaptureCallbacks {
  step: (value: string) => void;
  preview: (value: string) => void;
  cancel: () => void;
}

/** A short-lived recorder enabled only by an explicit Settings action. It never logs events. */
export function startGestureCapture(
  host: EventTarget,
  callbacks: CaptureCallbacks,
  interval: number,
  mac = isMacPlatform(),
  physical = false,
): () => void {
  const held = new Map<string, string>();
  let chord = '';
  let physicalChord = '';
  let composing = false;
  let disposed = false;
  const pressedKey = (e: KeyboardEvent) => e.code || e.key;
  const mods = (e: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>) =>
    [e.ctrlKey ? (mac ? 'Control' : 'Mod') : '', e.metaKey ? (mac ? 'Mod' : 'Meta') : '',
    e.shiftKey ? 'Shift' : '', e.altKey ? 'Alt' : ''].filter(Boolean);
  const ignore = (e: KeyboardEvent) => composing || e.isComposing || e.keyCode === 229 ||
    ['Dead', 'Process', 'Unidentified', 'AltGraph'].includes(e.key) || e.getModifierState?.('AltGraph');
  const tap = new MultiTapDetector({
    intervalMs: interval, emitSingleTap: true,
    shouldWaitForMore: () => true, onGesture: (value) => { if (!disposed) callbacks.step(value); }
  });
  const clear = () => { held.clear(); chord = ''; physicalChord = ''; tap.reset(); callbacks.preview(''); };
  const cancel = () => { clear(); dispose(); callbacks.cancel(); };
  const consume = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const down = (event: Event) => {
    const e = event as KeyboardEvent;
    if (ignore(e)) { clear(); return; }
    if (e.key === 'Escape') { consume(e); cancel(); return; }
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) { cancel(); return; }
    consume(e);
    if (e.repeat || held.has(pressedKey(e))) return;
    const mod = ['Shift', 'Control', 'Meta', 'OS', 'Alt'].includes(e.key);
    const codeToken = physical ? gestureToken('Code:' + e.code) : null;
    const token = physical ? codeToken ?? '' : tapKeyToken(e.key) ?? '';
    held.set(pressedKey(e), mod ? '' : token);
    const parts = [...mods(e), ...[...held.values()].filter(Boolean)];
    callbacks.preview(parts.join('+'));
    if (physical) {
      if (!mod && token) physicalChord = parts.join('+');
      else if (mod && held.size === 1 && codeToken) physicalChord = codeToken;
      return;
    }
    if (parts.length > 1 && [...held.values()].some(Boolean)) {
      chord = parts.join('+'); tap.reset();
    } else if (!chord) { tap.handleKeyDown(e); }
  };
  const up = (event: Event) => {
    const e = event as KeyboardEvent;
    if (ignore(e)) { clear(); return; }
    if (!held.has(pressedKey(e))) return;
    consume(e); held.delete(pressedKey(e));
    if (!held.size && physical && physicalChord) {
      const value = physicalChord; physicalChord = ''; callbacks.step(value); return;
    }
    if (!held.size && chord) {
      const value = chord; chord = ''; tap.reset(); callbacks.step(value);
    }
  };
  const mouse = (event: Event) => {
    const e = event as MouseEvent;
    const button = ['', 'Middle', 'Right', 'Back', 'Forward'][e.button];
    if (!button || composing || e.getModifierState?.('AltGraph')) return;
    consume(e); clear(); callbacks.step([...mods(e), 'Mouse:' + button].join('+'));
  };
  const start = () => { composing = true; clear(); };
  const end = () => { composing = false; clear(); };
  const listeners = {
    keydown: down, keyup: up, mousedown: mouse, compositionstart: start,
    compositionend: end, blur: cancel
  };
  function dispose() {
    if (disposed) return;
    disposed = true; tap.reset(); held.clear();
    for (const [type, fn] of Object.entries(listeners)) host.removeEventListener(type, fn, { capture: type !== 'blur' });
  }
  for (const [type, fn] of Object.entries(listeners)) host.addEventListener(type, fn, { capture: type !== 'blur' });
  return dispose;
}
