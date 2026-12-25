import fs from 'node:fs';
import path from 'node:path';
import {
  ModelPricingMutationResponseSchema,
  ProviderConfigSchema,
  editableModelPricingFields,
  hasNumericModelPricing,
  sameModelPricing,
  type AuthHeaderStrategy,
  type InputModality,
  type ModelPricing,
  type ModelPricingMutationRequest,
  type ModelPricingMutationResponse,
  type NetworkSettings,
  type OutputModality,
  type ProviderConfig,
  type ProviderEndpoints,
  type ProviderKeyAccount,
  type ProviderModelEntry,
  type ProviderProbeResult,
  type ProviderRateMutationRequest,
  type WireProtocol,
} from '@orkeva/shared';
import type { ModelsCatalogService } from '../catalog/models-dev.js';
import { logger } from '../logging/logger.js';
import { httpFailureDiagnostic, networkDiagnosticOrigin, networkErrorDiagnostic, storedProbeDiagnostic } from '../net/network-diagnostics.js';
import { outboundFetch } from '../net/outbound-fetch.js';
import { buildModelsListUrl, inferMakerLabel, normalizeEndpoints } from './url-normalizer.js';

function maskSecret(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

type ProviderKeyDraft = Omit<ProviderKeyAccount, 'apiKey'> & { apiKey?: string };
type ProviderDraft = Omit<ProviderConfig, 'keys' | 'customHeaders'> & {
  keys?: ProviderKeyDraft[];
  customHeaders?: ProviderConfig['customHeaders'];
};
export type ProviderUpdate = Omit<Partial<ProviderDraft>, 'endpoints'> & {
  endpoints?: Partial<ProviderEndpoints>;
};

export class ProviderCredentialSourceError extends Error {
  constructor() {
    super('Re-enter the saved API keys for the new provider address, or explicitly remove them. Your saved configuration was not changed.');
  }
}

export class ProviderCustomHeaderSourceError extends Error {
  constructor() {
    super('Remove the saved custom headers or enter different values before using a new provider address. Your saved configuration was not changed.');
  }
}

export class ProviderModelIdentityConflict extends Error {
  constructor() {
    super('Model IDs must identify a single saved model before changing provider configuration.');
  }
}

/** Existing model prices belong to the current scoped Pricing record. The
 * editor still owns model membership, metadata, and initial facts for new IDs. */
function withCurrentModelPricing(current: ProviderModelEntry[], submitted: ProviderModelEntry[]): ProviderModelEntry[] {
  const known = new Map<string, ProviderModelEntry>();
  const ambiguous = new Set<string>();
  const seen = new Set<string>();
  for (const model of current) {
    if (known.has(model.id)) ambiguous.add(model.id);
    else known.set(model.id, model);
  }
  return submitted.map(model => {
    if (seen.has(model.id) || ambiguous.has(model.id)) throw new ProviderModelIdentityConflict();
    seen.add(model.id);
    const saved = known.get(model.id);
    return saved ? { ...model, pricing: saved.pricing } : model;
  });
}

function httpsOrHttpOrigin(endpoint: string): string | undefined {
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
  } catch {
    // Legacy drafts may contain an invalid URL. An unfamiliar value cannot inherit a key.
  }
  return undefined;
}

/** Credential pools and custom headers are shared across protocols of the configured provider. */
function addsCredentialOrigin(current: ProviderEndpoints, destinations: readonly string[]): boolean {
  const previous = new Set(Object.values(normalizeEndpoints(current)).filter(Boolean));
  const previousOrigins = new Set([...previous].map(httpsOrHttpOrigin).filter(Boolean));
  return destinations.some((endpoint) => {
    if (!endpoint) return false;
    const origin = httpsOrHttpOrigin(endpoint);
    return origin ? !previousOrigins.has(origin) : !previous.has(endpoint);
  });
}

