import { describe, expect, it, vi } from 'vitest';
import { createPatternDraftOwner } from './guardrail-drafts';

function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}
const initial = 'qa-fixture-base-marker', first='qa-fixture-first-marker', next='qa-fixture-next-marker';
function fixture() {
  let authority = [initial];
  const save = vi.fn<(patterns: string[]) => Promise<boolean>>();
  const owner = createPatternDraftOwner({ readAuthority: () => authority, save });
  return {owner, save, setAuthority: (patterns: string[]) => { authority = patterns; }};
}

describe('protected pattern draft owner', () => {
  it('retains exact input on failure, does not send a second same-list edit while pending, and retries once', async () => {
    const {owner,save,setAuthority}=fixture();
    const hold=defer<boolean>();save.mockReturnValueOnce(hold.promise).mockResolvedValueOnce(true);
    owner.change('  '+first+'  ');
    const pending=owner.add();
    expect(owner.snapshot().text).toBe('  '+first+'  ');
    expect(await owner.add()).toBe(false);
    expect(await owner.remove(initial)).toBe(false);
    expect(save.mock.calls).toEqual([[[initial,first]]]);
    hold.resolve(false);expect(await pending).toBe(false);
    expect(owner.snapshot().failed).toMatchObject({kind:'add',pattern:first});
    expect(owner.snapshot().text).toBe('  '+first+'  ');
    expect(await owner.add()).toBe(false);
    expect(await owner.retry()).toBe(true);
    setAuthority([initial,first]);
    expect(owner.snapshot().text).toBe('');
    expect(owner.snapshot().failed).toBeNull();
    expect(save.mock.calls).toEqual([[[initial,first]],[[initial,first]]]);
  });
  it('keeps newer authored text on old failure and later explicit recovery', async () => {
    const {owner,save,setAuthority}=fixture();
    const hold=defer<boolean>();save.mockReturnValueOnce(hold.promise).mockResolvedValueOnce(true);
    owner.change(first);const pending=owner.add();owner.change(next);
    hold.resolve(false);expect(await pending).toBe(false);
    expect(owner.snapshot().text).toBe(next);
    expect(owner.snapshot().failed?.pattern).toBe(first);
    expect(await owner.retry()).toBe(true);setAuthority([initial,first]);
    expect(owner.snapshot().text).toBe(next);
    expect(owner.snapshot().failed).toBeNull();
  });
  it('never clears a new edit on late success, even when the user later retypes the same string', async () => {
    const {owner,save}=fixture();const hold=defer<boolean>();save.mockReturnValueOnce(hold.promise);
    owner.change(first);const pending=owner.add();owner.change(next);owner.change(first);
    hold.resolve(true);expect(await pending).toBe(true);
    expect(owner.snapshot().text).toBe(first);
  });
  it('uses current confirmed membership for retry/remove and does not discard unsubmitted addition', async () => {
    const {owner,save,setAuthority}=fixture();
    owner.change(next);save.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await owner.remove(initial)).toBe(false);
    setAuthority([initial,first]);
    expect(await owner.retry()).toBe(true);
    expect(save.mock.calls).toEqual([[[]],[[first]]]);
    expect(owner.snapshot().text).toBe(next);
  });
  it('dismisses only a failed operation, preserving current input and allowing a new submission', async () => {
    const {owner,save}=fixture();save.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    owner.change(first);await owner.add();owner.change(next);
    owner.discardFailure();expect(owner.snapshot().text).toBe(next);
    expect(await owner.add()).toBe(true);
    expect(save.mock.calls).toEqual([[[initial,first]],[[initial,next]]]);
  });
});
