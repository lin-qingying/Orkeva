import { ProviderConfigSchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { initialProviderReads, useProviderStore } from './providerStore';

const state=useProviderStore.getState;
const make=(id:string,enabled=true,name=id)=>ProviderConfigSchema.parse({id,name,enabled,
  models:[{id:'model',displayName:'Model',picked:true,pricing:{input:2,currency:'USD',overridden:true,source:'manual'}}]});
function deferred<T>() {
  let resolve!: (value: T)=>void, reject!: (reason: unknown)=>void;
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
beforeEach(()=>useProviderStore.setState({providers:[],providerEnabledChanges:new Map(),reads:initialProviderReads()}));
afterEach(()=>vi.restoreAllMocks());

describe('provider enabled acknowledgement ownership',()=>{
  it('coalesces repeated intent, preserves confirmed value and unrelated provider, and keeps rejected desired state until explicit retry',async()=>{
    const alpha=make('enabled-alpha'),beta=make('enabled-beta');
    useProviderStore.setState({providers:[alpha,beta]});
    const pending=deferred<{provider:typeof alpha}>();
    const update=vi.spyOn(apiClient,'updateProvider').mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({provider:{...beta,enabled:false}})
      .mockResolvedValueOnce({provider:{...alpha,enabled:false,name:'stale metadata'}});
    const first=state().setProviderEnabled(alpha.id,false);
    expect(state().setProviderEnabled(alpha.id,false)).toBe(first);
    expect(await state().setProviderEnabled(alpha.id,true)).toBe(false);
    expect(state().providers[0]?.enabled).toBe(true);
    expect(state().providerEnabledChanges.get(alpha.id)).toEqual({phase:'pending',value:false});
    expect(await state().setProviderEnabled(beta.id,false)).toBe(true);
    pending.reject(new Error('503'));
    expect(await first).toBe(false);
    expect(state().providerEnabledChanges.get(alpha.id)).toEqual({phase:'failed',value:false});
    expect(state().providers.map(p=>p.enabled)).toEqual([true,false]);
    expect(await state().setProviderEnabled(alpha.id,false)).toBe(true);
    expect(state().providers[0]).toEqual({...alpha,enabled:false});
    expect(state().providerEnabledChanges.size).toBe(0);
    expect(update.mock.calls).toEqual([[alpha.id,{enabled:false}],[beta.id,{enabled:false}],[alpha.id,{enabled:false}]]);
  });
  it('refuses wrong provider or unacknowledged enabled state without overwriting the requested record',async()=>{
    const a=make('weak-enabled'),b=make('other-enabled');
    useProviderStore.setState({providers:[a,b]});
    vi.spyOn(apiClient,'updateProvider').mockResolvedValueOnce({provider:{...b,enabled:false}}).mockResolvedValueOnce({provider:a});
    expect(await state().setProviderEnabled(a.id,false)).toBe(false);
    expect(await state().setProviderEnabled(a.id,false)).toBe(false);
    expect(state().providers).toEqual([a,b]);expect(state().providerEnabledChanges.get(a.id)).toEqual({phase:'failed',value:false});
  });
  it('does not roll back an accepted narrow enabled state when a prior list or editor acknowledgement arrives later',async()=>{
    const a=make('older-enabled');
    useProviderStore.setState({providers:[a]});
    const list=deferred<{providers:typeof a[]}>();
    const editor=deferred<{provider:typeof a}>();
    vi.spyOn(apiClient,'listProviders').mockReturnValueOnce(list.promise);
    vi.spyOn(apiClient,'updateProvider').mockReturnValueOnce(editor.promise).mockResolvedValueOnce({provider:{...a,enabled:false}});
    const read=state().retryProviderResource('providers'), rename=state().updateProvider(a.id,{name:'Edited name'});
    expect(await state().setProviderEnabled(a.id,false)).toBe(true);
    editor.resolve({provider:{...a,name:'Edited name'}});await rename;
    list.resolve({providers:[a]});await read;
    expect(state().providers[0]).toMatchObject({enabled:false,name:'Edited name'});
    expect(state().providerEnabledChanges.size).toBe(0);
  });
  it('does not inherit pending or failed intent on remove/recreate of the same provider ID',async()=>{
    const retired=make('replaced-enabled',true,'Old'),replacement={...retired,name:'New'};
    useProviderStore.setState({providers:[retired]});
    const first=deferred<{provider:typeof retired}>(),second=deferred<{provider:typeof retired}>();
    vi.spyOn(apiClient,'updateProvider').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    vi.spyOn(apiClient,'deleteProvider').mockResolvedValue({ok:true});
    vi.spyOn(apiClient,'createProvider').mockResolvedValue({provider:replacement});
    const old=state().setProviderEnabled(retired.id,false);
    await state().deleteProvider(retired.id);
    await state().createProvider(replacement);
    expect(state().providerEnabledChanges.has(replacement.id)).toBe(false);
    const fresh=state().setProviderEnabled(replacement.id,false);
    first.reject(new Error('old failure'));expect(await old).toBe(false);
    expect(state().providerEnabledChanges.get(replacement.id)).toEqual({phase:'pending',value:false});
    expect(state().providers[0]).toEqual(replacement);
    second.resolve({provider:{...replacement,enabled:false}});expect(await fresh).toBe(true);
    expect(state().providers[0]).toEqual({...replacement,enabled:false});
    expect(state().providerEnabledChanges.size).toBe(0);
  });
});