function resolveKeys(
  stored: ProviderConfig | null, submitted: ProviderKeyDraft[] | undefined, destinations: readonly string[],
): ProviderKeyAccount[] {
  const crossesOrigin = Boolean(stored && addsCredentialOrigin(stored.endpoints, destinations));
  const previous = new Map(stored?.keys.map((key) => [key.id, key.apiKey]));
  const requiresReentry = (savedKey: string | undefined) => {
    if (crossesOrigin && savedKey) throw new ProviderCredentialSourceError();
  };

  if (submitted === undefined) {
    for (const key of stored?.keys ?? []) requiresReentry(key.apiKey);
    return stored?.keys ?? [];
  }

  return submitted.map((key) => {
    const supplied = key.apiKey?.trim();
    const savedKey = previous.get(key.id);
    const masked = supplied?.includes('••••') ?? false;
    if (supplied === undefined || masked) {
      // A display mask is a reference to an existing key, never an input credential.
      if (masked && !savedKey) throw new ProviderCredentialSourceError();
      requiresReentry(savedKey);
      return { ...key, apiKey: savedKey ?? '' };
    }
    // An explicit empty field is a clear operation, not the same as omission.
    return { ...key, apiKey: supplied };
  });
}

function assertCustomHeaderDestinations(
  stored: ProviderConfig | null,
  destinations: readonly string[],
  headers: Record<string, string>,
): void {
  if (!stored || !addsCredentialOrigin(stored.endpoints, destinations)) return;
  // Treat any stored header value as opaque. A prefilled value does not signal
  // reauthorization, even if the new draft resubmits it under a different name.
  const saved = new Set(Object.values(stored.customHeaders).map((value) => value.trim()).filter(Boolean));
  if (Object.values(headers).some((value) => saved.has(value.trim()))) {
    throw new ProviderCustomHeaderSourceError();
  }
}

function prepareProvider(input: ProviderDraft, stored: ProviderConfig | null): ProviderConfig {
  const endpoints = normalizeEndpoints(input.endpoints);
  const destinations = Object.values(endpoints);
  const keys = resolveKeys(stored, input.keys, destinations);
  const customHeaders = input.customHeaders ?? stored?.customHeaders ?? {};
  assertCustomHeaderDestinations(stored, destinations, customHeaders);
  return ProviderConfigSchema.parse({
    ...input,
    name: input.name.trim(),
    endpoints,
    keys,
    customHeaders,
    proxyUrl: input.proxyUrl.trim(),
    lastError: storedProbeDiagnostic(input.lastError),
  });
}

function applyProviderUpdate(
  current: ProviderConfig, update: ProviderUpdate = {},
): ProviderDraft & Pick<ProviderConfig, 'customHeaders'> {
  return {
    ...current,
    ...update,
    id: current.id,
    endpoints: { ...current.endpoints, ...update.endpoints },
    customHeaders: update.customHeaders ?? current.customHeaders,
    // Keep omission distinct until the origin-aware key resolver runs.
    keys: update.keys,
  };
}

function parsePerMillionPrice(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    // OpenRouter returns price-per-token (e.g. 0.000003) -> convert to per-1M if tiny
    return raw > 0 && raw < 0.001 ? Number((raw * 1_000_000).toFixed(4)) : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) {
      return n > 0 && n < 0.001 ? Number((n * 1_000_000).toFixed(4)) : n;
    }
  }
  return undefined;
}

type PricingMutationResult =
  | { kind: 'updated'; result: ModelPricingMutationResponse }
  | { kind: 'pricing_conflict'; current?: ModelPricingMutationResponse }
  | { kind: 'not_found' | 'catalog_pricing_unavailable' };

type RateMutationResult =
  | { kind: 'updated' | 'conflict'; priceRate: number }
  | { kind: 'not_found' };

export class LocalProviderStore {
  private readonly filePath: string;
  private providers: ProviderConfig[];

  constructor(
    private readonly dataDir: string,
    private readonly getNetworkSettings: () => NetworkSettings,
    private readonly catalog: ModelsCatalogService,
  ) {
    this.filePath = path.join(dataDir, 'providers.json');
    this.providers = this.load();
  }

  public listPublic(): ProviderConfig[] {
    return this.providers.map((p) => this.toPublic(p));
  }

  public getRaw(id: string): ProviderConfig | null {
    return this.providers.find((p) => p.id === id) ?? null;
  }

