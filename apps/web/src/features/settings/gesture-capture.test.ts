import { afterEach, describe, expect, it, vi } from 'vitest';
import { startGestureCapture } from './gesture-capture';

function key(host: EventTarget, type: string, key: string, extra: Record<string, unknown> = {}) {
  const { timeStamp, ...fields } = extra;
  const event = Object.assign(new Event(type, { cancelable: true }), { key, code: key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...fields });
  if (typeof timeStamp === 'number') Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  host.dispatchEvent(event); return event;
}
function setup() {
  const host = new EventTarget(), step = vi.fn(), cancel = vi.fn();
  const stop = startGestureCapture(host, { step, cancel, preview: vi.fn() }, 200, false);
  return { host, step, cancel, stop };
}
describe('the Settings gesture recorder', () => {
  afterEach(() => vi.useRealTimers());
  it('records modifier chords from the modifier flags even with sticky keys; records only once', () => {
    const { host, step, stop } = setup();
    expect(key(host, 'keydown', 'k', { ctrlKey: true }).defaultPrevented).toBe(true);
    key(host, 'keydown', 'k', { ctrlKey: true, repeat: true }); key(host, 'keyup', 'k');
    expect(step.mock.calls).toEqual([['Mod+K']]); stop();
    expect(key(host, 'keydown', 'z').defaultPrevented).toBe(false);
  });
  it('does not consume composition, dead keys or AltGr, and drops pending taps on composition', () => {
    vi.useFakeTimers(); const { host, step, stop } = setup(); key(host, 'keydown', 'q'); key(host, 'keyup', 'q');
    host.dispatchEvent(new Event('compositionstart'));
    expect(key(host, 'keydown', 'Enter').defaultPrevented).toBe(false);
    host.dispatchEvent(new Event('compositionend'));
    for (const data of [{ key: 'Dead' }, { key: 'Process' }, { key: '@', getModifierState: () => true }, { key: 'x', keyCode: 229 }]) {
      expect(key(host, 'keydown', data.key, data).defaultPrevented).toBe(false);
    }
    vi.advanceTimersByTime(500); expect(step).not.toHaveBeenCalled(); stop();
  });
  it('records physical codes independent of logical keyboard layout and distinguishes the numpad', () => {
    const host = new EventTarget(), step = vi.fn();
    const stop = startGestureCapture(host, { step, cancel: vi.fn(), preview: vi.fn() }, 200, false, true);
    key(host, 'keydown', 'z', { code: 'KeyY' }); key(host, 'keyup', 'z', { code: 'KeyY' });
    key(host, 'keydown', 'Enter', { code: 'NumpadEnter' }); key(host, 'keyup', 'Enter', { code: 'NumpadEnter' });
    expect(step.mock.calls).toEqual([['Code:KeyY'], ['Code:NumpadEnter']]); stop();
  });
  it('cancels on blur or Escape, clearing timers; Tab cancels without trapping focus', () => {
    vi.useFakeTimers();
    for (const action of ['blur', 'Escape', 'Tab']) {
      const { host, step, cancel } = setup(); key(host, 'keydown', 'g'); key(host, 'keyup', 'g');
      if (action === 'blur') host.dispatchEvent(new Event('blur')); else expect(key(host, 'keydown', action).defaultPrevented).toBe(action === 'Escape');
      expect(cancel).toHaveBeenCalledOnce(); vi.advanceTimersByTime(500); expect(step).not.toHaveBeenCalled();
    }
  });
  it('records consecutive taps or an ordered non-modifier chord but not both', () => {
    vi.useFakeTimers(); const { host, step, stop } = setup();
    for (let i = 0; i < 2; i++) { key(host, 'keydown', 'Shift', { shiftKey: true }); key(host, 'keyup', 'Shift'); }
    vi.advanceTimersByTime(250);
    key(host, 'keydown', 'j'); key(host, 'keydown', 'k'); key(host, 'keyup', 'j'); key(host, 'keyup', 'k');
    vi.advanceTimersByTime(250); expect(step.mock.calls).toEqual([['Tap:2:Shift'], ['J+K']]); stop();
  });
});

