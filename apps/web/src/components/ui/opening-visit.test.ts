import { describe, expect, it } from 'vitest';
import { createOpeningOwner } from './opening-visit';

describe('opening visit ownership', () => {
  it('cannot retire a different kind or a later opening of the same kind', () => {
    const owner = createOpeningOwner<string>();
    const a = owner.open('options');
    expect(owner.retire(a)).toBe(true);
    const b = owner.open('diagnostics');
    expect(owner.retire(a)).toBe(false);
    expect(owner.owns(b)).toBe(true);
    const next = owner.open('options');
    expect(owner.owns(a)).toBe(false);
    expect(owner.retire(b)).toBe(false);
    expect(owner.owns(next)).toBe(true);
    expect(owner.retire(next)).toBe(true);
    expect(owner.retire(next)).toBe(false);
  });
  it('invalidates pending openers on owner teardown', () => {
    const owner = createOpeningOwner<string>();
    const old = owner.open('options');
    owner.clear();
    expect(owner.owns(old)).toBe(false);
    expect(owner.retire(old)).toBe(false);
  });
});
