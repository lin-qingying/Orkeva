import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { Headers, Response } from 'undici';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppSettingsSchema, ProviderConfigSchema } from '@orkeva/shared';
import type { ModelsCatalogService } from '../infrastructure/catalog/models-dev.js';
import { MultiProtocolLlmClient } from '../infrastructure/llm/llm-client.js';
import { outboundFetch } from '../infrastructure/net/outbound-fetch.js';
import { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { createProviderRoutes } from '../routes/providers.js';

vi.mock('../infrastructure/net/outbound-fetch.js', () => ({ outboundFetch: vi.fn() }));
vi.mock('../infrastructure/logging/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const originalOrigin = 'https://same-site.invalid';
const secondOrigin = 'https://second-configured.invalid';
const newOrigin = 'https://new-site.invalid';
const firstCredential = 'local-fixture-primary';
const hiddenCredential = 'local-fixture-inactive';
const replacementCredential = 'local-fixture-renewed';
const modelId = 'fixture-model';
const settings = () => AppSettingsSchema.parse({});
const catalog = { lookup: () => undefined } as unknown as ModelsCatalogService;
const endpoint = (origin: string) => origin + '/v1';

let data: string;
let store: LocalProviderStore;
let app: Hono;
beforeEach(() => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-provider-fixture-'));
  store = new LocalProviderStore(data, () => settings().network, catalog);
  app = new Hono().route('/api/providers', createProviderRoutes(store));
  // Every path, even an unexpected call, is in-memory. No live provider can be contacted.
  vi.mocked(outboundFetch).mockRejectedValue(new Error('No fixture gateway configured'));
});
afterEach(() => {
  vi.resetAllMocks();
  fs.rmSync(data, { recursive: true, force: true });
});

const request = (route: string, method = 'POST', body: unknown = {}) => app.request(
  '/api/providers' + route,
  { method, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) },
);
const durable = () => fs.readFileSync(path.join(data, 'providers.json'), 'utf8');
async function seed(withEndpoints = true) {
  const res = await request('', 'POST', {
    id: 'fixture', name: 'Config example',
    endpoints: withEndpoints ? { chat: endpoint(originalOrigin), responses: endpoint(secondOrigin) } : {},
    keys: [
      { id: 'primary', apiKey: firstCredential },
      { id: 'inactive', apiKey: hiddenCredential, enabled: false },
    ],
    streamEnabled: false, models: [{ id: modelId }],
  });
  expect(res.status).toBe(201);
  const { provider } = await res.json() as { provider: unknown };
  const saved = ProviderConfigSchema.parse(provider);
  expect(saved.keys.every(k => k.hasApiKey && k.apiKey.includes('••••'))).toBe(true);
  expect(JSON.stringify(saved)).not.toContain(firstCredential);
  return saved;
}
type Seen = { origin: string; path: string; method: string; account: string | undefined };
function allowMockGateway(...known: Array<{ origin: string; account?: string }>) {
  const seen: Seen[] = [];
  vi.mocked(outboundFetch).mockImplementation(async (rawUrl, init) => {
    const url = new URL(rawUrl);
    const headers = new Headers(init.headers);
    const account = headers.get('Authorization')?.replace(/^Bearer /, '') ??
      headers.get('x-api-key') ?? headers.get('x-goog-api-key') ?? undefined;
    // Only the ordinary expected operations with fixture keys get a local response.
    if (!known.some(k => k.origin === url.origin && k.account === account)) {
      throw new Error('Unexpected fixture destination or account');
    }
    const method = init.method || 'GET';
    seen.push({ origin: url.origin, path: url.pathname, method, account });
    const body = method === 'GET'
      ? url.pathname.startsWith('/v1beta/') ? {models:[{name:'models/'+modelId}]} : { data: [{ id: modelId }] }
      : { choices: [{ message: { content: 'fixture accepted' } }], usage: { total_tokens: 1 } };
    return { response: new Response(JSON.stringify(body)), effectiveProxy: null, clearGuard: vi.fn() };
  });
  return seen;
}
async function assertNeedsInput(res: { status: number; text(): Promise<string> }) {
  expect(res.status).toBe(409);
  const text = await res.text();
  expect(JSON.parse(text)).toMatchObject({ code: 'PROVIDER_CREDENTIAL_SOURCE_REQUIRED' });
  expect(text).not.toContain(firstCredential);
  expect(text).not.toContain(newOrigin);
}