describe('focused desktop recording', () => {
  const focused = (tap = false) => {
    const host = new EventTarget(), step = vi.fn(), preview = vi.fn(), accept = vi.fn(), cancel = vi.fn();
    const stop = startGestureCapture(host, { step, preview, accept, cancel }, 200, false, false,
      { tap, pauseOnBlur: true });
    return { host, step, preview, accept, cancel, stop };
  };

  it('commits consecutive strokes before a shared modifier is released', () => {
    const { host, step, stop } = focused();
    key(host, 'keydown', 'Control', { ctrlKey: true });
    key(host, 'keydown', 'k', { ctrlKey: true });
    key(host, 'keyup', 'k', { ctrlKey: true });
    expect(step.mock.calls).toEqual([['Mod+K']]);
    key(host, 'keydown', 'c', { ctrlKey: true });
    key(host, 'keyup', 'c', { ctrlKey: true });
    key(host, 'keyup', 'Control');
    expect(step.mock.calls).toEqual([['Mod+K'], ['Mod+C']]);
    stop();
  });

  it('commits a simultaneous chord only after the last base key was released', () => {
    const { host, step, stop } = focused();
    key(host, 'keydown', 'j');
    key(host, 'keydown', 'k');
    key(host, 'keyup', 'j');
    expect(step).not.toHaveBeenCalled();
    key(host, 'keyup', 'k');
    expect(step.mock.calls).toEqual([['J+K']]);
    stop();
  });

  it('reserves plain Enter and Escape while permitting modified and numpad keys', () => {
    const { host, step, accept, cancel, stop } = focused();
    expect(key(host, 'keydown', 'Enter').defaultPrevented).toBe(true);
    key(host, 'keydown', 'Enter', { repeat: true });
    expect(accept).toHaveBeenCalledOnce();
    expect(key(host, 'keydown', 'Escape').defaultPrevented).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    key(host, 'keydown', 'Escape', { ctrlKey: true });
    key(host, 'keyup', 'Escape', { ctrlKey: true });
    key(host, 'keydown', 'Enter', { code: 'NumpadEnter', location: 3 });
    key(host, 'keyup', 'Enter', { code: 'NumpadEnter', location: 3 });
    expect(step.mock.calls).toEqual([['Mod+Escape'], ['NumpadEnter']]);
    stop();
  });


  it('does not submit the old draft while a stroke is held or a tap awaits finalization', () => {
    vi.useFakeTimers();
    const { host, step, accept, stop } = focused(true);
    key(host, 'keydown', 'g');
    key(host, 'keydown', 'Enter');
    expect(accept).not.toHaveBeenCalled();
    expect(step).not.toHaveBeenCalled();
    key(host, 'keyup', 'g');
    key(host, 'keydown', 'g');
    key(host, 'keyup', 'g');
    key(host, 'keydown', 'Enter');
    expect(step.mock.calls).toEqual([['Tap:2:G']]);
    expect(accept).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(step).toHaveBeenCalledOnce();
    key(host, 'keydown', 'Enter');
    expect(accept).toHaveBeenCalledOnce();
    stop();
  });

  it('lets Tab and Shift+Tab navigate and discards partial keys on Tab or blur', () => {
    const { host, step, cancel, stop } = focused();
    key(host, 'keydown', 'a');
    expect(key(host, 'keydown', 'Tab').defaultPrevented).toBe(false);
    expect(key(host, 'keyup', 'a').defaultPrevented).toBe(false);
    key(host, 'keydown', 'b');
    expect(key(host, 'keydown', 'Tab', { shiftKey: true }).defaultPrevented).toBe(false);
    key(host, 'keyup', 'b');
    key(host, 'keydown', 'f');
    host.dispatchEvent(new Event('blur'));
    key(host, 'keyup', 'f');
    expect(cancel).not.toHaveBeenCalled();
    expect(step).not.toHaveBeenCalled();
    key(host, 'keydown', 'g');
    key(host, 'keyup', 'g');
    expect(step.mock.calls).toEqual([['G']]);
    stop();
  });

  it('leaves composition and AltGr untouched, clears transient keys, and keeps completed steps', () => {
    const { host, step, accept, stop } = focused();
    key(host, 'keydown', 'a');
    key(host, 'keyup', 'a');
    key(host, 'keydown', 'x');
    host.dispatchEvent(new Event('compositionstart'));
    expect(key(host, 'keydown', 'Enter').defaultPrevented).toBe(false);
    host.dispatchEvent(new Event('compositionend'));
    key(host, 'keyup', 'x');
    expect(key(host, 'keydown', 'q', { getModifierState: (name: string) => name === 'AltGraph' }).defaultPrevented).toBe(false);
    expect(accept).not.toHaveBeenCalled();
    expect(step.mock.calls).toEqual([['A']]);
    stop();
  });

  it('suppresses only the matching secondary mouse action within the capture surface', () => {
    vi.useFakeTimers();
    const { host, step, stop } = focused();
    const outside = new EventTarget();
    const mouse = (target: EventTarget, type: string, button: number) => {
      const event = Object.assign(new Event(type, { cancelable: true }), { button });
      target.dispatchEvent(event);
      return event;
    };
    expect(mouse(outside, 'mousedown', 1).defaultPrevented).toBe(false);
    expect(mouse(host, 'mousedown', 0).defaultPrevented).toBe(false);
    expect(mouse(host, 'mousedown', 2).defaultPrevented).toBe(true);
    expect(mouse(host, 'contextmenu', 2).defaultPrevented).toBe(true);
    expect(mouse(host, 'auxclick', 1).defaultPrevented).toBe(false);
    expect(step).not.toHaveBeenCalled();
    mouse(host, 'mouseup', 2);
    expect(mouse(host, 'auxclick', 2).defaultPrevented).toBe(true);
    vi.runAllTimers();
    expect(step.mock.calls).toEqual([['Mouse:Right']]);
    stop();
  });
});

