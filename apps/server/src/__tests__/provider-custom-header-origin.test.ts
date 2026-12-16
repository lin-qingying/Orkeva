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

const origin = 'https://header-original.invalid';
const sibling = 'https://header-sibling.invalid';
const next = 'https://header-next.invalid';
const exampleHeader = 'X-Example-Context';
const originalValue = 'fixture-context-original';
const updatedValue = 'fixture-context-renewed';
const previousHeaders = { [exampleHeader]: originalValue };
const models = [{ id: 'fixture-model' }];
const settings = () => AppSettingsSchema.parse({});
const catalog = { lookup: () => undefined } as unknown as ModelsCatalogService;
const endpoint = (site: string) => site + '/v1';
const gateway = vi.mocked(outboundFetch);

let data: string;
let store: LocalProviderStore;
let app: Hono;

beforeEach(() => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-custom-header-fixture-'));
  store = new LocalProviderStore(data, () => settings().network, catalog);
  app = new Hono().route('/api/providers', createProviderRoutes(store));
  // No path ever goes to the network, including an unexpected request.
  gateway.mockRejectedValue(new Error('No response configured in the fixture gateway'));
});
afterEach(() => {
  vi.resetAllMocks();
  fs.rmSync(data, { recursive: true, force: true });
});

const request = (route: string, method = 'POST', body: unknown = {}) => app.request(
  '/api/providers' + route,
  { method, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) },
);
const file = () => fs.readFileSync(path.join(data, 'providers.json'), 'utf8');

async function seed(withEndpoints = true) {
  const answer = await request('', 'POST', {
    id: 'fixture', name: 'Local fixture',
    endpoints: withEndpoints ? { chat: endpoint(origin), responses: endpoint(sibling) } : {},
    customHeaders: previousHeaders, models, streamEnabled: false,
  });
  expect(answer.status).toBe(201);
  const { provider } = await answer.json() as { provider: unknown };
  return ProviderConfigSchema.parse(provider);
}

async function mustReenter(answer: { status: number; text(): Promise<string> }) {
  expect(answer.status).toBe(409);
  const payload = await answer.text();
  expect(JSON.parse(payload)).toMatchObject({ code: 'PROVIDER_CUSTOM_HEADER_SOURCE_REQUIRED' });
  expect(payload).not.toContain(originalValue);
  expect(payload).not.toContain(next);
}

function useGateway(...accepted: Array<{ origin: string; value: string | null }>) {
  const seen: Array<{ origin: string; value: string | null; path: string }> = [];
  gateway.mockImplementation(async (rawUrl, init) => {
    const url = new URL(rawUrl);
    const value = new Headers(init.headers).get(exampleHeader);
    if (!accepted.some(entry => entry.origin === url.origin && entry.value === value)) {
      throw new Error('Unexpected fixture request');
    }
    seen.push({ origin: url.origin, value, path: url.pathname });
    const payload = init.method === 'GET'
      ? { data: models }
      : { choices: [{ message: { content: 'fixture accepted' } }], usage: { total_tokens: 1 } };
    return { response: new Response(JSON.stringify(payload)), effectiveProxy: null, clearGuard: vi.fn() };
  });
  return seen;
}

