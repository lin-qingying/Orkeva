import { describe, expect, it } from 'vitest';
import { compileWhen, inheritShortcutContext, whenOverlap } from './context';

describe('shortcut conditions', () => {
  it('parses comparison, boolean precedence, sets, and scoped values', () => {
    const ctx = inheritShortcutContext({ mode: 'normal', editorFocus: true, level: 2 }, { mode: 'visual' });
    expect(compileWhen("editorFocus && mode in ['visual', 'select'] && level >= 2").test(ctx)).toBe(true);
    expect(compileWhen("mode == 'normal' || editorFocus && level < 2").test(ctx)).toBe(false);
    expect(compileWhen("!(mode == 'normal' || level < 2)").test(ctx)).toBe(true);
    expect(compileWhen("'normal' not in modes").test({ modes: ['visual'] })).toBe(true);
    expect(compileWhen('toString').test({})).toBe(false);
  });

  it('supports bounded regex without using arbitrary backtracking', () => {
    const when = compileWhen('language =~ /^cang[jJ]ie$|^tsx?$/i');
    expect(when.test({ language: 'CangJie' })).toBe(true);
    expect(when.test({ language: 'tsx' })).toBe(true);
    expect(when.test({ language: 'xCangJie' })).toBe(false);
    expect(compileWhen('language =~ /a+b*/').test({ language: 'a' })).toBe(true);
    expect(compileWhen('language =~ /a+b*/').test({ language: 'zz' })).toBe(false);
    expect(() => compileWhen('language =~ /(a+)+$/')).toThrow(SyntaxError);
    expect(() => compileWhen('foo = bar')).toThrow(SyntaxError);
    expect(() => compileWhen('foo &&')).toThrow(SyntaxError);
  });

  it('proves boolean and value exclusions while preserving uncertainty', () => {
    expect(whenOverlap('editorFocus && active', '!editorFocus')).toBe('disjoint');
    expect(whenOverlap("mode == 'normal'", "mode == 'visual'")).toBe('disjoint');
    expect(whenOverlap('editorFocus || terminalFocus', '!editorFocus && terminalFocus')).toBe('overlap');
    expect(whenOverlap('language =~ /^ts/', "language == 'tsx'")).toBe('unknown');
    expect(whenOverlap('false', '')).toBe('disjoint');
  });
});
