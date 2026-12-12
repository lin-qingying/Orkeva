import fs from 'node:fs';
import path from 'node:path';
import type {
  CatalogStatus,
  InputModality,
  ModelCapabilities,
  ModelLimits,
  ModelModalities,
  ModelPricing,
  ModelReasoningConfig,
  NetworkSettings,
  OutputModality,
} from '@orkeva/shared';
import { outboundFetch } from '../net/outbound-fetch.js';

export const MODELS_DEV_URL = 'https://models.dev/api.json';

export interface CatalogModelFact {
  id: string;
  providerKey: string;
  displayName?: string;
  family?: string;
  releaseDate?: string;
  modalities: ModelModalities;
  capabilities: ModelCapabilities;
  reasoningConfig: ModelReasoningConfig;
  limit: ModelLimits;
  pricing?: ModelPricing;
}

interface CatalogCacheFile {
  syncedAt: number;
  providerCount: number;
  models: CatalogModelFact[];
}

const VALID_INPUT_MODS = new Set<InputModality>(['text', 'image', 'audio', 'video', 'pdf']);
const VALID_OUTPUT_MODS = new Set<OutputModality>(['text', 'image', 'audio', 'video']);

function normalizeInputModalities(raw: unknown): InputModality[] {
  if (!Array.isArray(raw)) return ['text'];
  const list = raw
    .map((x) => String(x).toLowerCase())
    .map((x) => (x === 'file' ? 'pdf' : x))
    .filter((x): x is InputModality => VALID_INPUT_MODS.has(x as InputModality));
  return list.length > 0 ? Array.from(new Set(list)) : ['text'];
}

function normalizeOutputModalities(raw: unknown): OutputModality[] {
  if (!Array.isArray(raw)) return ['text'];
  const list = raw
    .map((x) => String(x).toLowerCase())
    .filter((x): x is OutputModality => VALID_OUTPUT_MODS.has(x as OutputModality));
  return list.length > 0 ? Array.from(new Set(list)) : ['text'];
}

function extractReasoningEfforts(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const efforts: string[] = [];
  for (const opt of raw as Array<Record<string, unknown>>) {
    if (opt && opt.type === 'effort' && Array.isArray(opt.values)) {
      for (const v of opt.values) {
        if (typeof v === 'string' && v.trim()) efforts.push(v.trim());
      }
    }
  }
  return Array.from(new Set(efforts));
}

function toOptionalPositiveInt(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? Math.round(val) : undefined;
}

function toOptionalNonNegativeNum(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) && val >= 0 ? val : undefined;
}

export class ModelsCatalogService {
  private readonly cachePath: string;
  private syncedAt: number | null = null;
  private providerCount = 0;
  private allModels: CatalogModelFact[] = [];
  private byVendorAndId = new Map<string, CatalogModelFact>();
  private byBareId = new Map<string, CatalogModelFact>();

