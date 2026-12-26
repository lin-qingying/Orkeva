import { describe, expect, it } from 'vitest';
import { fixedPlainEditorConfirmation } from './fixed-editor-shortcut';
import { isProtectedEditorKey, plainEditorEnterDecision } from './editor-composition';

function key(overrides: Partial<Parameters<typeof plainEditorEnterDecision>[0]> = {}) {
  return {
    key: 'Enter', keyCode: 13, isComposing: false, repeat: false, defaultPrevented: false,
    altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
    getModifierState: () => false,
    ...overrides,
  };
}

describe('plain editor Enter', () => {
  it('activates once and lets a caller consume subsequent repeats without re-running', () => {
    expect(plainEditorEnterDecision(key())).toBe('activate');
    expect(plainEditorEnterDecision(key({ repeat: true }))).toBe('repeat');
  });

  it('never consumes a browser composition or a protected layout key', () => {
    expect(plainEditorEnterDecision(key(), true)).toBe('pass');
    for (const native of [
      key({ isComposing: true }), key({ keyCode: 229 }), key({ key: 'Process' }),
      key({ key: 'Dead' }), key({ getModifierState: symbol => symbol === 'AltGraph' }),
    ]) expect(plainEditorEnterDecision(native)).toBe('pass');
  });

  it('leaves modified Enter, native prevented events and all other keys alone', () => {
    for (const override of [
      { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true },
      { defaultPrevented: true }, { key: 'Escape' },
    ]) expect(plainEditorEnterDecision(key(override))).toBe('pass');
  });
});

describe('editor action composition boundary', () => {
  const enter = { key: 'Enter', keyCode: 13, isComposing: false, getModifierState: () => false };
  it('keeps native and tracked candidate confirmation outside application commands', () => {
    expect(isProtectedEditorKey(enter)).toBe(false);
    expect(isProtectedEditorKey({ ...enter, isComposing: true })).toBe(true);
    expect(isProtectedEditorKey({ ...enter, keyCode: 229 })).toBe(true);
    expect(isProtectedEditorKey(enter, true)).toBe(true);
    expect(isProtectedEditorKey({ ...enter, key: 'Tab' }, true)).toBe(true);
    expect(isProtectedEditorKey({ ...enter, key: 'Escape' })).toBe(false);
  });
  it('does not hijack dead keys, Process or characters entered with AltGr', () => {
    expect(isProtectedEditorKey({ ...enter, key: 'Dead' })).toBe(true);
    expect(isProtectedEditorKey({ ...enter, key: 'Process' })).toBe(true);
    expect(isProtectedEditorKey({ ...enter, key: '@', getModifierState: name => name === 'AltGraph' })).toBe(true);
  });
});

it('the advertised fixed bare Enter uses the exact shared editor matcher', () => {
  expect(fixedPlainEditorConfirmation.ariaKeyshortcuts).toBe('Enter');
  expect(fixedPlainEditorConfirmation.decision(key())).toBe('activate');
  expect(fixedPlainEditorConfirmation.decision(key({repeat:true}))).toBe('repeat');
  for(const overrides of [{shiftKey:true},{altKey:true},{ctrlKey:true},{metaKey:true},{ctrlKey:true,altKey:true},
    {isComposing:true},{keyCode:229},{key:'Dead'},{key:'Process'},{defaultPrevented:true},{getModifierState:(m:string)=>m==='AltGraph'}]) {
    expect(fixedPlainEditorConfirmation.decision(key(overrides))).toBe('pass');
  }
});