  public upsert(input: ProviderDraft): ProviderConfig {
    return this.savePrepared(prepareProvider(input, this.getRaw(input.id)));
  }

  private savePrepared(normalized: ProviderConfig): ProviderConfig {
    const idx = this.providers.findIndex((p) => p.id === normalized.id);
    if (idx >= 0) this.providers[idx] = normalized;
    else this.providers.push(normalized);

    this.save();
    return this.toPublic(normalized);
  }

  public patch(id: string, patch: ProviderUpdate, preserveModelPricing = false): ProviderConfig | null {
    const current = this.getRaw(id);
    if (!current) return null;
    const next = preserveModelPricing && patch.models
      ? { ...patch, models: withCurrentModelPricing(current.models, patch.models) }
      : patch;
    return this.savePrepared(prepareProvider(applyProviderUpdate(current, next), current));
  }

  /** Compare the last observed rate without replacing prices, keys, or other provider settings. */
  public patchProviderRate(id: string, { expected, value }: ProviderRateMutationRequest): RateMutationResult {
    const index = this.providers.findIndex(provider => provider.id === id);
    if (index < 0) return { kind: 'not_found' };
    const provider = this.providers[index]!;
    if (provider.priceRate !== expected) return { kind: 'conflict', priceRate: provider.priceRate };
    if (provider.priceRate !== value) this.replaceProviderAtomically(index, { ...provider, priceRate: value });
    return { kind: 'updated', priceRate: value };
  }

  /** Validate/commit a single model's pricing from the owning persisted provider.
   * Do not reuse whole-model patches: these requests may settle in any order. */
  public patchModelPricing(id: string, request: ModelPricingMutationRequest): PricingMutationResult {
    const providerIndex = this.providers.findIndex(provider => provider.id === id);
    if (providerIndex < 0) return { kind: 'not_found' };
    const provider = this.providers[providerIndex]!;
    const modelIndex = provider.models.findIndex(model => model.id === request.modelId);
    if (modelIndex < 0) return { kind: 'not_found' };
    if (provider.models.some((model, index) => index > modelIndex && model.id === request.modelId)) {
      return { kind: 'pricing_conflict' };
    }
    const model = provider.models[modelIndex]!;
    const operation = request.operation;
    const current = model.pricing;
    const conflict = (): PricingMutationResult => ({ kind: 'pricing_conflict', current: { modelId: model.id, pricing: current ?? null } });
    let next: ModelPricing;
    if (operation.kind === 'reset') {
      if (!sameModelPricing(current, operation.expectedPricing)) return conflict();
      const fact = this.catalog.lookup(model.id, provider.presetId);
      const price = ModelPricingMutationResponseSchema.shape.pricing.safeParse(fact?.pricing);
      if (!price.success || !price.data || !hasNumericModelPricing(price.data)) return { kind: 'catalog_pricing_unavailable' };
      // Reset deliberately replaces the entire price from one source, including its currency.
      next = { ...price.data, source: 'catalog', overridden: false };
    } else {
      const currency = current?.currency ?? 'USD';
      if (currency !== operation.expectedCurrency) return conflict();
      const edits = editableModelPricingFields.flatMap(field => {
        const change = operation.changes[field];
        return change ? [{ field, ...change }] : [];
      });
      if (edits.some(edit => (current?.[edit.field] ?? null) !== edit.expected)) return conflict();
      if (edits.every(edit => edit.expected === edit.value)) {
        return { kind: 'updated', result: { modelId: model.id, pricing: current ?? null } };
      }
      next = { ...current, currency, source: 'manual', overridden: true };
      for (const { field, value } of edits) {
        if (value === null) delete next[field];
        else next[field] = value;
      }
    }

    if (!sameModelPricing(current, next)) {
      const models = provider.models.slice();
      models[modelIndex] = { ...model, pricing: next };
      this.replaceProviderAtomically(providerIndex, { ...provider, models });
    }
    return { kind: 'updated', result: { modelId: model.id, pricing: next } };
  }