describe('provider custom-header origin scope', () => {
  it('preserves same-origin edits, the saved header, and ordinary discovery and model requests', async () => {
    const prior = await seed();
    const seen = useGateway({ origin, value: originalValue }, { origin: sibling, value: originalValue });
    const update = await request('/fixture', 'PATCH', {
      endpoints: { ...prior.endpoints, chat: 'https://HEADER-ORIGINAL.invalid:443/changed/v2' },
      customHeaders: prior.customHeaders,
    });
    expect(update.status).toBe(200);
    expect(store.getRaw('fixture')?.customHeaders).toEqual(previousHeaders);
    const list = await request('/fixture/fetch-models');
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ result: { ok: true, fetchedModels: models } });
    const test = await request('/fixture/test-model', 'POST', {
      modelId: models[0]!.id, override: { primaryProtocol: 'responses' },
    });
    expect(await test.json()).toMatchObject({ result: { ok: true, protocol: 'responses' } });
    const llm = new MultiProtocolLlmClient(store, settings);
    const target = llm.resolveTarget('fixture/' + models[0]!.id);
    expect((await llm.streamTurn({ target, messages: [{ role: 'user', content: 'fixture' }] })).text)
      .toBe('fixture accepted');
    expect(seen).toEqual([
      { origin, value: originalValue, path: '/changed/v2/models' },
      { origin: sibling, value: originalValue, path: '/v1/responses' },
      { origin, value: originalValue, path: '/changed/v2/chat/completions' },
    ]);
  });

  it('asks for action instead of accepting a prefilled or omitted header when saving a new address', async () => {
    const prior = await seed();
    const before = file();
    const changed = { ...prior.endpoints, chat: endpoint(next) };
    await mustReenter(await request('/fixture', 'PATCH', { endpoints: changed }));
    await mustReenter(await request('/fixture', 'PATCH', {
      endpoints: changed, customHeaders: prior.customHeaders,
    }));
    // The create route may replace an existing ID; omitted headers still are not a clear action.
    await mustReenter(await request('', 'POST', { id:'fixture', name:'Edited', endpoints: changed }));
    expect(file()).toBe(before);
    expect(gateway).not.toHaveBeenCalled();
  });

  it('requires separate action for a saved key and a saved custom header on the same address change', async () => {
    await seed();
    const savedKey = 'fixture-key-original';
    const nextKey = 'fixture-key-renewed';
    const account = { id: 'account', label: 'Local account', enabled: true };
    expect((await request('/fixture', 'PATCH', { keys: [{ ...account, apiKey: savedKey }] })).status).toBe(200);
    const before = file();
    const endpoints = { chat: endpoint(next) };
    const missingKey = await request('/fixture', 'PATCH', { endpoints, customHeaders: {} });
    expect(missingKey.status).toBe(409);
    expect(await missingKey.json()).toMatchObject({ code: 'PROVIDER_CREDENTIAL_SOURCE_REQUIRED' });

    const keys = [{ ...account, apiKey: nextKey }];
    await mustReenter(await request('/fixture', 'PATCH', { endpoints, keys }));
    expect(file()).toBe(before);

    const save = await request('/fixture', 'PATCH', {
      endpoints, keys, customHeaders: { [exampleHeader]: updatedValue },
    });
    expect(save.status).toBe(200);
    expect(await save.text()).not.toContain(nextKey);
    expect(store.getRaw('fixture')?.customHeaders).toEqual({ [exampleHeader]: updatedValue });
    expect(gateway).not.toHaveBeenCalled();
  });

  it('protects each probe’s actual destination, not unrelated unselected draft addresses', async () => {
    const prior = await seed();
    const before = file();
    const seen = useGateway({ origin, value: originalValue });
    const draft = { ...prior, endpoints: { ...prior.endpoints, anthropic: endpoint(next) } };
    const oldPrimary = await request('/fixture/fetch-models', 'POST', draft);
    expect(await oldPrimary.json()).toMatchObject({ result: { ok: true, protocol: 'chat' } });
    const newPrimary = { ...draft, primaryProtocol: 'anthropic' };
    await mustReenter(await request('/fixture/fetch-models', 'POST', newPrimary));
    const model = { id: models[0]!.id, protocolOverride:'gemini' };
    const oldFallback = await request('/fixture/test-model', 'POST', {
      modelId: model.id, override: { ...draft, models:[model] },
    });
    expect(await oldFallback.json()).toMatchObject({ result:{ok:true,protocol:'gemini'} });
    await mustReenter(await request('/fixture/test-model','POST',{
      modelId: model.id, override:{ ...draft, models:[model], endpoints:{
        ...draft.endpoints, chat:'', responses:'',
      } },
    }));
    expect(seen.map(s => s.origin)).toEqual([origin, origin]);
    expect(gateway).toHaveBeenCalledTimes(2);
    expect(file()).toBe(before);
  });

  it('lets an existing editor remove the old header, save the new address, then add a header for that source', async () => {
    const prior = await seed();
    const seen = useGateway({ origin: next, value: null }, { origin: next, value: updatedValue });
    const clear = await request('/fixture','PATCH',{
      endpoints:{ ...prior.endpoints, chat:endpoint(next) }, customHeaders:{},
    });
    expect(clear.status).toBe(200);
    expect(store.getRaw('fixture')?.customHeaders).toEqual({});
    expect(await (await request('/fixture/fetch-models')).json()).toMatchObject({result:{ok:true}});
    const set = await request('/fixture','PATCH',{customHeaders:{[exampleHeader]:updatedValue}});
    expect(set.status).toBe(200);
    const restarted = new LocalProviderStore(data, () => settings().network, catalog);
    expect(await restarted.fetchModels('fixture')).toMatchObject({result:{ok:true}});
    expect(seen.map(s=>s.value)).toEqual([null,updatedValue]);
  });

  it('allows an explicitly different header at the new address without auto-saving a probe draft', async () => {
    const prior = await seed();
    const before = file();
    const seen = useGateway({ origin: next, value: updatedValue });
    const draft = {
      endpoints: { ...prior.endpoints, chat: endpoint(next) },
      customHeaders: { [exampleHeader]: updatedValue },
    };
    expect(await (await request('/fixture/fetch-models','POST',draft)).json()).toMatchObject({result:{ok:true}});
    expect(file()).toBe(before);
    const confirmed = await request('/fixture','PATCH',draft);
    expect(confirmed.status).toBe(200);
    expect(store.getRaw('fixture')?.customHeaders).toEqual(draft.customHeaders);
    expect(seen).toHaveLength(1);
  });

  it('requires explicit action for the first configured address if an opaque header was already saved', async () => {
    const prior = await seed(false);
    const before = file();
    expect(await (await request('/fixture/fetch-models')).json())
      .toMatchObject({result:{ok:false,message:'Missing endpoint URL'}});
    await mustReenter(await request('/fixture','PATCH',{
      endpoints:{...prior.endpoints,chat:endpoint(next)},customHeaders:prior.customHeaders,
    }));
    expect(file()).toBe(before);
    expect(gateway).not.toHaveBeenCalled();
  });
});
