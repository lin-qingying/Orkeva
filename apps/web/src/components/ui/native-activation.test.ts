import { describe, expect, it, vi } from 'vitest';
import { consumeOwnedEscape, consumeRepeatedNativeActivation, suppressRepeatedButtonClick, takeSuppressedButtonClick } from './native-activation';

describe('native popup activation', () => {
  it.each(['Enter', ' '])('blocks the next repeat of %j but leaves the first native press', key => {
    const event = { key, repeat: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(consumeRepeatedNativeActivation(event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
    expect(consumeRepeatedNativeActivation({ ...event, repeat: true })).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });

  it.each(['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Tab', 'Escape'])('does not consume %s', key => {
    const event = { key, repeat: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(consumeRepeatedNativeActivation(event)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });
});

function buttonKey(init: Partial<KeyboardEvent> = {}, type = 'keydown') {
  const nativeEvent = Object.assign(new Event(type, { cancelable: true }), {
    key: 'Enter', repeat: true, getModifierState: () => false, ...init,
  }) as KeyboardEvent;
  return { nativeEvent, defaultPrevented: false, preventDefault: () => nativeEvent.preventDefault() };
}

describe('ordinary native button activation', () => {
  it.each(['Enter', ' '])('vetoes only the repeated native click for %j, with one-event ownership', key => {
    const event = buttonKey({ key });
    expect(suppressRepeatedButtonClick(event)).toBe(true);
    expect(event.nativeEvent.defaultPrevented).toBe(true);
    expect(event.nativeEvent.cancelBubble).toBe(false);
    expect(takeSuppressedButtonClick(event.nativeEvent)).toBe(true);
    expect(takeSuppressedButtonClick(event.nativeEvent)).toBe(false);
  });

  it('does not claim first presses, Space release, arrow repeats, protected composition, or earlier decisions', () => {
    for (const event of [
      buttonKey({ repeat: false }), buttonKey({ key: ' ' }, 'keyup'), buttonKey({ key: 'ArrowDown' }),
      buttonKey({ isComposing: true }), buttonKey({ keyCode: 229 }), buttonKey({ getModifierState: key => key === 'AltGraph' }),
    ]) {
      expect(suppressRepeatedButtonClick(event)).toBe(false);
      expect(event.nativeEvent.defaultPrevented).toBe(false);
      expect(takeSuppressedButtonClick(event.nativeEvent)).toBe(false);
    }
    const prior = buttonKey();
    prior.nativeEvent.preventDefault();
    expect(suppressRepeatedButtonClick(prior)).toBe(false);
    expect(takeSuppressedButtonClick(prior.nativeEvent)).toBe(false);
  });
});

describe('owned Escape dismissal', () => {
  it('prevents every owned Escape while advancing only the first press', () => {
    const event = { repeat: false, preventDefault: vi.fn(), stopPropagation: vi.fn(), stopImmediatePropagation: vi.fn() };
    expect(consumeOwnedEscape(event)).toBe(true);
    expect(consumeOwnedEscape({ ...event, repeat: true })).toBe(false);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(event.stopImmediatePropagation).toHaveBeenCalledTimes(2);
    expect(event.stopPropagation).not.toHaveBeenCalled();
  });

  it('also contains Escape from a React-owned target', () => {
    const event = { repeat: true, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    expect(consumeOwnedEscape(event)).toBe(false);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(event.stopPropagation).toHaveBeenCalledOnce();
  });
});
