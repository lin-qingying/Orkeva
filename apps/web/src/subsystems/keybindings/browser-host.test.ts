import { afterEach, describe, expect, it, vi } from 'vitest';
import { allowRepeatedButtonClick, suppressRepeatedButtonClick } from '../../components/ui/native-activation';
import { attachBrowserShortcuts, deferUnclaimedKeyboardActivation } from './browser-host';
import { hasFilePickerNativeActivation } from './file-picker-native-input';
import type { EffectiveKeybinding } from './keymap';
import { isShortcutCaptureActive, setShortcutCaptureActive, suspendWorkbenchShortcutInput } from './recording';
import type { WorkbenchShortcutContext } from './runtime';

function binding(id: string, combo: string): EffectiveKeybinding {
  return { id, commandId: id, combo, scope: 'global', source: 'default', sourceRank: 0 };
}
const context: WorkbenchShortcutContext = {
  values: {}, scopes: ['global'], typing: false, preview: false, modal: false, via: 'shortcut', protectedInput: false,
};
function setup(bindings: EffectiveKeybinding[]) {
  const doc = Object.assign(new EventTarget(), { activeElement: null as Element | null, visibilityState: 'visible' });
  const win = Object.assign(new EventTarget(), { document: doc, performance, setTimeout, clearTimeout });
  class FixtureElement {
    ownerDocument = doc;
    isContentEditable = false;
    closest() { return null; }
    matches() { return false; }
  }
  class FixtureButton extends FixtureElement {}
  class FixtureInput extends FixtureElement { constructor(public type: string) { super(); } }
  Object.assign(doc, { defaultView: { Element: FixtureElement, HTMLButtonElement: FixtureButton, HTMLInputElement: FixtureInput } });
  const element = (tag: 'button' | 'input' | 'other', inputType = 'text') => (tag === 'button'
    ? new FixtureButton() : tag === 'input' ? new FixtureInput(inputType) : new FixtureElement()) as unknown as Element;
  const executed: string[] = [];
  let current = context;
  let epoch = 'one';
  const stop = attachBrowserShortcuts({
    win: win as unknown as Window, platform: 'other', tapTimeoutMs: 300,
    snapshot: element => ({ context: { ...current, filePickerNativeActivation: hasFilePickerNativeActivation(element) }, bindings, epoch }),
    isEnabled: () => true, execute: item => executed.push(item.id),
  });
  const send = (key: string, flags: Record<string, string | boolean | number> = {}, type = 'keydown',
    beforeDispatch?: (event: KeyboardEvent) => void, target?: Element, stopBeforeBubble = false) => {
    const event = new Event(type, { cancelable: true }) as KeyboardEvent;
    Object.assign(event, { key, getModifierState: (name: string) => name === 'AltGraph' && flags.altGraph === true, ...flags });
    if (target) Object.assign(event, { composedPath: () => [target, doc, win] });
    doc.dispatchEvent(event); // passive capture before native/component ownership
    beforeDispatch?.(event);
    if (!stopBeforeBubble) win.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { doc, win, stop, send, element, executed, update: (patch: Partial<WorkbenchShortcutContext>) => { current = { ...current, ...patch }; }, changeScope: () => { epoch += '1'; } };
}
afterEach(() => { vi.useRealTimers(); });

describe('browser shortcut adapter', () => {
  it('retains native-owned physical modifier identities without dispatching their own phases', () => {
    const { send, stop, executed } = setup([
      binding('left', 'LeftCtrl+F8'), binding('modifier', 'LeftCtrl'),
      binding('modifier-release', 'Up:LeftCtrl'), binding('modifier-repeat', 'Repeat:LeftCtrl'),
    ]);
    const owned = (event: KeyboardEvent) => event.preventDefault();
    const ctrl = (side: 'Left' | 'Right', phase = 'keydown', owner = owned) =>
      send('Control', { code: 'Control'+side, location: side === 'Left' ? 1 : 2, ctrlKey: phase === 'keydown' }, phase, owner);
    const f8 = (ctrlKey = true, owner?: (event: KeyboardEvent) => void) => {
      const result = send('F8', { code: 'F8', ctrlKey }, 'keydown', owner);
      send('F8', { code: 'F8', ctrlKey }, 'keyup');
      return result;
    };
    try {
      ctrl('Right'); expect(f8()).toBe(false); ctrl('Right','keyup');
      ctrl('Left'); expect(executed).toEqual([]);
      send('Control', { code: 'ControlLeft', location: 1, ctrlKey: true, repeat: true }, 'keydown');
      expect(executed).toEqual([]);
      expect(f8()).toBe(true);
      // Release reaches ordinary bubble: the owned down cannot synthesize Up.
      send('Control', { code: 'ControlLeft', location: 1, ctrlKey: false }, 'keyup');
      expect(executed).toEqual(['left']);
      expect(f8()).toBe(false); // ctrl flag alone does not guess a physical side
      ctrl('Left'); f8(true, owned); ctrl('Left','keyup');
      expect(executed).toEqual(['left']); // ordinary native-owned F8 never dispatches
    } finally { stop(); }
  });

  it('observes physical modifiers even when a native owner stops bubbling, without inventing modifier-only activation', () => {
    vi.useFakeTimers();
    const { send, stop, executed } = setup([
      binding('own', 'LeftCtrl'), binding('release', 'Up:LeftCtrl'),
      binding('hold', 'Hold:500:LeftCtrl+F7'), binding('right', 'RightCtrl+F8'),
    ]);
    const owner = (event: KeyboardEvent) => { event.preventDefault(); event.stopPropagation(); };
    const stopped = (side: string, phase: string, flag: boolean) =>
      send('Control', { code:'Control'+side, ctrlKey:flag }, phase, owner, undefined, true);
    try {
      stopped('Left','keydown',true);
      expect(executed).toEqual([]);
      expect(send('F7',{code:'F7',ctrlKey:true})).toBe(true);
      stopped('Left','keyup',false);
      vi.advanceTimersByTime(550);
      expect(executed).toEqual([]);
      send('F7',{code:'F7',ctrlKey:false},'keyup');
      stopped('Right','keydown',true);
      expect(send('F8',{code:'F8',ctrlKey:true})).toBe(true);
      expect(executed).toEqual(['right']);
      stopped('Right','keyup',false);
    } finally { stop(); }
  });

  it('keeps pending sided sequences and holds across native modifier ownership, but cancels on release/boundary', () => {
    vi.useFakeTimers();
    const { send, doc, stop, executed, changeScope } = setup([
      binding('sequence', 'Seq:LeftCtrl+F8>>LeftCtrl+F9'), binding('hold', 'Hold:500:LeftCtrl+F7'),
    ]);
    const owned = (event: KeyboardEvent) => event.preventDefault();
    const ctrl = (phase = 'keydown') => send('Control', { code: 'ControlLeft', ctrlKey: phase === 'keydown' }, phase, owned);
    const stroke = (key: string) => {
      expect(send(key, { code: key, ctrlKey: true })).toBe(true);
      send(key, { code: key, ctrlKey: true }, 'keyup');
    };
    try {
      ctrl(); stroke('F8'); ctrl('keyup'); ctrl(); stroke('F9'); ctrl('keyup');
      expect(executed).toEqual(['sequence']);
      ctrl(); expect(send('F7', { code: 'F7', ctrlKey: true })).toBe(true);
      vi.advanceTimersByTime(550); expect(executed).toEqual(['sequence','hold']);
      send('F7',{code:'F7',ctrlKey:true},'keyup');ctrl('keyup');
      ctrl(); expect(send('F7', { code: 'F7', ctrlKey: true })).toBe(true);
      ctrl('keyup'); vi.advanceTimersByTime(550); expect(executed).toEqual(['sequence','hold']);
      send('F7',{code:'F7',ctrlKey:false},'keyup');
      ctrl(); doc.dispatchEvent(new Event('focusin'));
      expect(send('F7', { code:'F7',ctrlKey:true })).toBe(false);
      send('F7',{code:'F7',ctrlKey:true},'keyup');ctrl('keyup');
      ctrl(); changeScope();
      expect(send('F7', { code:'F7',ctrlKey:true })).toBe(false);
      send('F7',{code:'F7',ctrlKey:true},'keyup');ctrl('keyup');
      ctrl(); doc.dispatchEvent(new Event('compositionstart'));doc.dispatchEvent(new Event('compositionend'));
      expect(send('F7', { code:'F7',ctrlKey:true })).toBe(false);
      send('F7',{code:'F7',ctrlKey:true},'keyup');ctrl('keyup');
      expect(executed).toEqual(['sequence','hold']);
    } finally { stop(); }
  });

  it('runs a local one-event fallback only after actual shortcut arbitration, never for a prefix or protected event', () => {
    const { send, stop, executed, update, doc } = setup([binding('enter', 'Enter'), binding('sequence', 'Seq:Space>>F8')]);
    const local = vi.fn();
    const prepare = (event: KeyboardEvent) => deferUnclaimedKeyboardActivation(event, () => { event.preventDefault(); local(); });
    try {
      expect(send('Enter', { code: 'Enter' }, 'keydown', prepare)).toBe(true);
      send('Enter', { code: 'Enter' }, 'keyup');
      expect(send(' ', { code: 'Space' }, 'keydown', prepare)).toBe(true);
      send(' ', { code: 'Space' }, 'keyup');
      expect(send('F8', { code: 'F8' })).toBe(true);
      expect(executed).toEqual(['enter', 'sequence']); expect(local).not.toHaveBeenCalled();
      expect(send('F7', { code: 'F7' }, 'keydown', prepare)).toBe(true);
      expect(local).toHaveBeenCalledTimes(1);
      expect(send('F7', { code: 'F7', isComposing: true }, 'keydown', prepare)).toBe(false);
      doc.dispatchEvent(new Event('compositionstart'));
      expect(send('F7', { code: 'F7' }, 'keydown', prepare)).toBe(false);
      doc.dispatchEvent(new Event('compositionend'));
      update({ protectedInput: true });
      expect(send('F7', { code: 'F7' }, 'keydown', prepare)).toBe(false);
      update({ protectedInput: false });
      expect(send('F7', { code: 'F7' }, 'keydown', event => { prepare(event); event.preventDefault(); })).toBe(true);
      expect(local).toHaveBeenCalledTimes(1);
    } finally { stop(); }
  });

  it('preserves only exact active release/repeat gestures ahead of local default activation', () => {
    const { send, stop, executed, update } = setup([
      binding('release', 'Up:Enter'), binding('repeat', 'Repeat:Space'), binding('modified', 'Up:Ctrl+F7'),
    ]);
    const fallback = vi.fn();
    const prepare = (event: KeyboardEvent) => deferUnclaimedKeyboardActivation(event, () => { event.preventDefault(); fallback(); });
    try {
      expect(send('Enter', { code: 'Enter' }, 'keydown', prepare)).toBe(true);
      expect(fallback).not.toHaveBeenCalled();
      expect(send('Enter', { code: 'Enter' }, 'keyup')).toBe(true);
      expect(send(' ', { code: 'Space' }, 'keydown', prepare)).toBe(true);
      expect(fallback).not.toHaveBeenCalled();
      expect(send(' ', { code: 'Space', repeat: true }, 'keydown', prepare)).toBe(true);
      send(' ', { code: 'Space' }, 'keyup');
      expect(executed).toEqual(['release','repeat']);
      expect(send('F7', { code: 'F7' }, 'keydown', prepare)).toBe(true);
      expect(fallback).toHaveBeenCalledTimes(1);
      send('F7', { code: 'F7' }, 'keyup');
      update({ scopes: ['canvas'] }); // No global candidate in this actual scope.
      expect(send('Enter', { code: 'Enter' }, 'keydown', prepare)).toBe(true);
      expect(fallback).toHaveBeenCalledTimes(2);
    } finally { stop(); }
  });

  it('dispatches matched chords and leaves normal browser/component input alone', () => {
    const { send, stop, executed, update } = setup([binding('sidebar', 'Mod+B'), binding('bare', 'K'), binding('tab', 'Tab')]);
    expect(send('b', { code: 'KeyB', ctrlKey: true })).toBe(true);
    send('b', { code: 'KeyB', ctrlKey: true }, 'keyup');
    expect(executed).toEqual(['sidebar']);
    update({ typing: true });
    expect(send('k', { code: 'KeyK' })).toBe(false);
    expect(send('Tab', { code: 'Tab' })).toBe(false);
    expect(executed).toEqual(['sidebar']);
    stop();
    expect(send('b', { code: 'KeyB', ctrlKey: true })).toBe(false);
  });

  it('dispatches an explicit Repeat after only the shared native-click veto, never for another cancellation', () => {
    const { send, stop, executed } = setup([binding('edit.repeat', 'Repeat:Enter')]);
    const down = () => send('Enter', { code: 'Enter' });
    const up = () => send('Enter', { code: 'Enter' }, 'keyup');
    const sharedVeto = (nativeEvent: KeyboardEvent) => {
      expect(suppressRepeatedButtonClick({ nativeEvent, defaultPrevented: false,
        preventDefault: () => nativeEvent.preventDefault() })).toBe(true);
    };
    const repeat = (before: (native: KeyboardEvent) => void) => send('Enter', { code: 'Enter', repeat: true }, 'keydown', before);

    expect(down()).toBe(false);
    expect(repeat(sharedVeto)).toBe(true);
    expect(executed).toEqual(['edit.repeat']);
    up();

    expect(down()).toBe(false);
    expect(repeat(event => event.preventDefault())).toBe(true);
    expect(repeat(sharedVeto)).toBe(true); // lost the original press when the other component took ownership
    expect(executed).toEqual(['edit.repeat']);
    up();

    expect(down()).toBe(false);
    expect(send('Enter', { code: 'Enter', repeat: true, isComposing: true }, 'keydown', event => {
      expect(suppressRepeatedButtonClick({ nativeEvent: event, defaultPrevented: false,
        preventDefault: () => event.preventDefault() })).toBe(false);
    })).toBe(false);
    expect(repeat(sharedVeto)).toBe(true);
    expect(executed).toEqual(['edit.repeat']);
    stop();
  });

  it('vetoes only native repeated clicks after other component, capture and engine ownership', () => {
    const { send, stop, executed, element, update } = setup([binding('repeat.button', 'Repeat:Mod+Enter')]);
    const raw = element('button');
    const key = (name: string, flags: Record<string, string | boolean | number>, target = raw,
      type = 'keydown', prepare?: (event: KeyboardEvent) => void) => send(name, flags, type, prepare, target);
    try {
      expect(key('Enter', { code: 'Enter' })).toBe(false);
      expect(key('Enter', { code: 'Enter', repeat: true })).toBe(true);
      key('Enter', { code: 'Enter' }, raw, 'keyup');
      expect(key(' ', { code: 'Space', repeat: true }, element('input', 'submit'))).toBe(true);
      expect(key(' ', { code: 'Space' }, raw, 'keyup')).toBe(false);
      expect(key('ArrowDown', { code: 'ArrowDown', repeat: true })).toBe(false);
      expect(key('Enter', { code: 'Enter', repeat: true }, element('other'))).toBe(false);
      expect(key('Enter', { code: 'Enter', repeat: true }, element('input', 'range'))).toBe(false);
      expect(key('Enter', { code: 'Enter', repeat: true }, raw, 'keydown', allowRepeatedButtonClick)).toBe(false);
      expect(key('Enter', { code: 'Enter', repeat: true, isComposing: true })).toBe(false);

      setShortcutCaptureActive(true);
      expect(key('Enter', { code: 'Enter', repeat: true })).toBe(false);
      setShortcutCaptureActive(false);
      update({ protectedInput: true });
      expect(key('Enter', { code: 'Enter', repeat: true })).toBe(false);
      update({ protectedInput: false });

      expect(key('Enter', { code: 'Enter', ctrlKey: true })).toBe(false);
      expect(key('Enter', { code: 'Enter', ctrlKey: true, repeat: true })).toBe(true);
      expect(executed).toEqual(['repeat.button']);
      key('Enter', { code: 'Enter', ctrlKey: true }, raw, 'keyup');
    } finally { setShortcutCaptureActive(false); stop(); }
  });

  it('abandons sequences across focus changes, protected input, and composition', () => {
    const { send, doc, stop, executed, update, changeScope } = setup([binding('sequence', 'Seq:Ctrl+K>>Ctrl+C')]);
    const first = () => {
      const consumed = send('k', { ctrlKey: true, code: 'KeyK' });
      send('k', { ctrlKey: true, code: 'KeyK' }, 'keyup');
      return consumed;
    };
    const last = () => {
      const consumed = send('c', { ctrlKey: true, code: 'KeyC' });
      send('c', { ctrlKey: true, code: 'KeyC' }, 'keyup');
      return consumed;
    };
    expect(first()).toBe(true);
    doc.dispatchEvent(new Event('compositionstart'));
    expect(last()).toBe(false);
    doc.dispatchEvent(new Event('compositionend'));
    expect(first()).toBe(true);
    doc.dispatchEvent(new Event('focusin'));
    expect(last()).toBe(false);
    expect(first()).toBe(true);
    changeScope();
    expect(last()).toBe(false);
    update({ protectedInput: true });
    expect(first()).toBe(false);
    expect(last()).toBe(false);
    update({ protectedInput: false });
    expect(first()).toBe(true);
    expect(last()).toBe(true);
    expect(executed).toEqual(['sequence']);
    stop();
  });

  it('keeps the prefix when both modifiers are released and repressed between strokes', () => {
    const { send, stop, executed } = setup([binding('settings', 'Seq:Mod+Alt+J>>Mod+Alt+K')]);
    const stroke = (key: string) => {
      send('Control', { code: 'ControlLeft', ctrlKey: true, altKey: false });
      send('Alt', { code: 'AltLeft', ctrlKey: true, altKey: true });
      const combo = { code: 'Key' + key.toUpperCase(), ctrlKey: true, altKey: true };
      expect(send(key, combo)).toBe(true);
      send(key, combo, 'keyup');
      send('Alt', { code: 'AltLeft', ctrlKey: true, altKey: false }, 'keyup');
      send('Control', { code: 'ControlLeft', ctrlKey: false, altKey: false }, 'keyup');
    };
    stroke('j');
    expect(executed).toEqual([]);
    stroke('k');
    expect(executed).toEqual(['settings']);
    stop();
  });

  it('isolates idle shortcut editors without intercepting UI input or carrying a pending sequence through them', () => {
    const { send, stop, executed } = setup([binding('sequence', 'Seq:K>>C'), binding('action', 'B')]);
    expect(send('k', { code: 'KeyK' })).toBe(true);
    send('k', { code: 'KeyK' }, 'keyup');
    const release = suspendWorkbenchShortcutInput();
    const releaseNested = suspendWorkbenchShortcutInput();
    try {
      expect(isShortcutCaptureActive()).toBe(false);
      expect(send('c', { code: 'KeyC' })).toBe(false);
      expect(send('Escape', { code: 'Escape' })).toBe(false);
      release();
      release(); // Old guards can be cleaned up more than once without unblocking a nested editor.
      expect(send('b', { code: 'KeyB' })).toBe(false);
      releaseNested();
      expect(send('c', { code: 'KeyC' })).toBe(false);
      send('c', { code: 'KeyC' }, 'keyup');
      expect(send('b', { code: 'KeyB' })).toBe(true);
      expect(executed).toEqual(['action']);
    } finally {
      releaseNested();
      release();
      stop();
    }
  });

  it('keeps native Tab, button activation and text editing inside the picker', () => {
    const bindings = [
      binding('plain-tab', 'Tab'), binding('shift-tab', 'Shift+Code:Tab'), binding('enter', 'Enter'),
      binding('space', 'Space'), binding('confirm', 'Mod+Enter'), binding('clipboard', 'Mod+C'), binding('cancel', 'Escape'),
    ].map(item => ({ ...item, scope: 'file-picker', allowWhileTyping: true, allowWithModal: true }));
    const { doc, send, stop, update, executed } = setup(bindings);
    try {
      update({ filePickerSessionId: 1, scopes: ['file-picker'], modal: true });
      expect(send('Tab', { code: 'Tab' })).toBe(false);
      expect(send('Tab', { code: 'Tab', shiftKey: true })).toBe(false);

      doc.activeElement = { closest: () => doc.activeElement } as unknown as Element;
      expect(send('Enter', { code: 'Enter' })).toBe(false);
      expect(send(' ', { code: 'Space' })).toBe(false);
      doc.activeElement = null;
      expect(send('Enter', { code: 'Enter' })).toBe(true);
      send('Enter', { code: 'Enter' }, 'keyup');

      update({ typing: true });
      expect(send('c', { code: 'KeyC', ctrlKey: true })).toBe(false);
      expect(send('Enter', { code: 'Enter' })).toBe(false);
      expect(send('Enter', { code: 'Enter', ctrlKey: true, isComposing: true })).toBe(false);
      expect(send('Enter', { code: 'Enter', ctrlKey: true })).toBe(true);
      send('Enter', { code: 'Enter', ctrlKey: true }, 'keyup');
      expect(send('Escape', { code: 'Escape', keyCode: 229 })).toBe(false);
      expect(send('Escape', { code: 'Escape' })).toBe(true);
      expect(executed).toEqual(['enter', 'confirm', 'cancel']);
    } finally { stop(); }
  });

  it('does not consume a sequence prefix or a layout alias for a native picker editing chord', () => {
    const bindings = [binding('refresh', 'Ctrl+A'), binding('reserved-step', 'Seq:Ctrl+K>>Ctrl+C'),
      binding('physical', 'Ctrl+Code:KeyA'), binding('alternative', 'Ctrl+F8')]
      .map(item => ({ ...item, scope: 'file-picker', allowWhileTyping: true, priority: item.id === 'refresh' ? 100 : 0 }));
    const { send, stop, update, executed } = setup(bindings);
    try {
      update({ filePickerSessionId: 1, scopes: ['file-picker'], modal: true });
      expect(send('a', { code: 'KeyA', ctrlKey: true })).toBe(true);
      send('a', { code: 'KeyA', ctrlKey: true }, 'keyup');
      update({ typing: true });
      expect(send('a', { code: 'KeyA', ctrlKey: true })).toBe(false);
      expect(send('k', { code: 'KeyK', ctrlKey: true })).toBe(false);
      send('k', { code: 'KeyK', ctrlKey: true }, 'keyup');
      expect(send('q', { code: 'KeyA', ctrlKey: true })).toBe(true);
      send('q', { code: 'KeyA', ctrlKey: true }, 'keyup');
      expect(send('F8', { code: 'F8', ctrlKey: true })).toBe(true);
      expect(executed).toEqual(['refresh', 'physical', 'alternative']);
    } finally { stop(); }
  });

  it('does not reserve native Tab for unrelated workbench views', () => {
    const { send, stop, executed } = setup([binding('ordinary-tab', 'Tab')]);
    try {
      expect(send('Tab', { code: 'Tab' })).toBe(true);
      expect(executed).toEqual(['ordinary-tab']);
    } finally { stop(); }
  });

  it('ignores composition/AltGraph even if their modifier flags resemble a shortcut', () => {
    const { send, stop, executed } = setup([binding('unsafe', 'Ctrl+Alt+E')]);
    expect(send('e', { ctrlKey: true, altKey: true, altGraph: true })).toBe(false);
    expect(send('e', { ctrlKey: true, altKey: true, isComposing: true })).toBe(false);
    expect(send('e', { ctrlKey: true, altKey: true, keyCode: 229 })).toBe(false);
    expect(executed).toEqual([]);
    stop();
  });
});