describe('provider key scope in ordinary editing, discovery, and use', () => {
  it('preserves same-origin path edits, configured protocol slots, model discovery and regular model calls', async () => {
    const saved = await seed();
    const seen = allowMockGateway(
      { origin: originalOrigin, account: firstCredential },
      { origin: secondOrigin, account: firstCredential },
    );
    const update = await request('/fixture', 'PATCH', {
      name: 'Updated display name',
      endpoints: { chat: 'https://SAME-SITE.invalid:443/project/v2' },
      keys: saved.keys.map(k => ({ ...k, label: k.enabled ? 'Main key' : k.label })),
    });
    expect(update.status).toBe(200);
    expect(store.getRaw('fixture')?.endpoints.responses).toBe(endpoint(secondOrigin));
    expect(store.getRaw('fixture')?.models[0]?.id).toBe(modelId);
    const refreshed = await request('/fixture/fetch-models', 'POST', {
      endpoints: { chat: originalOrigin + '/draft/v3' },
    });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ result: { ok: true, fetchedModels: [{ id: modelId }] } });
    const probe = await request('/fixture/test-model', 'POST', {
      modelId, override: { primaryProtocol: 'responses' },
    });
    expect(probe.status).toBe(200);
    expect(await probe.json()).toMatchObject({ result: { ok: true, protocol: 'responses' } });
    const client = new MultiProtocolLlmClient(store, settings);
    const target = client.resolveTarget('fixture/' + modelId);
    expect((await client.streamTurn({ target, messages: [{ role: 'user', content: 'test' }] })).text)
      .toBe('fixture accepted');
    expect(seen).toEqual([
      { origin: originalOrigin, path: '/draft/v3/models', method: 'GET', account: firstCredential },
      { origin: secondOrigin, path: '/v1/responses', method: 'POST', account: firstCredential },
      { origin: originalOrigin, path: '/project/v2/chat/completions', method: 'POST', account: firstCredential },
    ]);
  });

  it('supports existing Anthropic and Gemini auth paths on the same approved origin', async () => {
    await seed();
    const calls = allowMockGateway({ origin: originalOrigin, account: firstCredential });
    const first = await request('/fixture', 'PATCH', {
      endpoints: { anthropic: originalOrigin + '/v1/messages', gemini: originalOrigin + '/v1beta/models' },
    });
    expect(first.status).toBe(200);
    for (const protocol of ['anthropic','gemini'] as const) {
      const listed = await request('/fixture/fetch-models', 'POST', { primaryProtocol: protocol });
      expect(listed.status).toBe(200);
      expect(await listed.json()).toMatchObject({ result: { ok: true, protocol, fetchedModels: [{ id: modelId }] } });
      const tested = await request('/fixture/test-model', 'POST', { modelId, override: { primaryProtocol: protocol } });
      const body = await tested.text();
      expect(JSON.parse(body)).toMatchObject({ result: { ok: true, protocol } });
      expect(body).not.toContain(firstCredential);
    }
    expect(calls.map(c=>c.path)).toEqual(['/v1/models','/v1/messages','/v1beta/models','/v1beta/models/fixture-model:generateContent']);
  });

  it('accepts explicitly re-entering the same credential during an address change', async () => {
    await seed();
    const seen = allowMockGateway({ origin: newOrigin, account: firstCredential });
    const saved = await request('/fixture','PATCH',{
      endpoints:{ chat: endpoint(newOrigin) }, keys:[{ id:'primary', apiKey:firstCredential }],
    });
    expect(saved.status).toBe(200);
    expect(await (await request('/fixture/fetch-models')).json()).toMatchObject({ result: { ok:true } });
    expect(seen).toHaveLength(1);
  });

  it('requests a credential for a new origin without modifying the original saved draft or contacting a gateway', async () => {
    const old = await seed();
    const original = durable();
    await assertNeedsInput(await request('/fixture', 'PATCH', { endpoints: { chat: endpoint(newOrigin) } }));
    await assertNeedsInput(await request('/fixture', 'PATCH', {
      endpoints: { chat: endpoint(newOrigin) }, keys: old.keys,
    }));
    await assertNeedsInput(await request('/fixture/fetch-models', 'POST', { endpoints: { chat: endpoint(newOrigin) } }));
    await assertNeedsInput(await request('/fixture/test-model', 'POST', {
      modelId, override: { endpoints: { chat: endpoint(newOrigin) }, keys: old.keys },
    }));
    expect(vi.mocked(outboundFetch)).not.toHaveBeenCalled();
    expect(durable()).toBe(original);
  });

  it('keeps partially edited saved accounts and never carries an inactive saved account to a new origin', async () => {
    const old = await seed();
    const changed = await request('/fixture', 'PATCH', {
      keys: [{ id: 'primary', label: 'Renamed' }, old.keys[1]!],
    });
    expect(changed.status).toBe(200);
    expect(store.getRaw('fixture')?.keys).toMatchObject([
      { id: 'primary', label: 'Renamed', apiKey: firstCredential },
      { id: 'inactive', enabled: false, apiKey: hiddenCredential },
    ]);
    const before = durable();
    await assertNeedsInput(await request('/fixture', 'PATCH', {
      endpoints: { anthropic: endpoint(newOrigin) },
      keys: [{ id: 'primary', apiKey: replacementCredential }, { id: 'inactive', enabled: false }],
    }));
    expect(durable()).toBe(before);
    expect(vi.mocked(outboundFetch)).not.toHaveBeenCalled();
  });

  it('allows discovery and tests with a freshly entered key, and binds it only after Save', async () => {
    await seed();
    const before = durable();
    const seen = allowMockGateway({ origin: newOrigin, account: replacementCredential });
    const draft = {
      endpoints: { chat: endpoint(newOrigin) },
      keys: [{ id: 'primary', apiKey: replacementCredential }],
    };
    expect(await (await request('/fixture/fetch-models','POST',draft)).json())
      .toMatchObject({ result: { ok: true } });
    expect(await (await request('/fixture/test-model','POST',{ modelId, override: draft })).json())
      .toMatchObject({ result: { ok: true } });
    expect(durable()).toBe(before);
    const updated = await request('/fixture', 'PATCH', draft);
    expect(updated.status).toBe(200);
    // A new instance reads the actual persisted configuration; execution still works normally.
    const reopened = new LocalProviderStore(data, () => settings().network, catalog);
    const client = new MultiProtocolLlmClient(reopened, settings);
    const target = client.resolveTarget('fixture/' + modelId);
    expect((await client.streamTurn({ target, messages: [{ role:'user', content:'test' }] })).text)
      .toBe('fixture accepted');
    expect(seen.map(s => s.origin)).toEqual([newOrigin,newOrigin,newOrigin]);
    expect(seen.every(s => s.account === replacementCredential)).toBe(true);
    expect(reopened.getRaw('fixture')?.endpoints.responses).toBe(endpoint(secondOrigin));
  });

  it('allows explicit clearing or re-entering the same value, never an implicit transfer through replacement', async () => {
    await seed();
    const first = durable();
    await assertNeedsInput(await request('', 'POST', {
      id: 'fixture', name: 'Edited', endpoints: { chat: endpoint(newOrigin) },
    }));
    expect(durable()).toBe(first);
    const seen = allowMockGateway({ origin: newOrigin }, { origin: newOrigin, account: firstCredential });
    const noKey = await request('/fixture', 'PATCH', {
      endpoints: { chat: endpoint(newOrigin) }, keys: [{ id:'primary', apiKey:'' }],
    });
    expect(noKey.status).toBe(200);
    expect(store.getRaw('fixture')?.keys[0]?.apiKey).toBe('');
    expect(await (await request('/fixture/fetch-models')).json()).toMatchObject({ result: { ok: true } });
    const reentered = await request('/fixture','PATCH',{ keys:[{ id:'primary', apiKey:firstCredential }] });
    expect(reentered.status).toBe(200);
    expect(await (await request('/fixture/fetch-models')).json()).toMatchObject({ result: { ok: true } });
    expect(seen.map(s=>s.account)).toEqual([undefined,firstCredential]);
  });

  it('probes the selected existing origin while a draft adds a different backup, but not that new destination', async () => {
    await seed();
    const before = durable();
    const seen = allowMockGateway({ origin: originalOrigin, account: firstCredential });
    const newBackup = { endpoints:{ anthropic:endpoint(newOrigin) } };
    const oldPrimary = await request('/fixture/fetch-models','POST',newBackup);
    expect(oldPrimary.status).toBe(200);
    expect(await oldPrimary.json()).toMatchObject({result:{ok:true,protocol:'chat'}});
    const model = { id:modelId,protocolOverride:'gemini' };
    const oldFallback = await request('/fixture/test-model','POST',{
      modelId,override:{ ...newBackup,models:[model] },
    });
    expect(oldFallback.status).toBe(200);
    expect(await oldFallback.json()).toMatchObject({result:{ok:true,protocol:'gemini'}});
    expect(seen.map(x=>x.origin)).toEqual([originalOrigin,originalOrigin]);
    await assertNeedsInput(await request('/fixture','PATCH',newBackup));
    await assertNeedsInput(await request('/fixture/fetch-models','POST',{
      ...newBackup,primaryProtocol:'anthropic',
    }));
    // The requested protocols have no configured address, so the unsaved backup
    // would be used by both discovery and model tests. It requires a fresh key.
    const newFallback = { endpoints:{ chat:'',responses:'',anthropic:endpoint(newOrigin) } };
    await assertNeedsInput(await request('/fixture/fetch-models','POST',newFallback));
    await assertNeedsInput(await request('/fixture/test-model','POST',{
      modelId,override:{ ...newFallback,models:[model] },
    }));
    expect(vi.mocked(outboundFetch)).toHaveBeenCalledTimes(2);
    expect(durable()).toBe(before);
  });

  it('treats the first real address, changed scheme, and changed port as a new source', async () => {
    await seed(false);
    const empty = await request('/fixture/fetch-models');
    expect(await empty.json()).toMatchObject({ result: { ok: false, message: 'Missing endpoint URL' } });
    await assertNeedsInput(await request('/fixture','PATCH',{ endpoints:{ chat:endpoint(originalOrigin) } }));
    expect((await request('/fixture','PATCH',{
      endpoints:{ chat:endpoint(originalOrigin) }, keys:[{ id:'primary', apiKey:firstCredential }],
    })).status).toBe(200);
    await assertNeedsInput(await request('/fixture','PATCH',{ endpoints:{ chat:'http://same-site.invalid/v1' } }));
    await assertNeedsInput(await request('/fixture','PATCH',{ endpoints:{ chat:'https://same-site.invalid:8443/v1' } }));
    expect(vi.mocked(outboundFetch)).not.toHaveBeenCalled();
  });
});
