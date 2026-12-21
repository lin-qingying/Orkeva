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
