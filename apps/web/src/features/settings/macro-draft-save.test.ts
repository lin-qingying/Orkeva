import { describe, expect, it, vi } from 'vitest';
import { createMacroDraftSaveOwner } from './macro-draft-save';
describe('macro editing write ownership', () => {
  it('creates only one identity and one in-flight save, preserving later edits and explicit retry', () => {
    const owner = createMacroDraftSaveOwner(), gen = vi.fn(() => 'macro.1');
    const first = owner.reserve(gen)!;
    owner.edit(); expect(owner.reserve(gen)).toBeNull();
    expect(owner.finish(first)).toBe('edited');
    const next = owner.reserve(gen)!;
    expect(next.id).toBe(first.id); expect(gen).toHaveBeenCalledTimes(1);
    expect(owner.finish(first)).toBe('retired');
    expect(owner.finish(next)).toBe('current');
  });
  it('never completes into another selection, including A→B→A or another new draft', () => {
    const owner = createMacroDraftSaveOwner(), gen = vi.fn(() => 'new');
    owner.select('A'); const a = owner.reserve(gen)!; owner.select('B'); owner.select('A');
    expect(owner.finish(a)).toBe('retired'); expect(gen).not.toHaveBeenCalled();
    owner.select(''); const d = owner.reserve(gen)!; owner.select('B'); owner.select('');
    expect(owner.finish(d)).toBe('retired'); expect(owner.reserve(()=>'other')!.id).toBe('other');
  });
});