  private replaceProviderAtomically(index: number, provider: ProviderConfig): void {
    const providers = this.providers.slice();
    providers[index] = provider;
    // Publish only after a durable-file replacement. A failed write cannot
    // truncate the existing credential-bearing settings or alter live state.
    const tempDir = fs.mkdtempSync(path.join(this.dataDir, '.provider-update-'));
    try {
      const pending = path.join(tempDir, 'providers.json');
      this.saveRaw(providers, pending);
      fs.renameSync(pending, this.filePath);
      this.providers = providers;
    } finally {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  }

  public delete(id: string): boolean {
    const before = this.providers.length;
    this.providers = this.providers.filter((p) => p.id !== id);
    if (this.providers.length === before) return false;
    this.save();
    return true;
  }

  /**
   * Re-enriches all configured providers' models from the synced models.dev catalog,
   * preserving any user-edited metadata or manually overridden pricing.
   */
  public reEnrichAllFromCatalog(): ProviderConfig[] {
    let changed = false;
    this.providers = this.providers.map((provider) => {
      const updatedModels = provider.models.map((m) => {
        const enriched = this.enrichWithCatalog(m, provider.presetId);
        changed = true;
        return enriched;
      });
      return { ...provider, models: updatedModels };
    });
    if (changed) this.save();
    return this.listPublic();
  }

  public enrichWithCatalog(model: ProviderModelEntry, presetId?: string): ProviderModelEntry {
    const fact = this.catalog.lookup(model.id, presetId);
    if (!fact) return model;

    const keepUserMeta = model.userEdited;
    const keepUserPricing = Boolean(model.pricing?.overridden);

    return {
      ...model,
      displayName: model.displayName || fact.displayName,
      family: model.family || fact.family,
      releaseDate: model.releaseDate || fact.releaseDate,
      modalities: keepUserMeta
        ? model.modalities
        : {
            input:
              model.modalities.input.length > 1
                ? model.modalities.input
                : fact.modalities.input,
            output:
              model.modalities.output.length > 1
                ? model.modalities.output
                : fact.modalities.output,
          },
      capabilities: keepUserMeta
        ? model.capabilities
        : {
            ...fact.capabilities,
            reasoning: model.capabilities.reasoning || fact.capabilities.reasoning,
            promptCache: model.capabilities.promptCache || fact.capabilities.promptCache,
          },
      reasoningConfig: keepUserMeta
        ? model.reasoningConfig
        : {
            supportedEfforts:
              model.reasoningConfig.supportedEfforts.length > 0
                ? model.reasoningConfig.supportedEfforts
                : fact.reasoningConfig.supportedEfforts,
            defaultEffort:
              model.reasoningConfig.defaultEffort || fact.reasoningConfig.defaultEffort,
            budgetTokens: model.reasoningConfig.budgetTokens,
          },
      limit: keepUserMeta
        ? model.limit
        : {
            context: model.limit.context ?? fact.limit.context,
            input: model.limit.input ?? fact.limit.input ?? model.limit.context ?? fact.limit.context,
            output: model.limit.output ?? fact.limit.output,
          },
      pricing: keepUserPricing
        ? model.pricing
        : model.pricing && model.pricing.source === 'upstream'
          ? {
              ...fact.pricing,
              ...model.pricing,
              cacheRead: model.pricing.cacheRead ?? fact.pricing?.cacheRead,
              cacheWrite: model.pricing.cacheWrite ?? fact.pricing?.cacheWrite,
              overridden: false,
            }
          : fact.pricing ?? model.pricing,
      metadataSource: keepUserMeta ? 'manual' : model.metadataSource === 'upstream' ? 'upstream' : 'catalog',
    };
  }

  public async fetchModels(
    providerId: string,
    override?: ProviderUpdate,
  ): Promise<{ result: ProviderProbeResult; provider?: ProviderConfig }> {
    const { draft: merged, stored } = this.mergeForProbe(providerId, override);
    const protocol = this.resolveProbeProtocol(merged);
    const baseUrl = merged.endpoints[protocol];

    if (!baseUrl) {
      return {
        result: { ok: false, protocol, endpointTested: '', latencyMs: 0, message: 'Missing endpoint URL' },
      };
    }

    const activeKey = resolveKeys(stored, merged.keys, [baseUrl]).find((k) => k.enabled && k.apiKey)?.apiKey ?? '';
    assertCustomHeaderDestinations(stored, [baseUrl], merged.customHeaders);
    const listUrl = buildModelsListUrl(protocol, baseUrl, activeKey);
    const endpointTested = networkDiagnosticOrigin(listUrl);
    const startedAt = Date.now();

    try {
      const headers = this.buildAuthHeaders(
        protocol,
        activeKey,
        merged.authHeader,
        merged.customHeaders,
      );
      const { response, effectiveProxy } = await outboundFetch(
        listUrl,
        { method: 'GET', headers },
        {
          globalNetwork: this.getNetworkSettings(),
          providerOverride: { proxyMode: merged.proxyMode, proxyUrl: merged.proxyUrl },
          timeoutMs: Math.min(15000, merged.timeoutMs || 15000),
        },
      );
      const latencyMs = Date.now() - startedAt;

      if (!response.ok) {
        const msg = httpFailureDiagnostic(response);
        if (!override && this.getRaw(providerId)) this.patch(providerId, { lastError: msg });
        return {
          result: { ok: false, protocol, endpointTested, effectiveProxy, latencyMs, message: msg },
        };
      }

      const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      const upstreamModels = this.parseModelsPayload(protocol, json);

      const existingById = new Map(merged.models.map((m) => [m.id, m]));

      const deduped: ProviderModelEntry[] = [];
      const seen = new Set<string>();
      for (const rawItem of upstreamModels) {
        if (seen.has(rawItem.id)) continue;
        seen.add(rawItem.id);
        const prev = existingById.get(rawItem.id);
        const baseMerged: ProviderModelEntry = prev
          ? {
              ...rawItem,
              ...prev,
              picked: prev.picked,
              source: 'fetched',
            }
          : {
              ...rawItem,
              picked: false,
              source: 'fetched',
            };
        deduped.push(this.enrichWithCatalog(baseMerged, merged.presetId));
      }

      // Only persist metadata refresh if caller did NOT pass an unsaved draft override!
      // Otherwise testing an unsaved draft in ProviderEditor would overwrite saved models before clicking Save.
      let updatedPublic: ProviderConfig | undefined;
      const storedRaw = this.getRaw(providerId);
      if (storedRaw && !override) {
        const dedupedById = new Map(deduped.map((m) => [m.id, m]));
        const refreshedExisting = storedRaw.models.map((m) => dedupedById.get(m.id) ?? m);
        updatedPublic =
          this.patch(providerId, {
            models: refreshedExisting,
            lastFetchedAt: Date.now(),
            lastError: undefined,
          }) ?? undefined;
      }

      return {
        result: {
          ok: true,
          protocol,
          endpointTested,
          effectiveProxy,
          latencyMs,
          message: `${deduped.length}`,
          fetchedModels: deduped,
        },
        provider: updatedPublic,
      };
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const msg = networkErrorDiagnostic(err);
      if (!override && this.getRaw(providerId)) this.patch(providerId, { lastError: msg });
      return {
        result: { ok: false, protocol, endpointTested, latencyMs, message: msg },
      };
    }
  }

  public async testModel(
    providerId: string,
    modelId: string,
    override?: ProviderUpdate,
  ): Promise<ProviderProbeResult> {
    const { draft: merged, stored } = this.mergeForProbe(providerId, override);
    const modelCfg = merged.models.find((m) => m.id === modelId);
    const protocol = modelCfg?.protocolOverride || this.resolveProbeProtocol(merged);
    const baseUrl = merged.endpoints[protocol] || merged.endpoints[this.resolveProbeProtocol(merged)];
    if (!baseUrl) {
      return { ok: false, protocol, endpointTested: '', latencyMs: 0, message: 'Missing endpoint URL' };
    }

    const activeKey = resolveKeys(stored, merged.keys, [baseUrl]).find((k) => k.enabled && k.apiKey)?.apiKey ?? '';
    assertCustomHeaderDestinations(stored, [baseUrl], merged.customHeaders);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...this.buildAuthHeaders(protocol, activeKey, merged.authHeader, merged.customHeaders),
    };

    let url = `${baseUrl}/chat/completions`;
    let body: Record<string, unknown> = {
      model: modelId,
      messages: [{ role: 'user', content: 'ping' }],
      max_tokens: 1,
      stream: false,
    };

    if (protocol === 'responses') {
      url = `${baseUrl}/responses`;
      body = { model: modelId, input: 'ping', max_output_tokens: 16 };
    } else if (protocol === 'anthropic') {
      url = baseUrl.endsWith('/v1') ? `${baseUrl}/messages` : `${baseUrl}/v1/messages`;
      body = { model: modelId, max_tokens: 4, messages: [{ role: 'user', content: 'ping' }] };
    } else if (protocol === 'gemini') {
      const base = baseUrl.includes('/v1') ? baseUrl : `${baseUrl}/v1beta`;
      url = `${base}/models/${encodeURIComponent(modelId)}:generateContent${
        activeKey ? `?key=${encodeURIComponent(activeKey)}` : ''
      }`;
      body = { contents: [{ parts: [{ text: 'ping' }] }], generationConfig: { maxOutputTokens: 4 } };
    }

    const endpointTested = networkDiagnosticOrigin(url);
    const startedAt = Date.now();
    try {
      const { response, effectiveProxy } = await outboundFetch(
        url,
        { method: 'POST', headers, body: JSON.stringify(body) },
        {
          globalNetwork: this.getNetworkSettings(),
          providerOverride: { proxyMode: merged.proxyMode, proxyUrl: merged.proxyUrl },
          timeoutMs: 15000,
        },
      );
      const latencyMs = Date.now() - startedAt;
      if (!response.ok) {
        return {
          ok: false,
          protocol,
          endpointTested,
          effectiveProxy,
          latencyMs,
          message: httpFailureDiagnostic(response),
        };
      }
      return { ok: true, protocol, endpointTested, effectiveProxy, latencyMs, message: 'OK' };
    } catch (err) {
      return {
        ok: false,
        protocol,
        endpointTested,
        latencyMs: Date.now() - startedAt,
        message: networkErrorDiagnostic(err),
      };
    }
  }

