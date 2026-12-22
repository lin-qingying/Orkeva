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

  it('preserves prior numeric normalization and follows authority when pristine', async () => {
    expect(integerNetworkField(5000, 300000).parse('2', 62000)).toBe(5000);
    expect(integerNetworkField(5000, 300000).parse('big', 62000)).toBe(62000);
    expect(integerNetworkField(0, 5).parse('7.8', 1)).toBe(5);
    const proxy = field('server A');
    proxy.authority('server updated');
    expect(proxy.view()).toBe('server updated');
    await proxy.commit();
    expect(proxy.saves).not.toHaveBeenCalled();
  });
});
