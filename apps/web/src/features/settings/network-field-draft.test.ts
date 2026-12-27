import { describe, expect, it, vi } from 'vitest';
import { createNetworkFieldDraft, integerNetworkField, textNetworkField, type NetworkFieldDraft } from './network-field-draft';

function deferred<T>() {
  let finish!: (result: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}

function field(initial: string) {
  let authority = initial;
  let draft: NetworkFieldDraft | null = null;
  const saves = vi.fn<(value: string) => Promise<boolean>>();
  const machine = createNetworkFieldDraft({
    ...textNetworkField, readAuthority: () => authority, save: saves, onDraft: next => { draft = next; },
  });
  return { ...machine, saves, authority: (value: string) => { authority = value; },
    view: () => draft?.text ?? authority, state: () => draft };
}

describe('Network field draft ownership', () => {
  it('leaves another unsubmitted active field alone through optimism, rejection, and related rollback', async () => {
    const proxy = field('old proxy'), bypass = field('old bypass');
    const wait = deferred<boolean>();
    proxy.saves.mockReturnValueOnce(wait.promise);
    proxy.change('new proxy');
    const pending = proxy.commit();
    proxy.authority('new proxy');
    bypass.change('  unsubmitted bypass draft  ');
    proxy.authority('old proxy');
    bypass.authority('restored server bypass');
    wait.finish(false);
    await pending;
    expect(proxy.state()).toEqual({ phase: 'failed', text: 'new proxy' });
    expect(bypass.view()).toBe('  unsubmitted bypass draft  ');
    expect(bypass.saves).not.toHaveBeenCalled();
  });

  it('does not overwrite a newer dirty value when an earlier same-field write succeeds', async () => {
    const proxy = field('server A');
    const old = deferred<boolean>();
    proxy.saves.mockReturnValueOnce(old.promise);
    proxy.change('explicit B');
    const committing = proxy.commit();
    proxy.change('  unsaved C  ');
    proxy.authority('server canonical B');
    old.finish(true);
    await committing;
    expect(proxy.state()).toEqual({ phase: 'editing', text: '  unsaved C  ' });
    expect(proxy.saves).toHaveBeenCalledTimes(1);
  });

  it('does not show an older failure when a newer explicit same-field save owns the draft', async () => {
    const proxy = field('server A');
    const old = deferred<boolean>(), newest = deferred<boolean>();
    proxy.saves.mockReturnValueOnce(old.promise).mockReturnValueOnce(newest.promise);
    proxy.change('explicit B');
    const committing = proxy.commit();
    proxy.change('explicit C');
    const latest = proxy.commit('explicit');
    old.finish(false);
    await committing;
    expect(proxy.state()).toEqual({ phase: 'saving', text: 'explicit C', attempt: 2 });
    proxy.authority('server canonical C');
    newest.finish(true);
    await latest;
    expect(proxy.state()).toBeNull();
    expect(proxy.view()).toBe('server canonical C');
  });

  it('coalesces the same normalized pending value and does not retry a failure by just tabbing past', async () => {
    const proxy = field('server A'), wait = deferred<boolean>();
    proxy.saves.mockReturnValueOnce(wait.promise).mockResolvedValueOnce(true);
    proxy.change(' B  ');
    const pending = proxy.commit();
    proxy.change('B');
    await proxy.commit('explicit');
    expect(proxy.saves).toHaveBeenCalledTimes(1);
    wait.finish(false);
    await pending;
    expect(proxy.state()).toEqual({ phase: 'failed', text: 'B' });
    await proxy.commit();
    expect(proxy.saves).toHaveBeenCalledTimes(1);
    proxy.authority('canonical B');
    await proxy.commit('explicit');
    expect(proxy.saves).toHaveBeenCalledTimes(2);
  });

  it('retries a deliberate newer value even when the store is showing an old rejected optimistic value', async () => {
    const proxy = field('server A'), wait = deferred<boolean>();
    proxy.saves.mockReturnValueOnce(wait.promise).mockResolvedValueOnce(true);
    proxy.change('B');
    const pending = proxy.commit();
    proxy.authority('B'); // Optimistic global state may linger behind a different queued field.
    proxy.change('  B ');
    wait.finish(false);
    await pending;
    expect(proxy.state()).toEqual({ phase: 'editing', text: '  B ' });
    await proxy.commit();
    expect(proxy.saves.mock.calls).toEqual([['B'], ['B']]);
  });

  it('rejects incomplete, nonintegral and out-of-range values rather than silently coercing them', () => {
    expect(integerNetworkField(5000, 300000).parse('2')).toBeUndefined();
    expect(integerNetworkField(5000, 300000).parse('big')).toBeUndefined();
    expect(integerNetworkField(0, 5).parse('7.8')).toBeUndefined();
    expect(integerNetworkField(0, 5).parse('0')).toBe(0);
    expect(integerNetworkField(0, 5).parse('')).toBeUndefined();
    expect(integerNetworkField(0, 5).parse('', true)).toBeUndefined();
  });

  it('invalid newer entry never submits or follows an older acknowledgement; deliberate correction saves', async () => {
    let draft: NetworkFieldDraft | null = null;
    let authority = 2;
    const hold = deferred<boolean>();
    const saves = vi.fn<(value: number) => Promise<boolean>>()
      .mockReturnValueOnce(hold.promise).mockResolvedValueOnce(true);
    const machine = createNetworkFieldDraft({
      ...integerNetworkField(0, 5), readAuthority: () => authority, save: saves,
      onDraft: next => { draft = next; },
    });
    machine.change('3');
    const pending = machine.commit();
    machine.change('', true);
    await machine.commit();
    expect(machine.isValid()).toBe(false);
    authority = 3;
    hold.finish(true);
    await pending;
    expect(draft).toEqual({ phase: 'editing', text: '', badInput: true });
    expect(saves.mock.calls).toEqual([[3]]);
    expect(machine.readEffectiveValue()).toBe(3);
    machine.change('');
    await machine.commit('explicit');
    expect(saves.mock.calls).toEqual([[3]]);
    machine.change('0');
    expect(machine.isValid()).toBe(true);
    await machine.commit();
    expect(saves.mock.calls).toEqual([[3], [0]]);
    expect(draft).toBeNull();
  });

  it('follows authority when pristine', async () => {
    const proxy = field('server A');
    proxy.authority('server updated');
    expect(proxy.view()).toBe('server updated');
    await proxy.commit();
    expect(proxy.saves).not.toHaveBeenCalled();
  });
});