  private mergeForProbe(providerId: string, override?: ProviderUpdate) {
    const stored = this.getRaw(providerId);
    const current = stored ?? ProviderConfigSchema.parse({
      id: providerId,
      name: override?.name || 'Untitled',
    });
    const draft = applyProviderUpdate(current, override);
    draft.endpoints = normalizeEndpoints(draft.endpoints);
    // Checks for a probe run only once its actual endpoint (including fallback) is selected.
    return { draft, stored };
  }

  private resolveProbeProtocol(provider: Pick<ProviderConfig, 'endpoints' | 'primaryProtocol'>): WireProtocol {
    if (provider.endpoints[provider.primaryProtocol]) return provider.primaryProtocol;
    const order: WireProtocol[] = ['chat', 'responses', 'anthropic', 'gemini'];
    for (const p of order) if (provider.endpoints[p]) return p;
    return provider.primaryProtocol;
  }

  private buildAuthHeaders(
    protocol: WireProtocol,
    apiKey: string,
    strategy: AuthHeaderStrategy,
    customHeaders: Record<string, string>,
  ): Record<string, string> {
    const headers: Record<string, string> = { ...customHeaders };
    if (protocol === 'anthropic') {
      headers['anthropic-version'] = headers['anthropic-version'] || '2023-06-01';
      if (apiKey) {
        if (strategy === 'bearer') headers['Authorization'] = `Bearer ${apiKey}`;
        else headers['x-api-key'] = apiKey;
      }
      return headers;
    }
    if (protocol === 'gemini') {
      if (apiKey) headers['x-goog-api-key'] = apiKey;
      return headers;
    }
    if (apiKey) {
      if (strategy === 'x-api-key') headers['x-api-key'] = apiKey;
      else headers['Authorization'] = `Bearer ${apiKey}`;
    }
    return headers;
  }

