import { describe, expect, it } from 'vitest';
import { createInputEngine, type InputBinding, type InputEvent } from './input-engine';

const bind = (records: Record<string, string>): InputBinding[] =>
  Object.entries(records).map(([id, expression]) => ({ id, expression }));
const down = (
  key: string,
  at: number,
  rest: Partial<Extract<InputEvent, { kind: 'key' }>> = {},
): InputEvent => ({ ...rest, kind: 'key', phase: 'down', key, at });
const up = (
  key: string,
  at: number,
  rest: Partial<Extract<InputEvent, { kind: 'key' }>> = {},
): InputEvent => ({ ...rest, kind: 'key', phase: 'up', key, at });
const ctrl = { ctrlKey: true };

describe('input engine', () => {
  it.each(['mac', 'other'] as const)('normalizes Mod on %s, and obeys ranked bindings', (platform) => {
    const engine = createInputEngine({ platform });
    const bindings = bind({ preferred: 'Mod+S', lower: 'Mod+S' });
    const mod = platform === 'mac' ? { metaKey: true } : ctrl;
    expect(engine.handle(down('s', 0, mod), bindings)).toEqual({
      consumed: true, matched: ['preferred'], pending: null,
    });
    engine.cancel();
    expect(engine.handle(down('s', 1, platform === 'mac' ? ctrl : { metaKey: true }), bindings).consumed).toBe(false);
  });

  it('distinguishes physical from logical keys in two layouts', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ physical: 'Code:KeyA', logical: 'A' });
    expect(engine.handle(down('q', 0, { code: 'KeyA' }), bindings).matched).toEqual(['physical']);
    engine.handle(up('q', 10, { code: 'KeyA' }), bindings);
    expect(engine.handle(down('a', 20, { code: 'KeyQ' }), bindings).matched).toEqual(['logical']);
  });

  it('distinguishes modifier sides and keypad location', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ keypad: 'LeftCtrl+NumpadEnter', generic: 'Ctrl+Enter' });
    engine.handle(down('Control', 0, { ...ctrl, code: 'ControlLeft' }), bindings);
    expect(engine.handle(down('Enter', 10, { ...ctrl, code: 'NumpadEnter' }), bindings).matched).toEqual(['keypad']);
    engine.cancel();
    engine.handle(down('Control', 20, { ...ctrl, code: 'ControlRight' }), bindings);
    expect(engine.handle(down('Enter', 30, { ...ctrl, code: 'NumpadEnter' }), bindings).matched).toEqual(['generic']);
  });

  it('supports nonmodifier simultaneity and requires different physical keys', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ chord: 'J+K', impossible: 'K+Code:KeyK' });
    expect(engine.handle(down('k', 0, { code: 'KeyK' }), bindings).consumed).toBe(false);
    expect(engine.handle(down('j', 1, { code: 'KeyJ' }), bindings).matched).toEqual(['chord']);
    engine.cancel();
    engine.handle(down('j', 2, { code: 'KeyJ' }), bindings);
    engine.handle(up('j', 3, { code: 'KeyJ' }), bindings);
    expect(engine.handle(down('k', 4, { code: 'KeyK' }), bindings).matched).toEqual([]);
  });

  it.each(['modifier-first', 'modifier-last'] as const)('executes side-specific chords exactly once in %s order', order => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ action: 'Code:ControlRight+Code:KeyK' });
    const ctrl = { ctrlKey: true, code: 'ControlRight' };
    const strokes = order === 'modifier-first'
      ? [down('Control', 0, ctrl), down('k', 1, { ...ctrl, code: 'KeyK' })]
      : [down('k', 0, { code: 'KeyK', ctrlKey: false }), down('Control', 1, ctrl)];
    expect(engine.handle(strokes[0]!, bindings).matched).toEqual([]);
    expect(engine.handle(strokes[1]!, bindings).matched).toEqual(['action']);
    expect(engine.handle(down('k', 2, { ...ctrl, code: 'KeyK', repeat: true }), bindings).matched).toEqual([]);
    expect(engine.handle(up('k', 3, { ...ctrl, code: 'KeyK' }), bindings).matched).toEqual([]);
    expect(engine.handle(up('Control', 4, { code: 'ControlRight', ctrlKey: false }), bindings).matched).toEqual([]);
    engine.handle(down('k', 5, { code: 'KeyK', ctrlKey: false }), bindings);
    expect(engine.handle(down('Control', 6, { ...ctrl, code: 'ControlLeft' }), bindings).matched).toEqual([]);
  });

  it('dispatches a pure modifier chord once and does not confuse it with an isolated tap', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ combined: 'Mod+Shift+Alt', tap: 'Tap:2:Shift' });
    expect(engine.handle(down('Alt', 0, { code: 'AltLeft', altKey: true }), bindings).matched).toEqual([]);
    expect(engine.handle(down('Shift', 1, { code: 'ShiftRight', shiftKey: true, altKey: true }), bindings).matched).toEqual([]);
    expect(engine.handle(down('Control', 2, { code: 'ControlLeft', ctrlKey: true, shiftKey: true, altKey: true }), bindings).matched).toEqual(['combined']);
    expect(engine.handle(up('Shift', 3, { code: 'ShiftRight', ctrlKey: true, shiftKey: false, altKey: true }), bindings).matched).toEqual([]);
    expect(engine.handle(up('Control', 4, { code: 'ControlLeft', ctrlKey: false, altKey: true }), bindings).matched).toEqual([]);
    expect(engine.handle(up('Alt', 5, { code: 'AltLeft', altKey: false }), bindings).matched).toEqual([]);
    expect(engine.advance(1000, bindings).matched).toEqual([]);
  });

  it('recognizes a chord followed by another, exposing all viable next steps', () => {
    const engine = createInputEngine({ platform: 'other', sequenceTimeoutMs: 100 });
    const bindings = bind({ short: 'Mod+K', comment: 'Seq:Mod+K>>Mod+C', format: 'Seq:Mod+K>>Mod+F' });
    expect(engine.handle(down('k', 0, ctrl), bindings)).toEqual({
      consumed: true, matched: [], pending: { expiresAt: 100, next: ['Mod+C', 'Mod+F'] },
    });
    engine.handle(up('k', 2, ctrl), bindings);
    expect(engine.handle(down('c', 99, ctrl), bindings)).toEqual({ consumed: true, matched: ['comment'], pending: null });
    expect(engine.advance(100, bindings).matched).toEqual([]);
  });

  it('takes the longest prior exact prefix at a timeout only once', () => {
    const engine = createInputEngine({ platform: 'other', sequenceTimeoutMs: 100 });
    const bindings = bind({ short: 'G', middle: 'Seq:G>>C', long: 'Seq:G>>C>>U' });
    engine.handle(down('g', 0), bindings);
    engine.handle(up('g', 1), bindings);
    expect(engine.handle(down('c', 2), bindings).pending?.expiresAt).toBe(102);
    expect(engine.advance(101, bindings).matched).toEqual([]);
    expect(engine.advance(102, bindings).matched).toEqual(['middle']);
    expect(engine.advance(103, bindings).matched).toEqual([]);
  });

  it('reprocesses a wrong next key once but drops the obsolete fallback', () => {
    const engine = createInputEngine({ platform: 'other', sequenceTimeoutMs: 100 });
    const bindings = bind({ short: 'G', long: 'Seq:G>>C', action: 'F5' });
    engine.handle(down('g', 0), bindings);
    engine.handle(up('g', 1), bindings);
    expect(engine.handle(down('F5', 10), bindings).matched).toEqual(['action']);
    expect(engine.advance(150, bindings).matched).toEqual([]);
  });

  it('does not cancel a prefix during normal modifier transitions', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ long: 'Seq:Mod+K>>Shift+F' });
    engine.handle(down('k', 0, ctrl), bindings);
    engine.handle(up('k', 1, ctrl), bindings);
    const next = engine.handle(down('Shift', 2, { ctrlKey: false, shiftKey: true, code: 'ShiftLeft' }), bindings);
    expect(next).toMatchObject({ consumed: false, pending: { next: ['Shift+F'] } });
    expect(engine.handle(down('f', 3, { shiftKey: true }), bindings).matched).toEqual(['long']);
  });

  it.each(['Escape', 'Code:Escape'])('executes an explicitly configured live %s continuation instead of cancelling', final => {
    const engine = createInputEngine({ platform: 'other', sequenceTimeoutMs: 100 });
    const bindings = bind({ short: 'Mod+K', long: 'Seq:Mod+K>>' + final, standalone: 'Escape' });
    engine.handle(down('k', 0, ctrl), bindings);
    engine.handle(up('k', 1, ctrl), bindings);
    expect(engine.handle(down('Escape', 10, { code: 'Escape', ctrlKey: false }), bindings))
      .toEqual({ consumed: true, matched: ['long'], pending: null });
    expect(engine.handle(up('Escape', 11, { code: 'Escape' }), bindings).matched).toEqual([]);
    expect(engine.advance(120, bindings).matched).toEqual([]);
    engine.cancel();
    engine.handle(down('k', 200, ctrl), bindings);
    engine.handle(up('k', 201, ctrl), bindings);
    expect(engine.handle(down('Escape', 300, { code: 'Escape', ctrlKey: false }), bindings))
      .toEqual({ consumed: true, matched: [], pending: null });
  });

  it('retains a later pending stroke during auto-repeat of an accepted Escape', () => {
    const engine = createInputEngine({ platform: 'other', sequenceTimeoutMs: 100 });
    const bindings = bind({ long: 'Seq:K>>Escape>>J' });
    engine.handle(down('k', 0), bindings);
    engine.handle(up('k', 1), bindings);
    expect(engine.handle(down('Escape', 10, { code: 'Escape' }), bindings).pending?.next).toEqual(['J']);
    expect(engine.handle(down('Escape', 20, { code: 'Escape', repeat: true }), bindings).pending?.next).toEqual(['J']);
    engine.handle(up('Escape', 30, { code: 'Escape' }), bindings);
    expect(engine.handle(down('j', 40), bindings).matched).toEqual(['long']);
  });

  it('invalidates a pending prefix on Escape, focus cancellation, or changed context', () => {
    const engine = createInputEngine({ platform: 'other', sequenceTimeoutMs: 100 });
    const bindings = bind({ short: 'G', long: 'Seq:G>>C', close: 'Escape' });
    engine.handle(down('g', 0), bindings);
    expect(engine.handle(down('Escape', 1), bindings)).toEqual({ consumed: true, matched: [], pending: null });
    engine.handle(down('g', 10), bindings);
    engine.cancel();
    expect(engine.advance(110, bindings).matched).toEqual([]);
    engine.handle(down('g', 120), bindings);
    expect(engine.advance(220, bind({ short: 'G' })).matched).toEqual([]);
  });

  it('supports explicit release, and does not synthesize a release after focus loss', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ release: 'Up:Alt', keyRelease: 'Up:Ctrl+B' });
    expect(engine.handle(down('Alt', 0, { altKey: true }), bindings).consumed).toBe(false);
    expect(engine.handle(up('Alt', 10, { altKey: false }), bindings).matched).toEqual(['release']);
    engine.handle(down('b', 20, ctrl), bindings);
    expect(engine.handle(up('b', 21, ctrl), bindings).matched).toEqual(['keyRelease']);
    engine.handle(down('Alt', 22, { altKey: true }), bindings);
    engine.cancel();
    expect(engine.handle(up('Alt', 23), bindings).matched).toEqual([]);
  });

  it('fires ordinary press and opt-in repeat separately', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ press: 'ArrowDown', repeat: 'Repeat:ArrowDown' });
    expect(engine.handle(down('ArrowDown', 0), bindings).matched).toEqual(['press']);
    expect(engine.handle(down('ArrowDown', 1), bindings).matched).toEqual([]);
    expect(engine.handle(down('ArrowDown', 2, { repeat: true }), bindings).matched).toEqual(['repeat']);
    engine.cancel();
    expect(engine.handle(down('ArrowDown', 3, { repeat: true }), bindings).consumed).toBe(false);
  });

  it('fires a hold once at threshold; short release and focus loss cancel', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ hold: 'Hold:500:Space' });
    expect(engine.handle(down(' ', 0), bindings).pending?.expiresAt).toBe(500);
    expect(engine.advance(499, bindings).matched).toEqual([]);
    expect(engine.handle(up(' ', 499), bindings).pending).toBeNull();
    expect(engine.advance(500, bindings).matched).toEqual([]);
    engine.handle(down(' ', 600), bindings);
    expect(engine.advance(1100, bindings).matched).toEqual(['hold']);
    expect(engine.handle(down(' ', 1200, { repeat: true }), bindings).matched).toEqual([]);
    engine.handle(up(' ', 1250), bindings);
    expect(engine.advance(1300, bindings).matched).toEqual([]);
    engine.handle(down(' ', 1400), bindings);
    engine.cancel();
    expect(engine.advance(1900, bindings).matched).toEqual([]);
  });

  it('requires distinct tap presses and defers a shorter tap if a longer tap is eligible', () => {
    const engine = createInputEngine({ platform: 'other', tapTimeoutMs: 100 });
    const bindings = bind({ double: 'DoubleShift', triple: 'Tap:3:Shift' });
    expect(engine.handle(down('Shift', 0, { shiftKey: true }), bindings).consumed).toBe(false);
    expect(engine.handle(down('Shift', 1, { shiftKey: true, repeat: true }), bindings).matched).toEqual([]);
    engine.handle(up('Shift', 2, { shiftKey: false }), bindings);
    engine.handle(down('Shift', 10, { shiftKey: true }), bindings);
    expect(engine.advance(110, bindings).matched).toEqual(['double']);
    engine.handle(up('Shift', 111, { shiftKey: false }), bindings);
    for (const now of [120, 130, 140]) {
      const result = engine.handle(down('Shift', now, { shiftKey: true }), bindings);
      expect(result.matched).toEqual(now === 140 ? ['triple'] : []);
      engine.handle(up('Shift', now + 1, { shiftKey: false }), bindings);
    }
    expect(engine.advance(250, bindings).matched).toEqual([]);
  });

  it('breaks a tap series when another key intervenes', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ action: 'Tap:2:Shift' });
    engine.handle(down('Shift', 0, { shiftKey: true }), bindings);
    engine.handle(up('Shift', 1, { shiftKey: false }), bindings);
    engine.handle(down('a', 2), bindings);
    engine.handle(up('a', 3), bindings);
    expect(engine.handle(down('Shift', 4, { shiftKey: true }), bindings).matched).toEqual([]);
  });

  it.each([
    { key: 'Enter', isComposing: true },
    { key: 'q', altGraph: true, ctrlKey: true, altKey: true },
    { key: 'Dead' },
    { key: 'Process' },
    { key: 'Unidentified' },
  ])('leaves protected input entirely untouched: %j', ({ key, ...flags }) => {
    const engine = createInputEngine({ platform: 'other', sequenceTimeoutMs: 100 });
    const bindings = bind({ short: 'G', long: 'Seq:G>>C', selection: 'Enter', euro: 'Ctrl+Alt+Q' });
    engine.handle(down('g', 0), bindings);
    expect(engine.handle(down(key, 100, flags), bindings)).toEqual({ consumed: false, matched: [], pending: null });
    expect(engine.advance(101, bindings).matched).toEqual([]);
  });


  it('does not consume unbound browser navigation or alias Backspace to Delete', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ forwardDelete: 'Delete' });
    expect(engine.handle(down('Tab', 0), bindings)).toEqual({ consumed: false, matched: [], pending: null });
    engine.handle(up('Tab', 1), bindings);
    expect(engine.handle(down('Backspace', 2, { code: 'Backspace' }), bindings)).toEqual({ consumed: false, matched: [], pending: null });
    engine.handle(up('Backspace', 3, { code: 'Backspace' }), bindings);
    expect(engine.handle(down('Delete', 4, { code: 'Delete' }), bindings).matched).toEqual(['forwardDelete']);
  });

  it('binds modified mouse buttons and falls through for primary click', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ browse: 'Mod+Mouse:Back' });
    expect(engine.handle({ kind: 'mouse', at: 0, button: 0, ...ctrl }, bindings).consumed).toBe(false);
    expect(engine.handle({ kind: 'mouse', at: 1, button: 3, ...ctrl }, bindings).matched).toEqual(['browse']);
  });
  it('supports legacy mixed keyboard and mouse sequences in both directions', () => {
    const engine = createInputEngine({ platform: 'other' });
    const bindings = bind({ forward: 'Seq:K>>Mouse:Middle', reverse: 'Seq:Mouse:Right>>J' });
    expect(engine.handle(down('k', 0), bindings).pending?.next).toEqual(['Mouse:Middle']);
    engine.handle(up('k', 1), bindings);
    expect(engine.handle({ kind: 'mouse', button: 1, at: 2 }, bindings).matched).toEqual(['forward']);
    expect(engine.handle({ kind: 'mouse', button: 2, at: 3 }, bindings).pending?.next).toEqual(['J']);
    expect(engine.handle(down('j', 4), bindings).matched).toEqual(['reverse']);
  });

});
