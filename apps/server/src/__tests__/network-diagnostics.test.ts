import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NetworkSettingsSchema, ProviderConfigSchema } from '@orkeva/shared';
import { fetch, ProxyAgent, Response } from 'undici';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelsCatalogService } from '../infrastructure/catalog/models-dev.js';
import { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import { logger } from '../infrastructure/logging/logger.js';
import { outboundFetch, probeOutboundNetwork } from '../infrastructure/net/outbound-fetch.js';
import { LocalProviderStore } from '../infrastructure/providers/provider-store.js';
import { executeHttpClientToolNode } from '../infrastructure/tools/live-tool-runtime.js';
import { httpFetchTool } from '../infrastructure/tools/runtime-tools.js';

vi.mock('undici', async (importOriginal) => ({
  ...await importOriginal<typeof import('undici')>(),
  fetch: vi.fn(),
  ProxyAgent: vi.fn(class InMemoryProxyAgent {}),
}));
vi.mock('../infrastructure/logging/logger.js', () => ({
  logger: { error: vi.fn(), warn: vi.fn() },
}));

const fixtureKey = 'fixture sample key';
const proxyUrl = 'http://sample-user:sample-password@proxy.invalid:9090';
const direct = NetworkSettingsSchema.parse({ proxyMode: 'direct' });
const viaProxy = NetworkSettingsSchema.parse({ proxyMode: 'manual', proxyUrl });
const target = 'https://fixture.invalid/v1beta';
const targetWithMetadata = 'https://fixture.invalid/fixture-route?sample-field=sample-value#sample-fragment';
const localDirs: string[] = [];

function tmpDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orkeva-network-diagnostic-'));
  localDirs.push(dir);
  return dir;
}

function providerStore(dir = tmpDir(), network = viaProxy) {
  const catalog = { lookup: () => undefined } as unknown as ModelsCatalogService;
  return new LocalProviderStore(dir, () => network, catalog);
}

const provider = ProviderConfigSchema.parse({
  id: 'fixture',
  name: 'Fixture',
  primaryProtocol: 'gemini',
  endpoints: { gemini: target },
  keys: [{ id: 'fixture-key', apiKey: fixtureKey }],
});

const mockedFetch = vi.mocked(fetch);

