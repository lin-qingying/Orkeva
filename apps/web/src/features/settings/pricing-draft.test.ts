import type { ModelPricing } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { createPriceCells, preparePricingDraft, rebasePriceCells, restoreSubmittedPriceCells } from './pricing-draft';

const prices: ModelPricing = {
  input: 0.1, output: 7, cacheRead: 0, reasoning: 11, currency: 'CNY', source: 'manual', overridden: true,
};

describe('inline pricing edits', () => {
  it('sends only changed visible prices, with the opening currency and explicit null to clear', () => {
    const cells = createPriceCells(prices);
    expect(preparePricingDraft(prices, cells)).toEqual({ kind: 'unchanged' });
    cells.input.text = '0.1000';
    cells.output.text = '';
    cells.cacheWrite.text = '0';
    expect(preparePricingDraft(prices, cells)).toEqual({
      kind: 'manual', expectedCurrency: 'CNY',
      changes: { output: { expected: 7, value: null }, cacheWrite: { expected: null, value: 0 } },
    });
    expect(prices.reasoning).toBe(11);
  });

  it('does not treat incomplete, negative or non-finite values as clears; supports small decimal rates', () => {
    const cells = createPriceCells(null);
    expect(preparePricingDraft(null, cells)).toEqual({ kind: 'unchanged' });
    cells.input.badInput = true;
    expect(preparePricingDraft(null, cells)).toEqual({ kind: 'invalid', field: 'input' });
    cells.input.badInput = false;
    cells.input.text = '-1';
    expect(preparePricingDraft(null, cells)).toEqual({ kind: 'invalid', field: 'input' });
    cells.input.text = '1e999';
    expect(preparePricingDraft(null, cells)).toEqual({ kind: 'invalid', field: 'input' });
    cells.input.text = '0.000002';
    expect(preparePricingDraft(null, cells)).toEqual({
      kind: 'manual', expectedCurrency: 'USD', changes: { input: { expected: null, value: 0.000002 } },
    });
  });

  it('preserves only fields edited while saving, then compares those values with the authoritative result', () => {
    const submitted = createPriceCells(prices);
    submitted.input.text = '0.25';
    const latest = { ...submitted, input: { text: '0.35', badInput: false }, cacheWrite: { text: '', badInput: true } };
    const saved = { ...prices, input: 0.25, output: 12 };
    const rebased = rebasePriceCells(submitted, latest, saved);
    expect(rebased.input.text).toBe('0.35');
    expect(rebased.output.text).toBe('12');
    expect(rebased.cacheWrite.badInput).toBe(true);
    expect(preparePricingDraft(saved, rebased)).toEqual({ kind: 'invalid', field: 'cacheWrite' });
    rebased.cacheWrite.badInput = false;
    expect(preparePricingDraft(saved, rebased)).toEqual({
      kind: 'manual', expectedCurrency: 'CNY', changes: { input: { expected: 0.25, value: 0.35 } },
    });
  });
});


describe('recovering validated model price submissions', () => {
  const operation = {
    kind: 'manual', expectedCurrency: 'CNY',
    changes: { input: { expected: 0.1, value: 32.125 }, cacheRead: { expected: 0, value: null } },
  } as const;

  it('fills only sent fields over current authority and produces a new explicit CAS on Save', () => {
    const authority = { ...prices, input: 2, output: 41, cacheRead: 3 };
    const cells = restoreSubmittedPriceCells(authority, operation);
    expect(cells.input).toEqual({ text: '32.125', badInput: false });
    expect(cells.cacheRead).toEqual({ text: '', badInput: false });
    expect(cells.output.text).toBe('41');
    expect(preparePricingDraft(authority, cells)).toEqual({
      kind: 'manual', expectedCurrency: 'CNY',
      changes: { input: { expected: 2, value: 32.125 }, cacheRead: { expected: 3, value: null } },
    });
    expect(authority.reasoning).toBe(11);
  });

  it('never fills incompatible currency fields or marks current authoritative rates edited', () => {
    const authority = { ...prices, currency: 'USD' as const };
    expect(restoreSubmittedPriceCells(authority, operation)).toEqual(createPriceCells(authority));
    expect(preparePricingDraft(authority, restoreSubmittedPriceCells(authority, operation)))
      .toEqual({ kind: 'unchanged' });
  });
});
