import { describe, expect, it, vi } from 'vitest';
import { consumeRepeatedNativeActivation } from './native-activation';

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
