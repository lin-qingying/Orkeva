import { CatalogStatusSchema, ProviderConfigSchema, ProviderPresetSchema } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { initialProviderReads, useProviderStore } from './providerStore';

const state = useProviderStore.getState;
const provider = (id: string, name=id, input=1) => ProviderConfigSchema.parse({
  id, name, priceRate: 1, models:[{id:'model',displayName:'Model',picked:true,pricing:{input,currency:'USD',source:'manual',overridden:true}}],
});
const preset=ProviderPresetSchema.parse({id:'custom',name:'Custom',note:'Fixture',primaryProtocol:'chat',endpoints:{}});
const catalog=(count: number)=>CatalogStatusSchema.parse({sourceUrl:'https://fixture.invalid',syncedAt:null,providerCount:1,modelCount:count,cacheBytes:1});
function deferred<T>() {
  let resolve!: (value: T)=>void, reject!: (error: unknown)=>void;
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
beforeEach(()=>useProviderStore.setState({providers:[],presets:[],catalogStatus:null,reads:initialProviderReads(),loading:false,syncingCatalog:false}));
afterEach(()=>vi.restoreAllMocks());

describe('independent provider resources',()=>{
  it('accepts provider and template success despite a failed catalog read; retries only catalog',async()=>{
    const list=vi.spyOn(apiClient,'listProviders').mockResolvedValue({providers:[provider('partial-a')]});
    const presets=vi.spyOn(apiClient,'listProviderPresets').mockResolvedValue({presets:[preset]});
    const status=vi.spyOn(apiClient,'getCatalogStatus').mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({status:catalog(12)});
    const sync=vi.spyOn(apiClient,'syncCatalog');
    await state().loadProviders();
    expect(state().providers.map(p=>p.id)).toEqual(['partial-a']);expect(state().presets).toEqual([preset]);
    expect(state().reads).toEqual({providers:{phase:'ready',confirmed:true},presets:{phase:'ready',confirmed:true},catalog:{phase:'error',confirmed:false}});
    await state().retryProviderResource('catalog');
    expect(state().catalogStatus?.modelCount).toBe(12);
    expect(list).toHaveBeenCalledTimes(1);expect(presets).toHaveBeenCalledTimes(1);expect(status).toHaveBeenCalledTimes(2);
    expect(sync).not.toHaveBeenCalled();
  });
  it('coalesces one resource, keeps last confirmed data on refresh failure and distinguishes genuine empty',async()=>{
    const pending=deferred<{providers:ReturnType<typeof provider>[]}>();
    const list=vi.spyOn(apiClient,'listProviders').mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({providers:[]});
    const one=state().retryProviderResource('providers'), two=state().retryProviderResource('providers');
    expect(one).toBe(two);expect(state().reads.providers).toEqual({phase:'loading',confirmed:false});
    pending.resolve({providers:[provider('last-known')]});await one;
    await state().retryProviderResource('providers');
    expect(state().reads.providers).toEqual({phase:'error',confirmed:true});
    expect(state().providers.map(p=>p.id)).toEqual(['last-known']);
    await state().retryProviderResource('providers');
    expect(state().reads.providers).toEqual({phase:'ready',confirmed:true});expect(state().providers).toEqual([]);
    expect(list).toHaveBeenCalledTimes(3);
  });
  it('does not let an older GET overwrite a newer catalog sync receipt or mark the resource failed',async()=>{
    const oldProviders=deferred<{providers:ReturnType<typeof provider>[]}>();
    const oldCatalog=deferred<{status:ReturnType<typeof catalog>}>();
    vi.spyOn(apiClient,'listProviders').mockReturnValueOnce(oldProviders.promise);
    vi.spyOn(apiClient,'getCatalogStatus').mockReturnValueOnce(oldCatalog.promise);
    vi.spyOn(apiClient,'syncCatalog').mockResolvedValueOnce({providers:[provider('new-sync')],status:catalog(44)});
    const p=state().retryProviderResource('providers'), c=state().retryProviderResource('catalog');
    await state().syncCatalog();
    oldProviders.resolve({providers:[provider('old-read')]});oldCatalog.reject(new Error('503'));
    await Promise.all([p,c]);
    expect(state().providers.map(x=>x.id)).toEqual(['new-sync']);expect(state().catalogStatus?.modelCount).toBe(44);
    expect(state().reads.catalog).toEqual({phase:'ready',confirmed:true});expect(state().reads.providers).toEqual({phase:'ready',confirmed:true});
  });
  it('can use another successful response while showing a newer failed read, and does not conflate explicit sync failure with GET errors',async()=>{
    const sync=deferred<{providers:ReturnType<typeof provider>[];status:ReturnType<typeof catalog>}>();
    vi.spyOn(apiClient,'syncCatalog').mockReturnValueOnce(sync.promise).mockRejectedValueOnce(new Error('sync refused'));
    vi.spyOn(apiClient,'listProviders').mockRejectedValueOnce(new Error('read refused'));
    const first=state().syncCatalog();
    await state().retryProviderResource('providers');
    sync.resolve({providers:[provider('usable-sync')],status:catalog(5)});await first;
    expect(state().providers.map(x=>x.id)).toEqual(['usable-sync']);
    expect(state().reads.providers).toEqual({phase:'error',confirmed:true});
    expect(state().reads.catalog).toEqual({phase:'ready',confirmed:true});
    await expect(state().syncCatalog()).rejects.toThrow('sync refused');
    expect(state().reads.catalog).toEqual({phase:'ready',confirmed:true});
  });
  it('preserves acknowledged create/edit/delete and narrow pricing while a list fetch is pending',async()=>{
    const a=provider('read-edit','Old A'),b=provider('read-delete','Deleted B'),p=provider('price-preserve','Price');
    useProviderStore.setState({providers:[a,b,p]});
    const old=deferred<{providers:ReturnType<typeof provider>[]}>();
    vi.spyOn(apiClient,'listProviders').mockReturnValueOnce(old.promise);
    vi.spyOn(apiClient,'updateProvider').mockResolvedValueOnce({provider:{...a,name:'New A'}});
    vi.spyOn(apiClient,'deleteProvider').mockResolvedValue({ok:true});
    vi.spyOn(apiClient,'createProvider').mockResolvedValue({provider:provider('created-during-read','New C')});
    vi.spyOn(apiClient,'patchModelPricing').mockResolvedValueOnce({modelId:'model',pricing:{...p.models[0]!.pricing!,input:8}});
    const read=state().retryProviderResource('providers');
    await state().updateProvider(a.id,{name:'New A'});
    await state().deleteProvider(b.id);
    await state().createProvider(provider('created-during-read','New C'));
    await state().patchModelPricing(p.id,{modelId:'model',operation:{kind:'manual',expectedCurrency:'USD',changes:{input:{expected:1,value:8}}}});
    old.resolve({providers:[a,b,{...p,name:'Other authoritative field'},provider('other-remote')]});await read;
    expect(state().providers.map(x=>x.id)).toEqual(['read-edit','price-preserve','other-remote','created-during-read']);
    expect(state().providers.find(x=>x.id===a.id)?.name).toBe('New A');
    expect(state().providers.find(x=>x.id===p.id)).toMatchObject({name:'Other authoritative field',models:[{pricing:{input:8}}]});
  });
});
