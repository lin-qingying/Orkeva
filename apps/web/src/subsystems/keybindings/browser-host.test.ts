import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachBrowserShortcuts } from './browser-host';
import type { EffectiveKeybinding } from './keymap';
import { isShortcutCaptureActive, suspendWorkbenchShortcutInput } from './recording';
import type { WorkbenchShortcutContext } from './runtime';

function binding(id: string, combo: string): EffectiveKeybinding {
  return { id, commandId: id, combo, scope: 'global', source: 'default', sourceRank: 0 };
}
const context: WorkbenchShortcutContext = {
  values: {}, scopes: ['global'], typing: false, preview: false, modal: false, via: 'shortcut', protectedInput: false,
};
function setup(bindings: EffectiveKeybinding[]) {
  const doc = Object.assign(new EventTarget(), { activeElement: null, visibilityState: 'visible' });
  const win = Object.assign(new EventTarget(), { document: doc, performance, setTimeout, clearTimeout });
  const executed: string[] = [];
  let current = context;
  let epoch = 'one';
  const stop = attachBrowserShortcuts({
    win: win as unknown as Window, platform: 'other', tapTimeoutMs: 300,
    snapshot: () => ({ context: current, bindings, epoch }),
    isEnabled: () => true, execute: item => executed.push(item.id),
  });
  const send = (key: string, flags: Record<string, string | boolean | number> = {}, type = 'keydown') => {
    const event = new Event(type, { cancelable: true });
    Object.assign(event, { key, getModifierState: (name: string) => name === 'AltGraph' && flags.altGraph === true, ...flags });
    win.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { doc, win, stop, send, executed, update: (patch: Partial<WorkbenchShortcutContext>) => { current = { ...current, ...patch }; }, changeScope: () => { epoch += '1'; } };
}
afterEach(() => { vi.useRealTimers(); });

describe('browser shortcut adapter', () => {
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

  it('ignores composition/AltGraph even if their modifier flags resemble a shortcut', () => {
    const { send, stop, executed } = setup([binding('unsafe', 'Ctrl+Alt+E')]);
    expect(send('e', { ctrlKey: true, altKey: true, altGraph: true })).toBe(false);
    expect(send('e', { ctrlKey: true, altKey: true, isComposing: true })).toBe(false);
    expect(send('e', { ctrlKey: true, altKey: true, keyCode: 229 })).toBe(false);
    expect(executed).toEqual([]);
    stop();
  });
});