describe('automatic isolated cycles', () => {
  afterEach(() => vi.useRealTimers());
  const setupCycles = (physical = false, allowRepeat = true, delayed = false) => {
    const host = new EventTarget(), step = vi.fn(), preview = vi.fn(), accept = vi.fn(), cancel = vi.fn();
    const stop = startGestureCapture(host, { step, preview, accept, cancel }, 200, false, physical,
      { tap: delayed, allowRepeat, pauseOnBlur: true });
    return { host, step, preview, accept, cancel, stop };
  };
  const press = (host: EventTarget, value: string, at: number, props: Record<string, unknown> = {}) => {
    key(host, 'keydown', value, { ...props, timeStamp: at });
    key(host, 'keyup', value, { ...props, timeStamp: at + 20 });
  };

  it('publishes the first ordinary key immediately and progressively upgrades the same burst, including Enter', () => {
    const { host, step, accept, stop } = setupCycles();
    press(host, 'g', 0, { code: 'KeyG' });
    expect(step.mock.calls).toEqual([['G']]);
    press(host, 'g', 100, { code: 'KeyG' });
    expect(step.mock.calls).toEqual([['G'], ['Tap:2:G']]);
    press(host, 'g', 180, { code: 'KeyG' });
    key(host, 'keydown', 'Enter', { timeStamp: 201 });
    expect(step.mock.calls).toEqual([['G'], ['Tap:2:G'], ['Tap:3:G']]);
    expect(accept).toHaveBeenCalledOnce();
    expect(step.mock.invocationCallOrder.at(-1)).toBeLessThan(accept.mock.invocationCallOrder[0]!);
    stop();
  });

  it('ignores a held key from an earlier action, then records independent physical press/release cycles', () => {
    const { host, step, accept, stop } = setupCycles(true);
    expect(key(host, 'keydown', 'Enter', { code: 'Enter', repeat: true, timeStamp: 0 }).defaultPrevented).toBe(true);
    key(host, 'keyup', 'Enter', { code: 'Enter', timeStamp: 20 });
    expect(key(host, 'keydown', 'q', { code: 'KeyA', repeat: true, timeStamp: 30 }).defaultPrevented).toBe(true);
    key(host, 'keyup', 'q', { code: 'KeyA', timeStamp: 40 });
    expect(step).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    press(host, 'q', 60, { code: 'KeyA' });
    press(host, 'a', 110, { code: 'KeyA' });
    expect(step.mock.calls).toEqual([['Code:KeyA'], ['Tap:2:Code:KeyA']]);
    stop();
  });

  it('does not replace the draft after one bare modifier and Enter can still confirm it', () => {
    const { host, step, accept, stop } = setupCycles();
    press(host, 'Shift', 0, { code: 'ShiftLeft', shiftKey: true });
    expect(step).not.toHaveBeenCalled();
    key(host, 'keydown', 'Enter', { timeStamp: 50 });
    expect(accept).toHaveBeenCalledOnce();
    press(host, 'Shift', 100, { code: 'ShiftLeft', shiftKey: true });
    expect(step).not.toHaveBeenCalled();
    press(host, 'Shift', 160, { code: 'ShiftRight', shiftKey: true });
    expect(step.mock.calls).toEqual([['Tap:2:Shift']]);
    stop();
  });

  it('requires the same physical side and generalizes the same recognition to non-US physical keys', () => {
    const { host, step, stop } = setupCycles(true);
    press(host, 'Shift', 0, { code: 'ShiftLeft', shiftKey: true });
    press(host, 'Shift', 45, { code: 'ShiftRight', shiftKey: true });
    expect(step.mock.calls).toEqual([['Code:ShiftLeft'], ['Code:ShiftRight']]);
    press(host, 'Shift', 90, { code: 'ShiftRight', shiftKey: true });
    press(host, 'q', 170, { code: 'KeyA' });
    press(host, 'a', 240, { code: 'KeyA' });
    expect(step.mock.calls).toEqual([
      ['Code:ShiftLeft'], ['Code:ShiftRight'], ['Tap:2:Code:ShiftRight'], ['Code:KeyA'], ['Tap:2:Code:KeyA'],
    ]);
    stop();
  });

  it('records two overlapping physical modifiers as one chord, then permits an independent press', () => {
    const { host, step, stop } = setupCycles(true);
    key(host, 'keydown', 'Shift', { timeStamp: 0, code: 'ShiftLeft', shiftKey: true });
    key(host, 'keydown', 'Shift', { timeStamp: 20, code: 'ShiftRight', shiftKey: true });
    key(host, 'keyup', 'Shift', { timeStamp: 30, code: 'ShiftRight', shiftKey: true });
    key(host, 'keyup', 'Shift', { timeStamp: 40, code: 'ShiftLeft' });
    expect(step.mock.calls).toEqual([['Code:ShiftLeft+Code:ShiftRight']]);
    press(host, 'Shift', 70, { code: 'ShiftLeft', shiftKey: true });
    expect(step.mock.calls).toEqual([['Code:ShiftLeft+Code:ShiftRight'], ['Code:ShiftLeft']]);
    stop();
  });

  it.each(['modifier-first', 'modifier-last'] as const)('preserves side-specific physical identity in %s chords and subsequent strokes', order => {
    const { host, step, preview, stop } = setupCycles(true);
    const ctrl = { code: 'ControlRight', ctrlKey: true };
    if (order === 'modifier-first') key(host, 'keydown', 'Control', { ...ctrl, timeStamp: 0 });
    key(host, 'keydown', 'k', { code: 'KeyK', ctrlKey: order === 'modifier-first', timeStamp: 10 });
    if (order === 'modifier-last') key(host, 'keydown', 'Control', { ...ctrl, timeStamp: 15 });
    expect(preview).toHaveBeenLastCalledWith('Code:ControlRight+Code:KeyK');
    key(host, 'keyup', 'k', { ...ctrl, code: 'KeyK', timeStamp: 20 });
    key(host, 'keydown', 'c', { ...ctrl, code: 'KeyC', timeStamp: 30 });
    key(host, 'keyup', 'c', { ...ctrl, code: 'KeyC', timeStamp: 40 });
    key(host, 'keyup', 'Control', { code: 'ControlRight', timeStamp: 50 });
    expect(step.mock.calls).toEqual([['Code:ControlRight+Code:KeyK'], ['Code:ControlRight+Code:KeyC']]);
    stop();
  });

  it('captures a held physical modifier even outside the tap interval and never guesses an unseen modifier side', () => {
    const { host, step, stop } = setupCycles(true);
    key(host, 'keydown', 'Control', { code: 'ControlLeft', ctrlKey: true, timeStamp: 0 });
    key(host, 'keyup', 'Control', { code: 'ControlLeft', timeStamp: 300 });
    key(host, 'keydown', 'k', { code: 'KeyK', ctrlKey: true, timeStamp: 350 });
    key(host, 'keyup', 'k', { code: 'KeyK', ctrlKey: true, timeStamp: 380 });
    expect(step.mock.calls).toEqual([['Code:ControlLeft'], ['Mod+Code:KeyK']]);
    stop();
  });

  it('captures a multi-modifier gesture once without turning constituent releases into taps', () => {
    const { host, step, preview, stop } = setupCycles();
    key(host, 'keydown', 'Alt', { code: 'AltLeft', altKey: true, timeStamp: 0 });
    key(host, 'keydown', 'Shift', { code: 'ShiftRight', shiftKey: true, altKey: true, timeStamp: 10 });
    key(host, 'keydown', 'Control', { code: 'ControlLeft', ctrlKey: true, shiftKey: true, altKey: true, timeStamp: 20 });
    expect(preview).toHaveBeenLastCalledWith('Mod+Shift+Alt');
    key(host, 'keyup', 'Shift', { code: 'ShiftRight', ctrlKey: true, altKey: true, timeStamp: 30 });
    key(host, 'keyup', 'Control', { code: 'ControlLeft', altKey: true, timeStamp: 40 });
    expect(step).not.toHaveBeenCalled();
    key(host, 'keyup', 'Alt', { code: 'AltLeft', timeStamp: 50 });
    expect(step.mock.calls).toEqual([['Mod+Shift+Alt']]);
    stop();
  });

  it('uses press-to-press time, discards long modifier holds and never counts autorepeat as a tap', () => {
    const { host, step, stop } = setupCycles();
    key(host, 'keydown', 'a', { timeStamp: 0 });
    key(host, 'keyup', 'a', { timeStamp: 175 });
    press(host, 'a', 200);
    expect(step.mock.calls).toEqual([['A'], ['A']]);
    key(host, 'keydown', 'Shift', { timeStamp: 250, code: 'ShiftLeft', shiftKey: true });
    key(host, 'keyup', 'Shift', { timeStamp: 500, code: 'ShiftLeft' });
    press(host, 'Shift', 530, { code: 'ShiftLeft', shiftKey: true });
    key(host, 'keydown', 'Shift', { timeStamp: 565, code: 'ShiftLeft', shiftKey: true });
    key(host, 'keydown', 'Shift', { timeStamp: 575, code: 'ShiftLeft', shiftKey: true, repeat: true });
    key(host, 'keyup', 'Shift', { timeStamp: 585, code: 'ShiftLeft' });
    expect(step.mock.calls).toEqual([['A'], ['A']]);
    stop();
  });

  it('never seeds a tap from a chord or from overlapping modifier releases', () => {
    const { host, step, stop } = setupCycles();
    key(host, 'keydown', 'Shift', { timeStamp: 0, code: 'ShiftLeft', shiftKey: true });
    key(host, 'keydown', 'k', { timeStamp: 10, shiftKey: true });
    key(host, 'keyup', 'k', { timeStamp: 20, shiftKey: true });
    key(host, 'keyup', 'Shift', { timeStamp: 30, code: 'ShiftLeft' });
    expect(step.mock.calls).toEqual([['Shift+K']]);
    press(host, 'Shift', 70, { code: 'ShiftLeft', shiftKey: true });
    key(host, 'keydown', 'Shift', { timeStamp: 100, code: 'ShiftLeft', shiftKey: true });
    key(host, 'keydown', 'Control', { timeStamp: 110, code: 'ControlLeft', ctrlKey: true, shiftKey: true });
    key(host, 'keyup', 'Control', { timeStamp: 120, code: 'ControlLeft', shiftKey: true });
    key(host, 'keyup', 'Shift', { timeStamp: 130, code: 'ShiftLeft' });
    press(host, 'Shift', 160, { code: 'ShiftLeft', shiftKey: true });
    expect(step.mock.calls).toEqual([['Shift+K'], ['Mod+Shift']]);
    stop();
  });

  it.each(['blur', 'compositionstart', 'AltGraph', 'Tab', 'Escape'])('resets automatic capture on %s', (interruption) => {
    const { host, step, stop } = setupCycles();
    press(host, 'Shift', 0, { code: 'ShiftLeft', shiftKey: true });
    if (interruption === 'blur' || interruption === 'compositionstart') {
      host.dispatchEvent(new Event(interruption));
      if (interruption === 'compositionstart') host.dispatchEvent(new Event('compositionend'));
    } else key(host, 'keydown', interruption, { timeStamp: 30 });
    press(host, 'Shift', 70, { code: 'ShiftLeft', shiftKey: true });
    expect(step).not.toHaveBeenCalled();
    stop();
  });

  it('keeps explicit sequence slots ordinary; the same key can intentionally be used in two slots', () => {
    const { host, step, stop } = setupCycles(false, false);
    press(host, 'g', 0);
    press(host, 'g', 65);
    press(host, 'Shift', 100, { code: 'ShiftLeft', shiftKey: true });
    press(host, 'Shift', 160, { code: 'ShiftLeft', shiftKey: true });
    expect(step.mock.calls).toEqual([['G'], ['G']]);
    stop();
  });

  it('holds reverse-search results until the same isolated burst completes', () => {
    vi.useFakeTimers();
    const { host, step, stop } = setupCycles(false, false, true);
    press(host, 'g', 0);
    vi.advanceTimersByTime(60);
    press(host, 'g', 60);
    expect(step).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(step.mock.calls).toEqual([['Tap:2:G']]);
    stop();
  });
});