afterEach(() => {
  mockedFetch.mockReset();
  vi.clearAllMocks();
  for (const dir of localDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('network diagnostics and provider probes', () => {
  it('keeps origin-only target/proxy metadata while retaining the original request URL and proxy', async () => {
    mockedFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(probeOutboundNetwork(targetWithMetadata, viaProxy)).resolves.toMatchObject({
      ok: true, targetUrl: 'https://fixture.invalid', effectiveProxy: 'http://proxy.invalid:9090',
      statusCode: 204, message: 'HTTP 204',
    });
    expect(mockedFetch).toHaveBeenCalledWith(targetWithMetadata, expect.objectContaining({ method: 'HEAD' }));
    expect(ProxyAgent).toHaveBeenCalledWith(expect.objectContaining({ uri: proxyUrl }));
  });

  it('exposes only a known transport code and removes the original error/cause from model-facing errors', async () => {
    mockedFetch.mockRejectedValueOnce(new TypeError(`fixture error ${targetWithMetadata}`, {
      cause: Object.assign(new Error(proxyUrl), { code: 'ENOTFOUND' }),
    }));
    const error: unknown = await outboundFetch(targetWithMetadata, { method: 'GET' }, { globalNetwork: direct })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ message: 'Network fetch failed (ENOTFOUND)' });
    expect((error as Error).cause).toBeUndefined();
  });

  it('returns a safe diagnostic for malformed endpoint and unsupported proxy configuration', async () => {
    mockedFetch.mockRejectedValueOnce(new TypeError('fixture-invalid-url sample-value', {
      cause: { code: 'ERR_INVALID_URL' },
    }));
    await expect(probeOutboundNetwork('fixture-invalid-url sample-value', direct)).resolves.toMatchObject({
      ok: false, targetUrl: '[invalid URL]', effectiveProxy: null, message: 'Invalid network URL',
    });

    const socks = NetworkSettingsSchema.parse({
      proxyMode: 'manual', proxyUrl: 'socks5://sample-user:sample-password@proxy.invalid:1080',
    });
    const result = await probeOutboundNetwork(targetWithMetadata, socks);
    expect(result).toMatchObject({ ok: false, effectiveProxy: 'socks5://proxy.invalid:1080' });
    expect(result.message).toContain('HTTP/HTTPS');
    expect(JSON.stringify(result)).not.toContain('sample-password');
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it('preserves the cancellation description', async () => {
    await expect(outboundFetch(target, {}, { globalNetwork: direct, abortSignal: { aborted: true } }))
      .rejects.toThrow('Execution aborted');
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it('keeps Gemini query and header authentication on the wire, not in the two probe results', async () => {
    const store = providerStore();
    mockedFetch.mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: 'models/gemini-test' }] })));
    mockedFetch.mockResolvedValueOnce(new Response(null, { status: 200 }));

    const { result } = await store.fetchModels('fixture', provider);
    const modelResult = await store.testModel('fixture', 'gemini-test', provider);

    expect(result).toMatchObject({
      ok: true, endpointTested: 'https://fixture.invalid', effectiveProxy: 'http://proxy.invalid:9090',
    });
    expect(result.fetchedModels?.map((m) => m.id)).toEqual(['gemini-test']);
    expect(modelResult).toMatchObject({
      ok: true, endpointTested: 'https://fixture.invalid', effectiveProxy: 'http://proxy.invalid:9090',
    });

    expect(mockedFetch).toHaveBeenNthCalledWith(1, `${target}/models?key=${encodeURIComponent(fixtureKey)}`,
      expect.objectContaining({ method: 'GET', headers: { 'x-goog-api-key': fixtureKey } }));
    expect(mockedFetch).toHaveBeenNthCalledWith(2,
      `${target}/models/gemini-test:generateContent?key=${encodeURIComponent(fixtureKey)}`,
      expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'x-goog-api-key': fixtureKey }) }));
  });

  it.each([
    ['chat', '/v1/chat/completions', 'Authorization'],
    ['responses', '/v1/responses', 'Authorization'],
    ['anthropic', '/v1/messages', 'x-api-key'],
  ] as const)('keeps normal %s request URL and authentication intact', async (protocol, pathname, header) => {
    const store = providerStore();
    const draft = ProviderConfigSchema.parse({
      ...provider, primaryProtocol: protocol, endpoints: { [protocol]: 'https://fixture.invalid/v1' },
    });
    mockedFetch.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(store.testModel('fixture', 'fixture-model', draft)).resolves.toMatchObject({
      ok: true, endpointTested: 'https://fixture.invalid', effectiveProxy: 'http://proxy.invalid:9090',
    });
    expect(mockedFetch).toHaveBeenCalledWith('https://fixture.invalid' + pathname,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ [header]: header === 'Authorization' ? `Bearer ${fixtureKey}` : fixtureKey }),
      }));
  });

  it('does not include a userinfo authority or query in the target display', async () => {
    const url = 'https://sample-user:sample-password@[2001:db8::1]:8443/v1?opaque=sample-value';
    mockedFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(probeOutboundNetwork(url, direct)).resolves.toMatchObject({
      ok: true, targetUrl: 'https://[2001:db8::1]:8443', effectiveProxy: null,
    });
    expect(mockedFetch).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'HEAD' }));
  });

  it('limits provider HTTP error diagnostics and persisted lastError to status', async () => {
    const store = providerStore();
    store.upsert(provider);
    const upstream = JSON.stringify({ private: { token: fixtureKey }, details: 'sample trace' });
    mockedFetch.mockResolvedValueOnce(new Response(upstream, { status: 401 }));
    mockedFetch.mockResolvedValueOnce(new Response(upstream, { status: 503 }));

    const first = await store.fetchModels('fixture');
    const second = await store.testModel('fixture', 'gemini-test');

    expect(first.result).toMatchObject({
      ok: false, message: 'HTTP 401', endpointTested: 'https://fixture.invalid',
      effectiveProxy: 'http://proxy.invalid:9090',
    });
    expect(second).toMatchObject({
      ok: false, message: 'HTTP 503', endpointTested: 'https://fixture.invalid',
      effectiveProxy: 'http://proxy.invalid:9090',
    });
    expect(store.getRaw('fixture')?.lastError).toBe('HTTP 401');
  });

  it('never persists a draft discovery failure over the stored provider diagnostic', async () => {
    const store = providerStore();
    store.upsert({ ...provider, lastError: 'HTTP 401', lastFetchedAt: 17 });
    const saved = structuredClone(store.getRaw(provider.id));
    const draft = ProviderConfigSchema.parse({
      ...provider, endpoints: { gemini: 'https://fixture-new.invalid/v1beta' },
      keys: [{ id: 'fixture-key', apiKey: 'new-fixture-only-key' }],
    });
    mockedFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(store.fetchModels(provider.id, draft)).resolves.toMatchObject({ result: { ok: false, message: 'HTTP 503' } });
    expect(store.getRaw(provider.id)).toEqual(saved);
    mockedFetch.mockRejectedValueOnce(new Error('Synthetic upstream network failure'));
    await expect(store.fetchModels(provider.id, draft)).resolves.toMatchObject({ result: { ok: false } });
    expect(store.getRaw(provider.id)).toEqual(saved);
    mockedFetch.mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: 'models/fresh-draft' }] })));
    await expect(store.fetchModels(provider.id, draft)).resolves.toMatchObject({ result: { ok: true } });
    expect(store.getRaw(provider.id)).toEqual(saved);
    // A genuine saved-provider check retains the existing diagnostic behavior.
    mockedFetch.mockResolvedValueOnce(new Response(null, { status: 502 }));
    await expect(store.fetchModels(provider.id)).resolves.toMatchObject({ result: { ok: false, message: 'HTTP 502' } });
    expect(store.getRaw(provider.id)?.lastError).toBe('HTTP 502');
  });

  it('keeps only safe status information from a previously persisted provider diagnostic', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify({
      providers: [{ ...provider, lastError: `HTTP 401: private detail ${fixtureKey}` }],
    }));
    const store = providerStore(dir);
    expect(store.listPublic()[0]?.lastError).toBe('HTTP 401');
    expect(store.getRaw('fixture')?.keys[0]?.apiKey).toBe(fixtureKey);
  });

  it('does not log credential-bearing source text from corrupt config files', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'settings.json'), 'sample-settings-secret');
    fs.writeFileSync(path.join(dir, 'providers.json'), 'sample-provider-secret');
    providerStore(dir);
    new LocalSettingsStore(dir);
    expect(vi.mocked(logger.error).mock.calls).toEqual([
      ['providers', 'Failed to parse providers.json; backing up corrupt file'],
      ['settings', 'Failed to parse settings.json; backing up corrupt file'],
    ]);
  });

  it('keeps explicit successful HTTP tool content but only public metadata in its result', async () => {
    mockedFetch.mockResolvedValueOnce(new Response('ordinary requested payload', {
      status: 200, statusText: 'sample-upstream-status',
    }));
    const input = { url: targetWithMetadata, method: 'GET', maxChars: 200 } as const;
    expect(httpFetchTool.summarizeArgs(input)).toBe('GET https://fixture.invalid');
    await expect(httpFetchTool.execute(input, { repoPath: '/fixture', network: viaProxy })).resolves.toMatchObject({
      ok: true, data: {
        status: 200, statusText: 'OK', effectiveProxy: 'http://proxy.invalid:9090',
        body: 'ordinary requested payload',
      },
    });
  });

  it('keeps successful HTTP debugging headers and content available locally', async () => {
    mockedFetch.mockResolvedValueOnce(new Response('ordinary requested payload', {
      headers: {
        'Content-Type': 'text/plain; sample=sample-param',
        'Set-Cookie': 'sample-cookie=1',
        'Location': targetWithMetadata,
        'X-Example-Token': 'sample-header-token',
      },
    }));
    const result = await executeHttpClientToolNode({ toolKind: 'http_client', url: target, method: 'GET' }, direct);
    expect(result).toMatchObject({ status: 'ok', responsePreview: 'ordinary requested payload' });
    expect(result.responseHeaders).toMatchObject({
      'content-type': 'text/plain; sample=sample-param',
      'set-cookie': 'sample-cookie=1',
      location: targetWithMetadata,
      'x-example-token': 'sample-header-token',
    });
  });

  it.each([['HEAD', 204], ['GET', 200]] as const)(
    'records the explicitly empty successful HTTP body (%s %i) via the mocked transport', async (method, status) => {
      mockedFetch.mockResolvedValueOnce(new Response(null, { status }));
      const result = await executeHttpClientToolNode({ toolKind: 'http_client', url: target, method }, direct);
      expect(result).toMatchObject({
        status: 'ok', httpStatus: status, responsePreview: '', responseHeaders: {},
      });
      expect(typeof result.latencyMs).toBe('number');
      expect(result.error).toBeUndefined();
      expect(mockedFetch).toHaveBeenCalledExactlyOnceWith(target, expect.objectContaining({ method }));
    },
  );

  it('never forwards arbitrary HTTP error bodies or status phrases to models or live diagnostics', async () => {
    const response = () => new Response('sample-error-details', {
      status: 502, statusText: 'sample-upstream-status', headers: { 'Set-Cookie': 'sample-cookie=1' },
    });
    mockedFetch.mockResolvedValueOnce(response());
    mockedFetch.mockResolvedValueOnce(response());
    const input = { url: targetWithMetadata, method: 'GET', maxChars: 200 } as const;
    const tool = await httpFetchTool.execute(input, { repoPath: '/fixture', network: viaProxy });
    const node = await executeHttpClientToolNode({ toolKind: 'http_client', url: targetWithMetadata, method: 'GET' }, viaProxy);
    expect(tool).toMatchObject({ ok: false, error: 'HTTP 502', preview: 'HTTP 502' });
    expect(node).toMatchObject({ status: 'error', error: 'HTTP 502', networkErrors: ['HTTP 502'] });
    for (const secret of ['sample-error-details', 'sample-upstream-status', 'sample-cookie']) {
      expect(JSON.stringify(tool)).not.toContain(secret);
      expect(JSON.stringify(node)).not.toContain(secret);
    }
  });
});
