import { describe, expect, it } from 'vitest';
import { isProtectedEditorKey } from './editor-composition';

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
