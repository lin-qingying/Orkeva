import { describe, expect, it, vi } from 'vitest';
import { consumeOwnedEscape, consumeRepeatedNativeActivation } from './native-activation';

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
