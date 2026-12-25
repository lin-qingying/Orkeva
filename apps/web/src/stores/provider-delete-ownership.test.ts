import { ProviderConfigSchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { initialProviderReads, useProviderStore } from './providerStore';

const state = useProviderStore.getState;
const provider = (id: string, name=id) => ProviderConfigSchema.parse({ id, name, enabled: true });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => useProviderStore.setState({ providers: [], providerDeleteChanges: new Map(), providerEnabledChanges: new Map(), reads: initialProviderReads() }));
afterEach(() => vi.restoreAllMocks());

describe('provider deletion receipt ownership', () => {
  it('keeps the row on weak/failed acknowledgement, coalesces repeated confirmation and permits independent provider changes', async () => {
    const a = provider('delete-alpha'), b = provider('delete-beta');
    useProviderStore.setState({ providers: [a,b] });
    const hold = deferred<{ok: boolean}>();
    const first = vi.spyOn(apiClient, 'deleteProvider').mockReturnValueOnce(hold.promise)
      .mockRejectedValueOnce(new Error('private server error')).mockResolvedValueOnce({ok:true});
    const update = vi.spyOn(apiClient, 'updateProvider').mockResolvedValue({ provider: {...b,enabled:false} });
    const membership = state().getProviderMembership(a.id)!;
    const pending = state().deleteProvider(a.id,membership);
    expect(state().deleteProvider(a.id,membership)).toBe(pending);
    expect(state().providerDeleteChanges.get(a.id)).toEqual({phase:'pending'});
    expect(state().providers).toEqual([a,b]);
    expect(await state().setProviderEnabled(a.id,false)).toBe(false);
    expect(await state().setProviderEnabled(b.id,false)).toBe(true);
    expect(update.mock.calls).toEqual([[b.id,{enabled:false}]]);
    hold.resolve({ok:false});
    expect(await pending).toBe(false);
    expect(state().providerDeleteChanges.get(a.id)).toEqual({phase:'failed'});
    expect(state().providers).toEqual([a,{...b,enabled:false}]);
    expect(await state().deleteProvider(a.id,membership)).toBe(false);
    expect(state().providerDeleteChanges.get(a.id)).toEqual({phase:'failed'});
    expect(await state().deleteProvider(a.id,membership)).toBe(true);
    expect(state().providers).toEqual([{...b,enabled:false}]);
    expect(state().providerDeleteChanges.size).toBe(0);
    expect(first.mock.calls).toEqual([[a.id],[a.id],[a.id]]);
  });

  it('retires old confirmation and response on successful same-ID creation, without touching a fresh pending deletion', async () => {
    const old = provider('delete-aba','Old'), replacement = {...old,name:'Replacement'};
    useProviderStore.setState({providers:[old]});
    const first=deferred<{ok:boolean}>(), second=deferred<{ok:boolean}>();
    const remove=vi.spyOn(apiClient,'deleteProvider').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.spyOn(apiClient,'createProvider').mockResolvedValue({provider:replacement});
    const retired = state().getProviderMembership(old.id)!;
    const pending = state().deleteProvider(old.id,retired);
    await state().createProvider(replacement);
    const fresh = state().getProviderMembership(replacement.id)!;
    expect(fresh).not.toBe(retired);
    expect(state().providerDeleteChanges.size).toBe(0);
    expect(await state().deleteProvider(old.id,retired)).toBe(false);
    const next=state().deleteProvider(old.id,fresh);
    first.resolve({ok:true});expect(await pending).toBe(false);
    expect(state().providers).toEqual([replacement]);
    expect(state().providerDeleteChanges.get(old.id)).toEqual({phase:'pending'});
    second.reject(new Error('503'));expect(await next).toBe(false);
    expect(state().providerDeleteChanges.get(old.id)).toEqual({phase:'failed'});
    expect(remove).toHaveBeenCalledTimes(2);
  });

  it('retires an observed removed membership even when the same ID reappears; stale failure is silent', async () => {
    const old=provider('delete-read-aba','Old'), other=provider('delete-read-other'), next={...old,name:'New'};
    useProviderStore.setState({providers:[old,other]});
    const hold=deferred<{ok:boolean}>();
    vi.spyOn(apiClient,'deleteProvider').mockReturnValue(hold.promise);
    vi.spyOn(apiClient,'listProviders').mockResolvedValueOnce({providers:[other]}).mockResolvedValueOnce({providers:[next,other]});
    const membership=state().getProviderMembership(old.id)!;
    const pending=state().deleteProvider(old.id,membership);
    await state().retryProviderResource('providers');await state().retryProviderResource('providers');
    expect(state().getProviderMembership(next.id)).not.toBe(membership);
    hold.reject(new Error('retired HTTP failure'));expect(await pending).toBe(false);
    expect(state().providers).toEqual([next,other]);
    expect(state().providerDeleteChanges.size).toBe(0);
  });

  it('does not retire a live membership on ordinary same-ID updates, and old provider read cannot resurrect an acknowledged deletion', async () => {
    const a=provider('delete-journal'), b=provider('delete-journal-other');
    useProviderStore.setState({providers:[a,b]});
    const before=state().getProviderMembership(a.id);
    const list=deferred<{providers:typeof a[]}>();
    vi.spyOn(apiClient,'listProviders').mockReturnValueOnce(list.promise);
    vi.spyOn(apiClient,'updateProvider').mockResolvedValue({provider:{...a,name:'Renamed'}});
    vi.spyOn(apiClient,'deleteProvider').mockResolvedValue({ok:true});
    const reading=state().retryProviderResource('providers');
    await state().updateProvider(a.id,{name:'Renamed'});
    expect(state().getProviderMembership(a.id)).toBe(before);
    expect(await state().deleteProvider(a.id,before)).toBe(true);
    list.resolve({providers:[a,b]});await reading;
    expect(state().providers).toEqual([b]);
    expect(state().providerDeleteChanges.size).toBe(0);
  });
});
