import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MultiTapDetector, type TapKeyEvent } from './multi-tap';
import { canonicalCombo, tapComboForCount, tapKeyToken, tapComboParts } from './registry';

function tap(key: string, overrides: Partial<TapKeyEvent> = {}): TapKeyEvent {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...overrides };
}

describe('MultiTapDetector', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires a double tap immediately when no higher tap count is bound', () => {
    const onGesture = vi.fn();
    const detector = new MultiTapDetector({ onGesture });
    expect(detector.handleKeyDown(tap('Shift'), 1000)).toBeNull();
    expect(detector.handleKeyDown(tap('Shift'), 1200)).toBe('Tap:2:Shift');
    expect(onGesture).not.toHaveBeenCalled();
  });

  it('supports triple and quadruple taps on any key when configured', () => {
    const onGesture = vi.fn();
    // With Tap:3:F bound, count 2 waits; count 3 fires immediately on its third press.
    const detector = new MultiTapDetector({
      shouldWaitForMore: (key, count) => (key === 'F' && count < 3) || (key === 'G' && count < 4),
      onGesture,
    });
    expect(detector.handleKeyDown(tap('f'), 1000)).toBeNull();
    expect(detector.handleKeyDown(tap('f'), 1100)).toBeNull();
    expect(detector.handleKeyDown(tap('f'), 1200)).toBe('Tap:3:F');
    expect(onGesture).not.toHaveBeenCalled();

    expect(detector.handleKeyDown(tap('G'), 2000)).toBeNull();
    expect(detector.handleKeyDown(tap('G'), 2050)).toBeNull();
    expect(detector.handleKeyDown(tap('G'), 2100)).toBeNull();
    expect(detector.handleKeyDown(tap('G'), 2150)).toBe('Tap:4:G');
    expect(onGesture).not.toHaveBeenCalled();
  });

  it('emits the highest tapped count after the pause even when a higher count is bound', () => {
    const onGesture = vi.fn();
    const detector = new MultiTapDetector({
      intervalMs: 300,
      shouldWaitForMore: () => true,
      onGesture,
    });
    detector.handleKeyDown(tap('a'), 0);
    detector.handleKeyDown(tap('a'), 100);
    expect(onGesture).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(onGesture).toHaveBeenLastCalledWith('Tap:2:A', 2, 'A');
  });

  it('flushes a pending burst when another key starts', () => {
    const onGesture = vi.fn();
    const detector = new MultiTapDetector({ shouldWaitForMore: () => true, onGesture });
    detector.handleKeyDown(tap('a'), 0);
    detector.handleKeyDown(tap('a'), 100);
    detector.handleKeyDown(tap('b'), 200);
    expect(onGesture).toHaveBeenLastCalledWith('Tap:2:A', 2, 'A');
  });

  it('emits single bare taps only when requested and never for a lone Shift', () => {
    const onGesture = vi.fn();
    const detector = new MultiTapDetector({ emitSingleTap: true, onGesture });
    detector.handleKeyDown(tap('f'), 0);
    vi.advanceTimersByTime(400);
    expect(onGesture).toHaveBeenLastCalledWith('F', 1, 'F');

    onGesture.mockClear();
    detector.handleKeyDown(tap('Shift'), 0);
    vi.advanceTimersByTime(400);
    expect(onGesture).not.toHaveBeenCalled();
  });

  it('ignores repeat, modifier combos, and Shift+key presses', () => {
    const onGesture = vi.fn();
    const detector = new MultiTapDetector({ onGesture });
    expect(detector.handleKeyDown(tap('F', { repeat: true }), 0)).toBeNull();
    expect(detector.handleKeyDown(tap('F', { ctrlKey: true }), 100)).toBeNull();
    expect(detector.handleKeyDown(tap('F', { metaKey: true }), 200)).toBeNull();
    expect(detector.handleKeyDown(tap('F', { altKey: true }), 300)).toBeNull();
    // Shift+K is a chord, not two bare taps.
    detector.handleKeyDown(tap('Shift'), 1000);
    expect(detector.handleKeyDown(tap('K', { shiftKey: true }), 1100)).toBeNull();
    vi.advanceTimersByTime(400);
    expect(onGesture).not.toHaveBeenCalled();
  });

  it('starts a fresh burst after an immediate gesture', () => {
    const detector = new MultiTapDetector({ onGesture: vi.fn() });
    expect(detector.handleKeyDown(tap('S'), 0)).toBeNull();
    expect(detector.handleKeyDown(tap('S'), 100)).toBe('Tap:2:S');
    expect(detector.handleKeyDown(tap('S'), 200)).toBeNull();
    expect(detector.handleKeyDown(tap('S'), 300)).toBe('Tap:2:S');
  });
});

describe('multi-tap combo tokens', () => {
  it('builds and parses Tap:<Count>:<Key> tokens for any count and key', () => {
    expect(tapComboForCount(2, 'Shift')).toBe('Tap:2:Shift');
    expect(tapComboForCount(3, 'F')).toBe('Tap:3:F');
    expect(tapComboForCount(10, 'Space')).toBe('Tap:10:Space');
    expect(tapComboParts('Tap:3:F')).toEqual({ count: 3, key: 'F' });
    expect(tapComboParts('Tap:12:Tab')).toEqual({ count: 12, key: 'Tab' });
    expect(tapComboParts('Mod+K')).toBeNull();
  });

  it('normalizes keys and rejects non-tappable modifiers', () => {
    expect(tapKeyToken('x')).toBe('X');
    expect(tapKeyToken(' ')).toBe('Space');
    expect(tapKeyToken('+')).toBe('Plus');
    expect(tapKeyToken('F1')).toBe('F1');
    expect(tapKeyToken('Control')).toBeNull();
    expect(tapKeyToken('Meta')).toBeNull();
    expect(tapKeyToken('Alt')).toBeNull();
  });

  it('round-trips through canonicalCombo and migrates legacy tokens', () => {
    expect(canonicalCombo('tap:3:f')).toBe('Tap:3:F');
    expect(canonicalCombo('Tap:4:space')).toBe('Tap:4:Space');
    expect(canonicalCombo('Double:Shift')).toBe('Tap:2:Shift');
    expect(canonicalCombo('doubleshift')).toBe('Tap:2:Shift');
  });
});
