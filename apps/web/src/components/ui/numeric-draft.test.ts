import { describe, expect, it } from 'vitest';
import { numericDraft, parseIntegerDraft } from './numeric-draft';
const network = { min: 0, max: 5 };
const model = { min: 1, max: Number.MAX_SAFE_INTEGER, optional: true };
const parse = (text: string, badInput = false, rules = network) =>
  parseIntegerDraft({ text, badInput }, rules);
describe('native integer draft', () => {
  it('distinguishes a native malformed empty value, true optional empty, and zero', () => {
    expect(parse('', true, model)).toEqual({ valid: false });
    expect(parse('', false, model)).toEqual({ valid: true, value: undefined });
    expect(parse('', false, network)).toEqual({ valid: false });
    expect(parse('0')).toEqual({ valid: true, value: 0 });
    expect(parse('0', false, model)).toEqual({ valid: false });
    expect(numericDraft(undefined)).toEqual({ text: '', badInput: false });
    expect(numericDraft(0)).toEqual({ text: '0', badInput: false });
  });
  it.each(['2e', '6e+', 'NaN', 'Infinity', '0x2', ' ', '2.5', '-1', '6'])(
    'rejects malformed/out-of-bounds %s', text => expect(parse(text)).toEqual({ valid: false }),
  );
  it('allows fully formed native scientific/integer notation, rejects unsafe precision', () => {
    expect(parse('2e5', false, model)).toEqual({ valid: true, value: 200000 });
    expect(parse('1.00')).toEqual({ valid: true, value: 1 });
    expect(parse('9007199254740992', false, model)).toEqual({ valid: false });
  });
});
