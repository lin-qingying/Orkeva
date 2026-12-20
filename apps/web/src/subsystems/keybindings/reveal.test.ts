import { describe, expect, it } from 'vitest';
import {
  canonicalizeHeld,
  comboMatchesHeldTokens,
  getRevealProgress,
  hasBaseKey,
  heldKeyToken,
  isHintCaptureBlocked,
} from './reveal';
import { canonicalCombo } from './registry';

describe('held shortcut key tokens', () => {
  it('maps platform modifiers and keys to combo tokens', () => {
    expect(heldKeyToken('Control', false)).toBe('Mod');
    expect(heldKeyToken('Meta', true)).toBe('Mod');
    expect(heldKeyToken('Control', true)).toBe('Control');
    expect(heldKeyToken('Meta', false)).toBe('Meta');
    expect(heldKeyToken('Shift', false)).toBe('Shift');
    expect(heldKeyToken('Alt', false)).toBe('Alt');
    expect(heldKeyToken('n', false)).toBe('N');
    expect(heldKeyToken(' ', false)).toBe('Space');
    expect(heldKeyToken('Delete', false)).toBe('Delete');
    expect(heldKeyToken('Backspace', false)).toBe('Backspace');
    expect(heldKeyToken('', false)).toBeNull();
  });

  it('requires a non-modifier key for a recorded chord', () => {
    expect(hasBaseKey(['Mod', 'Shift'])).toBe(false);
    expect(hasBaseKey(['Mod', 'Shift', 'K'])).toBe(true);
    expect(hasBaseKey(['1', '2', '3'])).toBe(true);
  });

  it('only fires an exact held-chord match', () => {
    expect(comboMatchesHeldTokens('1+2+3', ['1', '2'])).toBe(false);
    expect(comboMatchesHeldTokens('1+2+3', ['1', '2', '3'])).toBe(true);
    expect(comboMatchesHeldTokens('1+2+3', ['1', '2', '3', '4'])).toBe(false);
  });

  it('orders modifiers canonically while preserving non-modifier press order', () => {
    expect(canonicalizeHeld(['Shift', 'Mod'])).toEqual(['Mod', 'Shift']);
    expect(canonicalizeHeld(['K', 'Shift', 'Mod'])).toEqual(['Mod', 'Shift', 'K']);
    expect(canonicalizeHeld(['2', '1'])).toEqual(['2', '1']);
  });
});

describe('prefix-based shortcut reveal', () => {
  it('reveals progressively as more prefix keys are held', () => {
    expect(getRevealProgress('Mod+Shift+K', ['Mod'])).toBe(1);
    expect(getRevealProgress('Mod+Shift+K', ['Mod', 'Shift'])).toBe(2);
    expect(getRevealProgress('Mod+Shift+K', ['Mod', 'Shift', 'K'])).toBe(3);
  });

  it('reveals nothing when held keys do not prefix the combo', () => {
    expect(getRevealProgress('Mod+Shift+K', [])).toBe(-1);
    expect(getRevealProgress('Mod+Shift+K', ['Mod', 'K'])).toBe(-1);
    expect(getRevealProgress('Mod+Shift+K', ['Shift'])).toBe(-1);
    expect(getRevealProgress('Mod+Shift+K', ['Mod', 'Shift', 'K', 'X'])).toBe(-1);
  });

  it('treats modifier order as irrelevant', () => {
    expect(getRevealProgress('Mod+Shift+K', ['Shift', 'Mod'])).toBe(2);
    expect(getRevealProgress('Mod+Shift+K', ['K', 'Shift', 'Mod'])).toBe(3);
  });

  it('matches arbitrary non-modifier key prefixes such as 1+2+3', () => {
    expect(getRevealProgress('1+2+3', ['1'])).toBe(1);
    expect(getRevealProgress('1+2+3', ['1', '2'])).toBe(2);
    expect(getRevealProgress('1+2+3', ['1', '2', '3'])).toBe(3);
    expect(getRevealProgress('1+2+3', ['2'])).toBe(-1);
    expect(getRevealProgress('1+2+3', ['1', '3'])).toBe(-1);
  });

  it('matches combo keys case-insensitively', () => {
    expect(getRevealProgress('Mod+N', ['Mod', 'n'])).toBe(2);
    expect(getRevealProgress('mod+n', ['Mod', 'N'])).toBe(2);
  });

  it('returns -1 for an empty combo', () => {
    expect(getRevealProgress('', ['Mod'])).toBe(-1);
  });
});

describe('canonical combo comparison', () => {
  it('normalizes modifier order and key casing', () => {
    expect(canonicalCombo('Shift+Mod+k')).toBe('Mod+Shift+K');
    expect(canonicalCombo('Mod+Shift+K')).toBe('Mod+Shift+K');
    expect(canonicalCombo('alt+mod+ArrowUp')).toBe('Mod+Alt+ArrowUp');
    expect(canonicalCombo('Delete')).toBe('Delete');
  });
});

describe('shortcut hint protection', () => {
  it('does not observe composition, dead keys, or AltGraph', () => {
    const event = { key: 'K', target: null, isComposing: false, keyCode: 0 };
    expect(isHintCaptureBlocked(event)).toBe(false);
    expect(isHintCaptureBlocked({ ...event, isComposing: true })).toBe(true);
    expect(isHintCaptureBlocked({ ...event, keyCode: 229 })).toBe(true);
    expect(isHintCaptureBlocked({ ...event, key: 'Dead' })).toBe(true);
    expect(isHintCaptureBlocked({ ...event, getModifierState: state => state === 'AltGraph' })).toBe(true);
  });
});
