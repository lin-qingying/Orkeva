import { afterEach, describe, expect, it, vi } from 'vitest';
import { startGestureCapture } from './gesture-capture';

function key(host: EventTarget, type: string, key: string, extra: Record<string, unknown> = {}) {
  const event = Object.assign(new Event(type, { cancelable: true }), { key, code: key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...extra });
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
