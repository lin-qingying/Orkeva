import { AppSettingsSchema, applySettingsPatch } from '@orkeva/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({
  getSettings: vi.fn(),
  updateSettings: vi.fn(),
  resetSettings: vi.fn(),
}));
vi.mock('../services/api-client', () => ({ apiClient: client }));

import { useSettingsStore } from './settingsStore';

import { useMcpConfigStore } from './mcp-config-store';

describe('MCP resource queue', () => {
  const a = {id:'alpha', name:'Alpha', command:'synthetic-never-start-alpha',args:[],env:{},enabled:true};
  const b = {id:'beta', name:'Beta', command:'synthetic-never-start-beta',args:[],env:{},enabled:true};
  const c = {id:'gamma', name:'Gamma', command:'synthetic-never-start-gamma',args:[],env:{},enabled:true};
  const original = AppSettingsSchema.parse({mcpServers:[a,b]});
  const state = ()=>({...useSettingsStore.getState(),...useMcpConfigStore.getState()});
  const toggle = (server:typeof a,enabled:boolean)=>state().patchMcpServers({kind:'toggle',server,enabled});
  const deferred = () => {
    let resolve!: (value: unknown)=>void, reject!: (error:Error)=>void;
    const promise = new Promise((yes,no)=>{resolve=yes;reject=no;});
    return {promise,resolve,reject};
  };
  beforeEach(async () => {
    vi.resetAllMocks();
    useMcpConfigStore.setState({mcpErrors:{},mcpAddFailed:false});
    client.getSettings.mockResolvedValue({settings:original});
    await state().loadSettings();
  });
  it('rebases queued Beta against confirmed Alpha after a rejected Alpha; rollback visible while Beta remains pending',async()=>{
    const first=deferred(), second=deferred();client.updateSettings.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const offA=toggle(a,false), offB=toggle(b,false);
    expect(state().settings?.mcpServers).toEqual([{...a,enabled:false},{...b,enabled:false}]);
    await Promise.resolve();expect(client.updateSettings).toHaveBeenCalledExactlyOnceWith({mcpServers:[{...a,enabled:false},b]});
    first.reject(new Error('synthetic rejection'));await expect(offA).resolves.toBe(false);
    await vi.waitFor(()=>expect(client.updateSettings).toHaveBeenCalledTimes(2));
    expect(client.updateSettings).toHaveBeenLastCalledWith({mcpServers:[a,{...b,enabled:false}]});
    expect(state().settings?.mcpServers).toEqual([a,{...b,enabled:false}]);
    expect(state().mcpErrors).toEqual({alpha:'toggle'});
    second.resolve({settings:applySettingsPatch(original,{mcpServers:[a,{...b,enabled:false}]})});
    await expect(offB).resolves.toBe(true);expect(state().settings?.mcpServers).toEqual([a,{...b,enabled:false}]);
    expect(state().mcpErrors).toEqual({alpha:'toggle'});expect(state().mcpPending).toEqual([]);
  });
  it('queued add and queued remove never carry rejected toggles, malformed receipts reject and keep confirmed authority',async()=>{
    const first=deferred();client.updateSettings.mockReturnValueOnce(first.promise).mockResolvedValueOnce({settings:applySettingsPatch(original,{mcpServers:[a,b,c]})});
    const offA=toggle(a,false), add=state().patchMcpServers({kind:'add',server:c});await Promise.resolve();
    expect(await state().patchMcpServers({kind:'add',server:{...c,id:'other'}})).toBe(false);
    first.reject(new Error('synthetic rejection'));await expect(offA).resolves.toBe(false);await expect(add).resolves.toBe(true);
    expect(client.updateSettings).toHaveBeenLastCalledWith({mcpServers:[a,b,c]});
    const badToggle=deferred();client.updateSettings.mockReturnValueOnce(badToggle.promise).mockResolvedValueOnce({settings:applySettingsPatch(original,{mcpServers:[a,c]})});
    const offC=toggle(c,false), remove=state().patchMcpServers({kind:'remove',server:b,index:1});
    await Promise.resolve();badToggle.resolve({settings:{mcpServers:[{id:'bad'}]}});
    await expect(offC).resolves.toBe(false);await expect(remove).resolves.toBe(true);
    expect(client.updateSettings).toHaveBeenLastCalledWith({mcpServers:[a,c]});expect(state().settings?.mcpServers).toEqual([a,c]);
  });
  it('keeps a later toggle on the same server and avoids writing an already-authoritative undo',async()=>{
    const first=deferred();client.updateSettings.mockReturnValueOnce(first.promise);
    const off=toggle(a,false), on=toggle({...a,enabled:false},true);
    await Promise.resolve();first.reject(new Error('synthetic rejection'));
    await expect(off).resolves.toBe(false);await expect(on).resolves.toBe(true);
    expect(client.updateSettings).toHaveBeenCalledTimes(1);expect(state().settings?.mcpServers).toEqual([a,b]);
    expect(state().mcpErrors).toEqual({});
  });
  it('serializes interleaved ordinary settings writes without copying optimistic unrelated values into MCP receipt',async()=>{
    const first=deferred();client.updateSettings.mockReturnValueOnce(first.promise);
    const off=toggle(a,false);
    client.updateSettings.mockResolvedValueOnce({settings:applySettingsPatch(original,{locale:'zh-CN'})});
    const locale=state().patchSettings({locale:'zh-CN'});
    client.updateSettings.mockResolvedValueOnce({settings:applySettingsPatch(original,{locale:'zh-CN',mcpServers:[a,{...b,enabled:false}]})});
    const later=toggle(b,false);
    await Promise.resolve();first.reject(new Error('synthetic rejection'));
    await expect(off).resolves.toBe(false);await expect(locale).resolves.toBe(true);await expect(later).resolves.toBe(true);
    expect(state().settings?.locale).toBe('zh-CN');
    expect(state().settings?.mcpServers).toEqual([a,{...b,enabled:false}]);
    expect(client.updateSettings).toHaveBeenNthCalledWith(2,{locale:'zh-CN'});
    expect(client.updateSettings).toHaveBeenNthCalledWith(3,{mcpServers:[a,{...b,enabled:false}]});
  });
});
