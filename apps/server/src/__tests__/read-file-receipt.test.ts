import { describe, expect, it } from 'vitest';
import { readFileReceipt } from '../engine/read-file-receipt.js';

describe('built-in read observation receipt projection', () => {
  it('does not infer material from errors, guards, or empty results', () => {
    const data = { isBinary: false, content: 'Fixture example' };
    for (const result of [
      { ok: false, data },
      { ok: true, data, guardRequired: { action: 'Wait', reason: 'Not approved' } },
      { ok: true, data: { results: [] } },
    ]) {
      expect(readFileReceipt({ ...result, preview: '', durationMs: 0 })).toEqual({
        outcome: 'no-confirmed-result', resourceVersion: 'not-recorded', items: [],
      });
    }
  });

  it('distinguishes an empty line range from unknown material and omits invalid range metadata', () => {
    const receipt = readFileReceipt({
      ok: true, preview: 'Fixture', durationMs: 0,
      data: { results: [
        { isBinary: false, content: '', startLine: 10, endLine: 4 },
        null,
        { isBinary: false, content: 'Fixture', startLine: 5, endLine: 1 },
      ] },
    });
    expect(receipt.items).toEqual([
      { item: 1, outcome: 'empty-range' },
      { item: 2, outcome: 'unknown' },
      { item: 3, outcome: 'text' },
    ]);
  });
});
