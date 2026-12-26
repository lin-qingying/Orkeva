import { describe, expect, it } from 'vitest';
import { createRetainedRecordDrafts } from './retained-record-drafts';

const makeDraft = (key: string, text: string, membership = Symbol()) => ({ key, text, membership, occurrence: Symbol(), revision: 0 });
describe('retained record drafts', () => {
  it('keeps independent row drafts and pending tickets without re-opening or retrying another row', () => {
    const owner = createRetainedRecordDrafts<ReturnType<typeof makeDraft>, 'save'>();
    const a = owner.open(makeDraft('A', '17.123')), b = owner.open(makeDraft('B', '24.567'));
    const ticket = owner.begin('A', a.membership, 'save')!;
    expect(owner.begin('A', a.membership, 'save')).toBeUndefined();
    expect(owner.get('B', b.membership)).toBe(b);
    const newer = { ...a, text: '99.75', revision: 1 };
    expect(owner.update(newer)).toBe(true);
    owner.finish(ticket);
    expect(owner.get('A', a.membership)).toEqual(newer);
    expect(owner.open(makeDraft('A', '1', a.membership))).toEqual(newer);
    expect(owner.get('B', b.membership)).toEqual(b);
  });
  it('retires exact membership or explicitly discarded occurrence; old receipts cannot update or settle a replacement', () => {
    const owner = createRetainedRecordDrafts<ReturnType<typeof makeDraft>, 'save'>();
    const a = owner.open(makeDraft('A', 'old'));
    const old = owner.begin('A', a.membership, 'save')!;
    owner.prune(() => false);
    const replacement = owner.open(makeDraft('A', 'new'));
    const pending = owner.begin('A', replacement.membership, 'save')!;
    expect(owner.update({ ...a, text: 'stale' })).toBe(false);
    expect(owner.discard(a)).toBe(false);
    owner.finish(old);
    expect(owner.hasPending('A', replacement.membership)).toBe(true);
    expect(owner.discard(replacement)).toBe(true);
    const reopened = owner.open(makeDraft('A', 'fresh', replacement.membership));
    expect(owner.update(replacement)).toBe(false);
    owner.finish(pending);
    expect(owner.get('A', replacement.membership)).toBe(reopened);
  });
});
