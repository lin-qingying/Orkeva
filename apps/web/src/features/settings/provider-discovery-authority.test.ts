import { ProviderConfigSchema, type ProviderConfig } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { createProviderDiscoveryAuthority } from './provider-discovery-authority';

const original = ProviderConfigSchema.parse({
  id: 'fixture', name: 'Synthetic provider', primaryProtocol: 'chat',
  endpoints: { chat: 'http://127.0.0.1:1/a', responses: 'http://127.0.0.1:1/responses' },
  keys: [{ id: 'local', apiKey: 'fixture-only-a' }], proxyMode: 'direct',
  models: [{ id: 'picked' }],
});

describe('provider model discovery connection authority', () => {
  it('invalidates A → B → A, admits an independent request, and never ends it with an old receipt', () => {
    const authority = createProviderDiscoveryAuthority(original, '60000');
    const a = authority.begin()!;
    expect(authority.begin()).toBeNull();
    const b = { ...original, endpoints: { ...original.endpoints, chat: 'http://127.0.0.1:1/b' } };
    expect(authority.synchronize(b, '60000')).toBe(true);
    expect(authority.owns(a)).toBe(false);
    expect(authority.synchronize(original, '60000')).toBe(true);
    const newer = authority.begin()!;
    expect(authority.generation).toBe(2);
    authority.finish(a);
    expect(authority.owns(newer)).toBe(true);
    authority.revoke();
    expect(authority.owns(newer)).toBe(false);
    expect(authority.begin()).not.toBeNull();
  });

  it('retains an active discovery for display/selected model, pricing and unrelated preference edits', () => {
    const authority = createProviderDiscoveryAuthority(original, '60000');
    const request = authority.begin()!;
    const unrelated: ProviderConfig = {
      ...original, name: 'Renamed synthetic', priceRate: 2, maxConcurrency: 8, maxRetries: 4,
      streamEnabled: false, extraBody: '{"synthetic":"only request body"}', proxyUrl: 'unused when direct',
      keys: original.keys.map(key => ({ ...key, label: 'Renamed account', weight: 40 })),
      models: original.models.map(row => ({ ...row, picked: false, displayName: 'Edited model', userEdited: true })),
    };
    expect(authority.synchronize(unrelated, '60000.0')).toBe(false);
    expect(authority.owns(request)).toBe(true);
    expect(authority.generation).toBe(0);
  });

  it.each([
    ['provider identity', { ...original, id: 'other' }],
    ['protocol', { ...original, primaryProtocol:'responses' as const }],
    ['endpoint', { ...original, endpoints:{...original.endpoints,chat:'http://127.0.0.1:1/b'} }],
    ['credential', { ...original, keys:original.keys.map(key=>({...key,apiKey:'fixture-only-b'})) }],
    ['key enabled state', { ...original, keys:original.keys.map(key=>({...key,enabled:false})) }],
    ['routing', { ...original, keyRoutingStrategy:'weighted' as const }],
    ['authorization', { ...original, authHeader:'bearer' as const }],
    ['headers', { ...original, customHeaders:{'X-Fixture':'synthetic'} }],
    ['proxy configuration', { ...original, proxyMode:'custom' as const,proxyUrl:'http://127.0.0.1:1' }],
  ] as const)('revokes a pending receipt after changing %s', (_label,next) => {
    const authority=createProviderDiscoveryAuthority(original,'60000');
    const request=authority.begin()!;
    expect(authority.synchronize(next,'60000')).toBe(true);
    expect(authority.owns(request)).toBe(false);
  });

  it('revokes immediately on a partial timeout edit, even if the previous valid value returns', () => {
    const authority=createProviderDiscoveryAuthority(original,'60000');
    const request=authority.begin()!;
    expect(authority.synchronize(original,'')).toBe(true);
    expect(authority.synchronize(original,'60000')).toBe(true);
    expect(authority.owns(request)).toBe(false);
    const replacement=authority.begin()!;
    expect(authority.synchronize(original,'70000')).toBe(true);
    expect(authority.owns(replacement)).toBe(false);
  });
});