  private parseModelsPayload(
    protocol: WireProtocol,
    json: Record<string, unknown> | null,
  ): ProviderModelEntry[] {
    if (!json) return [];

    const dataArr = Array.isArray(json.data) ? (json.data as Array<Record<string, unknown>>) : null;
    if (dataArr) {
      return dataArr
        .map((item): ProviderModelEntry | null => {
          const id = typeof item.id === 'string' ? item.id.trim() : '';
          if (!id) return null;

          const arch = (item.architecture ?? {}) as Record<string, unknown>;
          const rawIn = Array.isArray(item.input_modalities)
            ? item.input_modalities
            : Array.isArray(arch.input_modalities)
              ? arch.input_modalities
              : [];
          const rawOut = Array.isArray(item.output_modalities)
            ? item.output_modalities
            : Array.isArray(arch.output_modalities)
              ? arch.output_modalities
              : [];

          const validIn: InputModality[] = ['text', 'image', 'audio', 'video', 'pdf'];
          const validOut: OutputModality[] = ['text', 'image', 'audio', 'video'];
          const inputMods = (rawIn as string[])
            .map((x) => (x === 'file' ? 'pdf' : x))
            .filter((x): x is InputModality => validIn.includes(x as InputModality));
          const outputMods = (rawOut as string[]).filter((x): x is OutputModality =>
            validOut.includes(x as OutputModality),
          );

          const features = Array.isArray(item.supported_features)
            ? (item.supported_features as string[])
            : Array.isArray(item.supported_parameters)
              ? (item.supported_parameters as string[])
              : [];

          const reasoningParams = (item.reasoning_parameters ?? {}) as Record<string, unknown>;
          const efforts = Array.isArray(reasoningParams.efforts)
            ? (reasoningParams.efforts as string[]).filter((x) => typeof x === 'string')
            : [];

          const topProvider = (item.top_provider ?? {}) as Record<string, unknown>;
          const context =
            typeof item.context_length === 'number'
              ? item.context_length
              : typeof item.context_window === 'number'
                ? item.context_window
                : typeof topProvider.context_length === 'number'
                  ? topProvider.context_length
                  : undefined;
          const output =
            typeof item.max_output_tokens === 'number'
              ? item.max_output_tokens
              : typeof item.max_output_length === 'number'
                ? item.max_output_length
                : typeof topProvider.max_completion_tokens === 'number'
                  ? topProvider.max_completion_tokens
                  : undefined;

          const rawPricing = (item.pricing ?? {}) as Record<string, unknown>;
          const pIn = parsePerMillionPrice(rawPricing.prompt ?? rawPricing.input);
          const pOut = parsePerMillionPrice(rawPricing.completion ?? rawPricing.output);
          const pCacheRead = parsePerMillionPrice(rawPricing.input_cache_read ?? rawPricing.cache_read);
          const pCacheWrite = parsePerMillionPrice(rawPricing.input_cache_write ?? rawPricing.cache_write);
          const hasPricing = pIn !== undefined || pOut !== undefined;

          return {
            id,
            displayName:
              typeof item.display_name === 'string'
                ? item.display_name
                : typeof item.name === 'string'
                  ? item.name
                  : undefined,
            maker: inferMakerLabel(id),
            modalities: {
              input: inputMods.length > 0 ? Array.from(new Set(inputMods)) : ['text'],
              output: outputMods.length > 0 ? Array.from(new Set(outputMods)) : ['text'],
            },
            capabilities: {
              reasoning: features.includes('reasoning') || efforts.length > 0,
              toolCall: features.length > 0 ? features.includes('tools') || features.includes('tool_choice') : true,
              structuredOutput: features.includes('structured_outputs') || features.includes('response_format'),
              attachment: inputMods.includes('pdf') || inputMods.includes('image'),
              promptCache: pCacheRead !== undefined || pCacheWrite !== undefined,
              webSearch: features.includes('web_search'),
              temperature: true,
            },
            reasoningConfig: {
              supportedEfforts: efforts,
              defaultEffort: efforts[0] ?? '',
            },
            limit: { context, input: context, output },
            pricing: hasPricing
              ? {
                  input: pIn,
                  output: pOut,
                  cacheRead: pCacheRead,
                  cacheWrite: pCacheWrite,
                  currency: 'USD',
                  source: 'upstream',
                  overridden: false,
                }
              : undefined,
            metadataSource: 'upstream',
            userEdited: false,
            picked: false,
            source: 'fetched',
          };
        })
        .filter((x): x is ProviderModelEntry => x !== null);
    }

    const modelsArr = Array.isArray(json.models)
      ? (json.models as Array<Record<string, unknown>>)
      : null;
    if (modelsArr) {
      return modelsArr
        .map((item): ProviderModelEntry | null => {
          const rawName =
            typeof item.name === 'string' ? item.name : typeof item.id === 'string' ? item.id : '';
          const id = protocol === 'gemini' ? rawName.replace(/^models\//, '') : rawName;
          if (!id) return null;
          if (protocol === 'gemini' && Array.isArray(item.supportedGenerationMethods)) {
            if (!item.supportedGenerationMethods.includes('generateContent')) return null;
          }
          const context = typeof item.inputTokenLimit === 'number' ? item.inputTokenLimit : undefined;
          const output = typeof item.outputTokenLimit === 'number' ? item.outputTokenLimit : undefined;
          return {
            id,
            displayName: typeof item.displayName === 'string' ? item.displayName : undefined,
            maker: inferMakerLabel(id),
            modalities: { input: ['text'], output: ['text'] },
            capabilities: {
              reasoning: false,
              toolCall: true,
              structuredOutput: protocol === 'gemini',
              attachment: protocol === 'gemini',
              promptCache: false,
              webSearch: false,
              temperature: true,
            },
            reasoningConfig: { supportedEfforts: [], defaultEffort: '' },
            limit: { context, input: context, output },
            metadataSource: 'upstream',
            userEdited: false,
            picked: false,
            source: 'fetched',
          };
        })
        .filter((x): x is ProviderModelEntry => x !== null);
    }

    return [];
  }

  private toPublic(p: ProviderConfig): ProviderConfig {
    return {
      ...p,
      keys: p.keys.map((k) => ({
        ...k,
        hasApiKey: k.apiKey.length > 0,
        apiKey: maskSecret(k.apiKey),
      })),
    };
  }

  private load(): ProviderConfig[] {
    if (!fs.existsSync(this.filePath)) {
      this.saveRaw([]);
      return [];
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as {
        providers?: Array<Record<string, unknown>>;
      };
      const rawList = Array.isArray(raw.providers) ? raw.providers : [];
      const recovered: ProviderConfig[] = [];
      let hadInvalid = false;

      // Parse per-provider so one malformed entry NEVER wipes other saved providers & API keys!
      for (const p of rawList) {
        const models = Array.isArray(p.models)
          ? p.models.map((m: Record<string, unknown>) => ({
              ...m,
              modalities: m.modalities ?? { input: ['text'], output: ['text'] },
              capabilities: m.capabilities ?? {},
              reasoningConfig: m.reasoningConfig ?? {},
              limit: m.limit ?? {
                context: m.contextWindow,
                input: m.maxInputTokens,
                output: m.maxOutputTokens,
              },
            }))
          : [];
        const single = ProviderConfigSchema.safeParse({ ...p, models });
        if (single.success) {
          recovered.push({ ...single.data, lastError: storedProbeDiagnostic(single.data.lastError) });
        } else {
          hadInvalid = true;
          logger.warn('providers', 'Skipped invalid provider entry on load', {
            issueCodes: single.error.issues.slice(0, 3).map((issue) => issue.code),
          });
        }
      }

      if (hadInvalid && recovered.length === 0 && rawList.length > 0) {
        this.backupCorruptFile();
      }
      return recovered;
    } catch {
      // JSON parser errors can quote parts of the credential-bearing file.
      logger.error('providers', 'Failed to parse providers.json; backing up corrupt file');
      this.backupCorruptFile();
      return [];
    }
  }

  private backupCorruptFile() {
    try {
      const backupPath = `${this.filePath}.corrupt.${Date.now()}`;
      fs.copyFileSync(this.filePath, backupPath);
    } catch {
      // ignore backup failure
    }
  }

  private save() {
    this.saveRaw(this.providers);
  }

  private saveRaw(list: ProviderConfig[], destination = this.filePath) {
    fs.writeFileSync(destination, JSON.stringify({ providers: list }, null, 2), {
      encoding: 'utf8',
      mode: 0o600,
    });
  }
}
