import { describe, expect, it } from 'vitest';
import { effectiveReducedMotion } from './index';

describe('effective motion preference', () => {
  it('reduces optional motion when either the app or the device requests it', () => {
    expect(effectiveReducedMotion(false, false)).toBe(false);
    expect(effectiveReducedMotion(true, false)).toBe(true);
    expect(effectiveReducedMotion(false, true)).toBe(true);
    expect(effectiveReducedMotion(true, true)).toBe(true);
    expect(effectiveReducedMotion(undefined, true)).toBe(true);
    expect(effectiveReducedMotion(undefined, false)).toBe(false);
  });
});