  constructor(
    dataDir: string,
    private readonly getNetworkSettings: () => NetworkSettings,
  ) {
    const cacheDir = path.join(dataDir, 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    this.cachePath = path.join(cacheDir, 'models-catalog.json');
    this.loadFromCache();
  }

  public getStatus(): CatalogStatus {
    const cacheBytes = fs.existsSync(this.cachePath) ? fs.statSync(this.cachePath).size : 0;
    return {
      sourceUrl: MODELS_DEV_URL,
      syncedAt: this.syncedAt,
      providerCount: this.providerCount,
      modelCount: this.allModels.length,
      cacheBytes,
    };
  }

  /**
   * Non-blocking startup warm-up: syncs automatically if cache is missing or older than 24h.
   */
  public ensureWarmInBackground(): void {
    const staleMs = 24 * 60 * 60 * 1000;
    if (!this.syncedAt || Date.now() - this.syncedAt > staleMs) {
      void this.syncNow().catch(() => {
        // Offline startup is fine; user can click Sync manually when online
      });
    }
  }

  public async syncNow(): Promise<CatalogStatus> {
    const { response } = await outboundFetch(
      MODELS_DEV_URL,
      {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': 'Orkeva/0.1' },
      },
      { globalNetwork: this.getNetworkSettings(), timeoutMs: 20000 },
    );

    if (!response.ok) {
      throw new Error(`Catalog fetch failed: HTTP ${response.status}`);
    }

    const raw = (await response.json()) as Record<string, { models?: Record<string, Record<string, unknown>> }>;
    const parsed: CatalogModelFact[] = [];
    const providerKeys = Object.keys(raw);

    for (const vendorKey of providerKeys) {
      const modelsObj = raw[vendorKey]?.models;
      if (!modelsObj || typeof modelsObj !== 'object') continue;

      for (const [key, item] of Object.entries(modelsObj)) {
        if (!item || typeof item !== 'object') continue;
        const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : key;
        const rawMod = (item.modalities ?? {}) as Record<string, unknown>;
        const rawLimit = (item.limit ?? {}) as Record<string, unknown>;
        const rawCost = (item.cost ?? {}) as Record<string, unknown>;

        const inputCost = toOptionalNonNegativeNum(rawCost.input);
        const outputCost = toOptionalNonNegativeNum(rawCost.output);
        const cacheRead = toOptionalNonNegativeNum(rawCost.cache_read);
        const cacheWrite = toOptionalNonNegativeNum(rawCost.cache_write);
        const reasoningCost = toOptionalNonNegativeNum(rawCost.reasoning);

        const hasPricing =
          inputCost !== undefined ||
          outputCost !== undefined ||
          cacheRead !== undefined ||
          cacheWrite !== undefined;

        const supportedEfforts = extractReasoningEfforts(item.reasoning_options);
        const reasoning = Boolean(item.reasoning) || supportedEfforts.length > 0;

        parsed.push({
          id,
          providerKey: vendorKey,
          displayName: typeof item.name === 'string' ? item.name : undefined,
          family: typeof item.family === 'string' ? item.family : undefined,
          releaseDate: typeof item.release_date === 'string' ? item.release_date : undefined,
          modalities: {
            input: normalizeInputModalities(rawMod.input),
            output: normalizeOutputModalities(rawMod.output),
          },
          capabilities: {
            reasoning,
            toolCall: item.tool_call !== undefined ? Boolean(item.tool_call) : true,
            structuredOutput: Boolean(item.structured_output),
            attachment: Boolean(item.attachment),
            promptCache: cacheRead !== undefined || cacheWrite !== undefined,
            webSearch: false,
            temperature: item.temperature !== false,
          },
          reasoningConfig: {
            supportedEfforts,
            defaultEffort: supportedEfforts.includes('medium')
              ? 'medium'
              : supportedEfforts[0] ?? '',
          },
          limit: {
            context: toOptionalPositiveInt(rawLimit.context),
            input: toOptionalPositiveInt(rawLimit.input),
            output: toOptionalPositiveInt(rawLimit.output),
          },
          pricing: hasPricing
            ? {
                input: inputCost,
                output: outputCost,
                cacheRead,
                cacheWrite,
                reasoning: reasoningCost,
                currency: 'USD',
                source: 'catalog',
                overridden: false,
              }
            : undefined,
        });
      }
    }

    this.syncedAt = Date.now();
    this.providerCount = providerKeys.length;
    this.allModels = parsed;
    this.rebuildIndexes();

    const cachePayload: CatalogCacheFile = {
      syncedAt: this.syncedAt,
      providerCount: this.providerCount,
      models: parsed,
    };
    fs.writeFileSync(this.cachePath, JSON.stringify(cachePayload), 'utf8');
    return this.getStatus();
  }

  public lookup(modelId: string, presetId?: string): CatalogModelFact | null {
    const clean = modelId.trim().toLowerCase();
    if (!clean) return null;

    if (presetId) {
      const exactVendor = this.byVendorAndId.get(`${presetId.toLowerCase()}::${clean}`);
      if (exactVendor) return exactVendor;
    }

    const exactBare = this.byBareId.get(clean);
    if (exactBare) return exactBare;

    // Strip vendor prefix (e.g. "anthropic/model-x" or "openai/model-x")
    const slashIdx = clean.indexOf('/');
    if (slashIdx > 0) {
      const prefix = clean.slice(0, slashIdx);
      const rest = clean.slice(slashIdx + 1);
      const byPrefix = this.byVendorAndId.get(`${prefix}::${rest}`);
      if (byPrefix) return byPrefix;
      const byRest = this.byBareId.get(rest);
      if (byRest) return byRest;
    }

    // Strip OpenRouter-style tag suffix (":free", ":thinking")
    const colonIdx = clean.indexOf(':');
    if (colonIdx > 0) {
      const withoutTag = clean.slice(0, colonIdx);
      const hit = this.byBareId.get(withoutTag);
      if (hit) return hit;
    }

    return null;
  }

  private rebuildIndexes() {
    this.byVendorAndId.clear();
    this.byBareId.clear();

    const preferredVendors = new Set(['anthropic', 'openai', 'google', 'deepseek', 'moonshotai', 'zhipuai', 'openrouter']);
    for (const m of this.allModels) {
      const lowerId = m.id.toLowerCase();
      const vendorKey = `${m.providerKey.toLowerCase()}::${lowerId}`;
      this.byVendorAndId.set(vendorKey, m);

      const existing = this.byBareId.get(lowerId);
      if (!existing) {
        this.byBareId.set(lowerId, m);
      } else {
        const curBetter =
          (preferredVendors.has(m.providerKey) && !preferredVendors.has(existing.providerKey)) ||
          (Boolean(m.pricing) && !existing.pricing) ||
          (m.reasoningConfig.supportedEfforts.length > existing.reasoningConfig.supportedEfforts.length);
        if (curBetter) this.byBareId.set(lowerId, m);
      }
    }
  }

  private loadFromCache() {
    try {
      if (!fs.existsSync(this.cachePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.cachePath, 'utf8')) as CatalogCacheFile;
      if (Array.isArray(raw.models)) {
        this.syncedAt = raw.syncedAt ?? null;
        this.providerCount = raw.providerCount ?? 0;
        this.allModels = raw.models;
        this.rebuildIndexes();
      }
    } catch {
      // ignore corrupted cache
    }
  }
}
