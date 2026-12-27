import { ProviderConfigSchema, type ProviderProbeResult } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../services/api-client';
import { useProviderStore } from './providerStore';

afterEach(()=>vi.restoreAllMocks());

describe('provider store discovery receipt ownership', () => {
  it('does not merge a provider payload returned from a draft probe into the saved store', async () => {
    const saved=ProviderConfigSchema.parse({id:'fixture',name:'Saved provider',endpoints:{chat:'http://127.0.0.1:1/a'}});
    const draft={...saved,name:'Draft provider',endpoints:{...saved.endpoints,chat:'http://127.0.0.1:1/b'}};
    const result:ProviderProbeResult={ok:true,protocol:'chat',endpointTested:'http://127.0.0.1:1',latencyMs:1,message:'synthetic',fetchedModels:[]};
    useProviderStore.setState({ providers:[saved] });
    const fetch=vi.spyOn(apiClient,'fetchProviderModels').mockResolvedValueOnce({result,provider:draft})
      .mockResolvedValueOnce({result,provider:{...saved,lastFetchedAt:10}});
    await expect(useProviderStore.getState().fetchModels(saved.id,draft)).resolves.toMatchObject({result});
    expect(useProviderStore.getState().providers).toEqual([saved]);
    await useProviderStore.getState().fetchModels(saved.id);
    expect(useProviderStore.getState().providers[0]?.lastFetchedAt).toBe(10);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
