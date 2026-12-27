import { describe, expect, it, vi } from 'vitest';
import {
  canonicalizeHeld,
  comboMatchesHeldTokens,
  getRevealProgress,
  getHeldShortcutKeys, getHeldShortcutMatch, getHeldShortcutProgress, startHeldKeyTracking,
  hasBaseKey,
  heldKeyToken,
  isHintCaptureBlocked,
} from './reveal';
import { canonicalCombo } from './registry';
import { shortcutKeyFromEvent } from './input-engine';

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


describe('held physical key hint matching', () => {
  const physical = (key: string, code: string, mac = false) => shortcutKeyFromEvent({ key, code }, mac);

  it('uses canonical modifier order and platform aliases, not display token spelling', () => {
    const alt = physical('Alt', 'AltLeft');
    const shift = physical('Shift', 'ShiftRight');
    expect(getHeldShortcutProgress('Alt+Shift+ArrowLeft', [alt, shift])).toBe(2);
    expect(getHeldShortcutProgress('Alt+Shift+ArrowLeft', [shift, alt, physical('ArrowLeft', 'ArrowLeft')])).toBe(3);
    const ctrl = physical('Control', 'ControlRight');
    expect(getHeldShortcutProgress('Ctrl+Enter', [ctrl])).toBe(1);
    expect(getHeldShortcutProgress('Mod+Enter', [ctrl])).toBe(1);
    expect(getHeldShortcutProgress('LeftCtrl+Enter', [ctrl])).toBe(-1);
    expect(getHeldShortcutProgress('RightCtrl+Enter', [ctrl])).toBe(1);
    const meta = physical('Meta', 'MetaLeft', true);
    expect(getHeldShortcutProgress('Mod+Enter', [meta])).toBe(1);
    expect(getHeldShortcutProgress('Ctrl+Enter', [meta])).toBe(-1);
  });

  it('reveals and emphasizes either modifier subset independently of press order', () => {
    const combo = 'Alt+Shift+ArrowLeft';
    const alt = physical('Alt', 'AltLeft');
    const shift = physical('Shift', 'ShiftLeft');
    const arrow = physical('ArrowLeft', 'ArrowLeft');
    expect(getHeldShortcutMatch(combo, [shift])).toEqual([0]);
    expect(getHeldShortcutMatch(combo, [alt])).toEqual([1]);
    expect(getHeldShortcutMatch(combo, [shift, alt])).toEqual([0, 1]);
    expect(getHeldShortcutMatch(combo, [alt, shift])).toEqual([0, 1]);
    expect(getHeldShortcutMatch(combo, [shift, alt, arrow])).toEqual([0, 1, 2]);
    expect(getHeldShortcutMatch(combo, [alt, arrow])).toEqual([1, 2]);
    expect(getHeldShortcutMatch(combo, [arrow])).toEqual([2]);
    expect(getHeldShortcutMatch(combo, [physical('Control', 'ControlLeft'), alt])).toBeNull();
  });

  it('prefers a physical or side-specific highlight without allowing one key to fill multiple modifiers', () => {
    const rightCtrl = physical('Control', 'ControlRight');
    const leftCtrl = physical('Control', 'ControlLeft');
    const combo = 'Ctrl+RightCtrl+Enter';
    expect(getHeldShortcutMatch(combo, [rightCtrl])).toEqual([1]);
    expect(getHeldShortcutMatch(combo, [rightCtrl, leftCtrl])).toEqual([0, 1]);
    expect(getHeldShortcutMatch(combo, [leftCtrl, physical('Enter', 'Enter')])).toEqual([0, 2]);
    expect(getHeldShortcutMatch('Alt+Shift+ArrowLeft', [physical('Alt', 'AltRight'), physical('Shift', 'ShiftRight')]))
      .toEqual([0, 1]);
    expect(getHeldShortcutMatch('Alt+Code:ShiftRight+ArrowLeft', [physical('Shift', 'ShiftLeft')])).toBeNull();
  });

  it('does not advertise a mixed hold whose last remaining completion key is a modifier', () => {
    const alt = physical('Alt', 'AltLeft'), j = physical('j', 'KeyJ'), k = physical('k', 'KeyK');
    expect(getHeldShortcutMatch('Alt+J', [j])).toEqual([1]);
    expect(getHeldShortcutMatch('Seq:Alt+J>>K', [j])).toEqual([1]);
    expect(getHeldShortcutMatch('Hold:500:Alt+J', [j])).toBeNull();
    expect(getHeldShortcutMatch('Hold:500:Alt+J', [j, alt])).toBeNull();
    expect(getHeldShortcutMatch('Hold:500:Alt+J', [alt, j])).toEqual([0, 1]);
    expect(getHeldShortcutMatch('Hold:500:Alt+J+K', [j])).toEqual([1]);
    expect(getHeldShortcutMatch('Hold:500:Alt+J+K', [j, alt, k])).toEqual([0, 1, 2]);
  });

  it('distinguishes physical positions, numpad, extra keys and repeats from ordinary prefixes', () => {
    const azerty = physical('a', 'KeyQ');
    expect(getHeldShortcutProgress('Code:KeyQ', [azerty])).toBe(1);
    expect(getHeldShortcutProgress('Q', [azerty])).toBe(-1);
    expect(getHeldShortcutProgress('A', [azerty])).toBe(1);
    expect(getHeldShortcutProgress('Code:KeyQ+A', [physical('A', 'KeyA'), azerty])).toBe(2);
    expect(getHeldShortcutProgress('Code:KeyQ+A', [azerty, physical('A', 'KeyA')])).toBe(2); // simultaneous keys, either order
    expect(getHeldShortcutProgress('Code:KeyQ+A', [azerty, physical('B', 'KeyB')])).toBe(-1);
    const enter = physical('Enter', 'Enter');
    const num = physical('Enter', 'NumpadEnter');
    expect(getHeldShortcutProgress('NumpadEnter', [enter])).toBe(-1);
    expect(getHeldShortcutProgress('Code:NumpadEnter', [num])).toBe(1);
    expect(getHeldShortcutProgress('Tap:2:Shift', [physical('Shift', 'ShiftLeft'), azerty])).toBe(-1);
    expect(getHeldShortcutProgress('Seq:Mod+K>>Mod+C', [physical('Control', 'ControlLeft')])).toBe(1);
  });

  it('observes key release by position and immediately clears when editable, blurred or composing', () => {
    class FakeElement {
      closest() { return this; }
      getAttribute() { return null; }
    }
    const win = new EventTarget(), doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('Element', FakeElement);
    const close = startHeldKeyTracking();
    const send = (type: string, key: string, code: string, extra = {}) => {
      const event = Object.assign(new Event(type), { key, code, ...extra });
      win.dispatchEvent(event);
    };
    try {
      send('keydown', 'Enter', 'NumpadEnter', { repeat: true });
      expect(getHeldShortcutKeys()).toEqual([]);
      send('keydown', 'A', 'KeyQ');
      expect(getHeldShortcutProgress('Code:KeyQ', getHeldShortcutKeys())).toBe(1);
      send('keyup', 'a', 'KeyQ');
      expect(getHeldShortcutKeys()).toEqual([]);
      send('keydown', 'Control', 'ControlLeft');
      send('keydown', 'a', 'KeyA', { composedPath: () => [new FakeElement()] });
      expect(getHeldShortcutKeys()).toEqual([]);
      send('keydown', 'Control', 'ControlLeft');
      win.dispatchEvent(new Event('compositionstart'));
      expect(getHeldShortcutKeys()).toEqual([]);
      send('keydown', 'Control', 'ControlLeft');
      expect(getHeldShortcutKeys()).toEqual([]); // Some IME key events omit the native flag.
      win.dispatchEvent(new Event('compositionend'));
      send('keydown', 'Control', 'ControlLeft');
      expect(getHeldShortcutKeys()).toHaveLength(1);
      win.dispatchEvent(new Event('blur'));
      expect(getHeldShortcutKeys()).toEqual([]);
    } finally { close(); vi.unstubAllGlobals(); }
  });
});
