import type {
  AppSettings,
  AuthHeaderStrategy,
  LocalChatAssembly, LocalResponsesAssembly,
  NetworkSettings,
  ProviderConfig,
  ProviderKeyAccount,
  ProviderModelEntry,
  WireProtocol,
} from '@orkeva/shared';
import { Headers } from 'undici';
import type { LocalProviderStore } from '../providers/provider-store.js';
import { logger } from '../logging/logger.js';
import { httpFailureDiagnostic, networkErrorDiagnostic } from '../net/network-diagnostics.js';
import { outboundFetch } from '../net/outbound-fetch.js';

export interface LlmToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface LlmImagePart {
  mimeType: string;
  base64: string;
  label?: string;
}

export type LlmThinkingBlock =
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'redacted_thinking'; data: string };

// Native continuation is internal to the live tool loop; never serialize it to chat or run history.
const geminiContinuation = Symbol('gemini-continuation');
interface GeminiContinuation {
  readonly scope: symbol;
  readonly signed: boolean;
  readonly parts: readonly Record<string, unknown>[];
  readonly callIds: ReadonlyMap<string, string>;
}

export type LlmMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: LlmImagePart[] }
  | {
      role: 'assistant';
      content: string;
      toolCalls?: LlmToolCall[];
      thinkingBlocks?: LlmThinkingBlock[];
      [geminiContinuation]?: GeminiContinuation;
    }
  | { role: 'tool'; toolCallId: string; toolName: string; content: string };

interface ChatAssemblyProbe {
  readonly userMessage: Extract<LlmMessage, { role: 'user' }>;
  readonly originalContent: string;
  readonly observe: (state: LocalChatAssembly) => void;
}

interface ResponsesAssemblyProbe {
  readonly userMessage: Extract<LlmMessage, { role: 'user' }>;
  readonly originalContent: string;
  readonly observe: (state: LocalResponsesAssembly | 'out-of-scope') => void;
}

function isPlainResponsesInputOverride(value: unknown): boolean {
  // Coverage only, never request validation or rewriting. Leave explicit
  // references, images and all other item shapes unrecorded.
  return typeof value === 'string' || (Array.isArray(value) && value.length > 0 && value.every((part: unknown) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) return false;
    const item = part as Record<string, unknown>;
    return Object.keys(item).length === 2 && Object.hasOwn(item, 'role') && Object.hasOwn(item, 'content') &&
      item.role === 'user' && typeof item.content === 'string';
  }));
}

export interface LlmTurnResult {
  text: string;
  thinking: string;
  thinkingBlocks?: LlmThinkingBlock[];
  [geminiContinuation]?: GeminiContinuation;
  toolCalls: LlmToolCall[];
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd?: number;
  };
  modelUsed: string;
  providerId: string;
}

export function toAssistantLlmMessage(turn: LlmTurnResult): Extract<LlmMessage, { role: 'assistant' }> {
  const continuation = turn[geminiContinuation];
  return {
    role: 'assistant',
    content: turn.text,
    toolCalls: turn.toolCalls.length > 0 ? turn.toolCalls : undefined,
    thinkingBlocks: turn.thinkingBlocks,
    ...(continuation ? { [geminiContinuation]: continuation } : {}),
  };
}

export function computeTurnCostUsd(
  usage: { promptTokens: number; completionTokens: number },
  target: ResolvedModelTarget,
): number | undefined {
  const pricing = target.model.pricing;
  if (!pricing || (pricing.input == null && pricing.output == null)) return undefined;
  const inRate = pricing.input ?? 0;
  const outRate = pricing.output ?? 0;
  const rateMultiplier = target.provider.priceRate ?? 1;
  const raw =
    ((usage.promptTokens * inRate + usage.completionTokens * outRate) / 1_000_000) * rateMultiplier;
  const usd = pricing.currency === 'CNY' ? raw / 7.2 : raw;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export interface ResolvedModelTarget {
  provider: ProviderConfig;
  model: ProviderModelEntry;
  protocol: WireProtocol;
  baseUrl: string;
  keys: ProviderKeyAccount[];
}

function parseExtraBody(raw: string): Record<string, unknown> {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** These are the fields the standard adapters would otherwise overwrite after assembly. */
export function providerReplacesExecutionInput(target: ResolvedModelTarget): boolean {
  if (target.protocol === 'gemini') return false; // Gemini does not merge extraBody.
  const extra = parseExtraBody(target.provider.extraBody);
  return Object.hasOwn(extra, target.protocol === 'responses' ? 'input' : 'messages');
}

export class NoConfiguredModelError extends Error {
  constructor(message = '尚未配置可用的模型供应商与模型，请前往「设置 → 供应商与模型」添加并勾选模型。') {
    super(message);
    this.name = 'NoConfiguredModelError';
  }
}

export function supportsTextToImage(model: ProviderModelEntry): boolean {
  return model.modalities.input.includes('text') && model.modalities.output.includes('image');
}

export function mapReasoningEffortToAnthropicBudget(effort: string, fallbackBudget?: number): number | undefined {
  const e = effort.trim().toLowerCase();
  if (!e) return fallbackBudget;
  if (e === 'minimal' || e === 'low') return 2048;
  if (e === 'medium') return 8192;
  if (e === 'high') return 16384;
  if (e === 'xhigh' || e === 'max') return 24576;
  return fallbackBudget;
}

export function isOpenAiReasoningModel(modelId: string): boolean {
  const lower = modelId.toLowerCase();
  const bare = lower.includes('/') ? lower.slice(lower.lastIndexOf('/') + 1) : lower;
  return /^o[1-9](?:$|[-._])|^gpt-5(?:$|[-._])/.test(bare);
}

/**
 * Merges consecutive `tool` messages into a single Anthropic `user` message with multiple
 * `tool_result` blocks (and merges adjacent `user` turns) so Anthropic's strict alternating
 * user/assistant role contract is never violated during multi-tool turns.
 */
export function buildAnthropicMessages(
  messages: LlmMessage[],
): Array<{ role: 'user' | 'assistant'; content: unknown }> {
  const wireMsgs: Array<{ role: 'user' | 'assistant'; content: unknown }> = [];

  const pushUserBlock = (block: Record<string, unknown>) => {
    const prev = wireMsgs[wireMsgs.length - 1];
    if (prev && prev.role === 'user') {
      if (Array.isArray(prev.content)) {
        prev.content.push(block);
      } else {
        prev.content = [{ type: 'text', text: String(prev.content) }, block];
      }
    } else {
      wireMsgs.push({ role: 'user', content: [block] });
    }
  };

  const pushAssistantBlocks = (blocks: unknown[]) => {
    const safeBlocks = blocks.length > 0 ? blocks : [{ type: 'text', text: ' ' }];
    const prev = wireMsgs[wireMsgs.length - 1];
    if (prev && prev.role === 'assistant') {
      if (Array.isArray(prev.content)) {
        prev.content.push(...safeBlocks);
      } else {
        prev.content = [{ type: 'text', text: String(prev.content) }, ...safeBlocks];
      }
    } else {
      wireMsgs.push({ role: 'assistant', content: safeBlocks });
    }
  };

  for (const m of messages) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      if (m.images && m.images.length > 0) {
        if (m.content) pushUserBlock({ type: 'text', text: m.content });
        for (const img of m.images) {
          pushUserBlock({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.base64 },
          });
        }
      } else {
        const prev = wireMsgs[wireMsgs.length - 1];
        if (prev && prev.role === 'user') {
          pushUserBlock({ type: 'text', text: m.content });
        } else {
          wireMsgs.push({ role: 'user', content: m.content });
        }
      }
    } else if (m.role === 'assistant') {
      const blocks: unknown[] = [];
      for (const tb of m.thinkingBlocks ?? []) {
        if (tb.type === 'redacted_thinking') {
          blocks.push({ type: 'redacted_thinking', data: tb.data });
        } else if (tb.signature) {
          blocks.push({ type: 'thinking', thinking: tb.thinking, signature: tb.signature });
        }
      }
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: safeParseObject(tc.argumentsJson),
        });
      }
      pushAssistantBlocks(blocks);
    } else if (m.role === 'tool') {
      pushUserBlock({
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: m.content,
      });
    }
  }

  // Anthropic requires the first message to be role: 'user'
  while (wireMsgs.length > 0 && wireMsgs[0]!.role !== 'user') {
    wireMsgs.shift();
  }
  return wireMsgs;
}

function lastGeminiUserIndex(messages: LlmMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') return i;
  }
  return -1;
}

/**
 * Merges consecutive `tool` messages into a single Gemini `user` content with multiple
 * `functionResponse` parts, sanitizes leading/consecutive model turns, and encodes images.
 */
export function buildGeminiContents(
  messages: LlmMessage[],
  scope?: symbol,
): Array<{ role: 'user' | 'model'; parts: unknown[] }> {
  const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [];
  const userIndex = lastGeminiUserIndex(messages);
  let callIds: ReadonlyMap<string, string> | undefined;

  const pushUserPart = (part: unknown) => {
    const prev = contents[contents.length - 1];
    if (prev && prev.role === 'user') {
      prev.parts.push(part);
    } else {
      contents.push({ role: 'user', parts: [part] });
    }
  };

  const pushModelParts = (parts: unknown[]) => {
    const safeParts = parts.length > 0 ? parts : [{ text: ' ' }];
    const prev = contents[contents.length - 1];
    if (prev && prev.role === 'model') {
      prev.parts.push(...safeParts);
    } else {
      contents.push({ role: 'model', parts: safeParts });
    }
  };

  for (const [index, m] of messages.entries()) {
    if (m.role === 'system') continue;
    if (m.role === 'user') {
      callIds = undefined;
      pushUserPart({ text: m.content });
      for (const img of m.images ?? []) {
        pushUserPart({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
      }
    } else if (m.role === 'assistant') {
      const native = m[geminiContinuation];
      if (index > userIndex && native && native.scope === scope) {
        callIds = native.callIds;
        // Gemini validates the original Part boundaries and their order, not just
        // the opaque thoughtSignature value. Don't merge or relocate any Part.
        pushModelParts([...native.parts]);
        continue;
      }
      callIds = undefined;
      const parts: unknown[] = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls ?? []) {
        parts.push({ functionCall: { name: tc.name, args: safeParseObject(tc.argumentsJson) } });
      }
      pushModelParts(parts);
    } else if (m.role === 'tool') {
      const id = callIds?.get(m.toolCallId);
      pushUserPart({
        functionResponse: {
          ...(id ? { id } : {}),
          name: m.toolName,
          response: { content: m.content },
        },
      });
    }
  }

  // Gemini requires conversations to start with a user turn
  while (contents.length > 0 && contents[0]!.role !== 'user') {
    contents.shift();
  }
  return contents;
}

/**
 * Recursively strips JSON Schema keywords unsupported by Gemini's OpenAPI-subset Schema
 * (`default`, `additionalProperties`, `$schema`, `const`).
 */
export function sanitizeSchemaForGemini(schema: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'default' || k === 'additionalProperties' || k === '$schema') continue;
    if (k === 'const') {
      out.enum = [v];
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const nextProps: Record<string, unknown> = {};
      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        nextProps[pk] =
          pv && typeof pv === 'object' && !Array.isArray(pv)
            ? sanitizeSchemaForGemini(pv as Record<string, unknown>)
            : pv;
      }
      out.properties = nextProps;
    } else if (k === 'items' && v && typeof v === 'object' && !Array.isArray(v)) {
      out.items = sanitizeSchemaForGemini(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export class MultiProtocolLlmClient {
  private readonly geminiScopes = new WeakMap<ResolvedModelTarget, Map<ProviderKeyAccount | null, symbol>>();
  private readonly rrCounters = new Map<string, number>();
  private readonly activeByProvider = new Map<string, number>();
  private readonly waitQueuesByProvider = new Map<string, Array<() => void>>();

  constructor(
    private readonly providerStore: LocalProviderStore,
    private readonly getSettings: () => AppSettings,
  ) {}

  private async acquireSlot(
    providerId: string,
    maxConcurrency: number,
    abortSignal?: { aborted: boolean },
  ): Promise<void> {
    if (abortSignal?.aborted) throw new Error('Execution aborted');
    const cap = Math.max(1, maxConcurrency || 4);
    const active = this.activeByProvider.get(providerId) ?? 0;
    if (active < cap) {
      this.activeByProvider.set(providerId, active + 1);
      return;
    }
    // Race-free handoff with abort support so cancelled turns don't wait indefinitely
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let poll: ReturnType<typeof setInterval> | null = null;
      const waiter = () => {
        if (settled) return;
        settled = true;
        if (poll) clearInterval(poll);
        resolve();
      };
      const q = this.waitQueuesByProvider.get(providerId) ?? [];
      q.push(waiter);
      this.waitQueuesByProvider.set(providerId, q);
      if (abortSignal) {
        poll = setInterval(() => {
          if (abortSignal.aborted && !settled) {
            settled = true;
            if (poll) clearInterval(poll);
            const idx = q.indexOf(waiter);
            if (idx >= 0) q.splice(idx, 1);
            reject(new Error('Execution aborted'));
          }
        }, 120);
      }
    });
  }

  private async sleepAbortable(ms: number, abortSignal?: { aborted: boolean }): Promise<void> {
    if (abortSignal?.aborted) throw new Error('Execution aborted');
    await new Promise<void>((resolve, reject) => {
      let poll: ReturnType<typeof setInterval> | null = null;
      const timer = setTimeout(() => {
        if (poll) clearInterval(poll);
        resolve();
      }, ms);
      if (abortSignal) {
        poll = setInterval(() => {
          if (abortSignal.aborted) {
            clearTimeout(timer);
            if (poll) clearInterval(poll);
            reject(new Error('Execution aborted'));
          }
        }, 100);
      }
    });
  }

  public findFirstImageModelRef(): string | undefined {
    const settings = this.getSettings();
    const routing = settings.assistantRouting;
    if (!routing?.allowAutoModelSelection) return undefined;

    const providers = this.providerStore
      .listPublic()
      .map((p) => this.providerStore.getRaw(p.id))
      .filter((p): p is ProviderConfig => p != null);
    let allowed: Set<string> | undefined;
    if (routing.modelPoolScope !== 'all_enabled_providers') {
      allowed = new Set();
      const pool = routing.modelPoolScope === 'defaults_only'
        ? Object.values(settings.roleModels) : routing.customModelPool;
      for (const saved of pool) {
        const ref = saved.trim();
        if (!ref) continue;
        try {
          // Reuse exact fixed-reference validation; a legacy bare ID cannot
          // authorize two providers, even if one is currently disabled.
          const target = this.requireSelectedTarget(providers, ref);
          allowed.add(`${target.provider.id}/${target.model.id}`);
        } catch (err) {
          if (!(err instanceof NoConfiguredModelError)) throw err;
        }
      }
    }

    for (const provider of providers) {
      if (!provider.enabled) continue;
      const image = provider.models.find((model) =>
        model.picked &&
        supportsTextToImage(model) &&
        (!allowed || allowed.has(`${provider.id}/${model.id}`)) &&
        this.buildTarget(provider, model) !== null,
      );
      if (image) return `${provider.id}/${image.id}`;
    }
    return undefined;
  }

  private releaseSlot(providerId: string): void {
    const q = this.waitQueuesByProvider.get(providerId);
    if (q && q.length > 0) {
      const next = q.shift()!;
      next();
      return;
    }
    const active = Math.max(0, (this.activeByProvider.get(providerId) ?? 1) - 1);
    this.activeByProvider.set(providerId, active);
  }

  /** Automatic fallback must be authorized by the caller; a fixed ref never changes provider. */
  public resolveTarget(
    preferredRef?: string,
    role?: keyof AppSettings['roleModels'],
    mode: 'fixed' | 'automatic' = 'fixed',
  ): ResolvedModelTarget {
    const settings = this.getSettings();
    const preferred = preferredRef?.trim();
    const candidates = [
      preferred,
      role ? settings.roleModels[role] : undefined,
      settings.roleModels.defaultModel,
    ].map((ref) => ref?.trim()).filter((ref): ref is string => Boolean(ref));

    const configuredProviders = this.providerStore
      .listPublic()
      .map((p) => this.providerStore.getRaw(p.id))
      .filter((p): p is ProviderConfig => p != null);

    // Configured role/global refs are explicit choices when no automatic
    // assignment was supplied. A blank role can inherit the configured default.
    if (mode === 'fixed' || (!preferred && candidates.length > 0)) {
      const ref = candidates[0];
      if (!ref) {
        throw new NoConfiguredModelError('未指定模型，且未允许自动选模。请选择模型或配置角色默认模型；本次请求未发出。');
      }
      return this.requireSelectedTarget(configuredProviders, ref);
    }

    const allProviders = configuredProviders.filter((p) => p.enabled);
    for (const ref of candidates) {
      const match = this.findByRef(allProviders, ref);
      if (match) return match;
    }

    // Fallback to first enabled provider that has any picked model + endpoint
    for (const p of allProviders) {
      const picked = p.models.find((m) => m.picked) ?? p.models[0];
      if (!picked) continue;
      const resolved = this.buildTarget(p, picked);
      if (resolved) return resolved;
    }

    throw new NoConfiguredModelError();
  }

  public async streamTurn(params: {
    target: ResolvedModelTarget;
    messages: LlmMessage[];
    chatAssemblyProbe?: ChatAssemblyProbe;
    responsesAssemblyProbe?: ResponsesAssemblyProbe;
    preserveFixedReviewInput?: boolean;
    tools?: LlmToolSpec[];
    temperature?: number;
    maxTokens?: number;
    reasoningEffortOverride?: string;
    onThinkingDelta?: (delta: string) => void;
    onTextDelta?: (delta: string) => void;
    abortSignal?: { aborted: boolean };
  }): Promise<LlmTurnResult> {
    const { target } = params;
    if (params.preserveFixedReviewInput && providerReplacesExecutionInput(target)) {
      throw new Error('The provider overrides the request input. The fixed Review document cannot be sent.');
    }
    const signedAccount = this.signedGeminiAccount(target, params.messages);
    // Signed continuation can only use the account that owns the state.
    // It doesn't advance the round-robin position for independent turns.
    const orderedKeys = signedAccount === undefined ? this.orderKeys(target.provider, target.keys) : [signedAccount];
    const keyCandidates = orderedKeys.length > 0 ? orderedKeys : [null];
    const network = this.getSettings().network;
    const maxRetries = Math.max(0, target.provider.maxRetries ?? network.maxRetries ?? 1);

    await this.acquireSlot(target.provider.id, target.provider.maxConcurrency, params.abortSignal);
    try {
      let lastError: Error | null = null;
      for (const keyAccount of keyCandidates) {
        for (let attempt = 0; attempt <= maxRetries; attempt++) {
          if (params.abortSignal?.aborted) throw new Error('Execution aborted');
          if (signedAccount !== undefined && !this.isSignedGeminiAccountCurrent(target, signedAccount)) {
            throw unavailableGeminiContinuation();
          }
          const t0 = Date.now();
          try {
            const res = await this.executeSingleAttempt(target, keyAccount, network, params);
            if (params.abortSignal?.aborted) throw new Error('Execution aborted');
            if (target.protocol !== 'chat' || target.provider.streamEnabled !== false) {
              if (!res.text.trim() && res.toolCalls.length === 0) {
                throw new Error(`${target.protocol} SSE: empty model output`);
              }
              // Validate only after assembling the full argument stream. Downstream
              // tolerant JSON decoders would otherwise turn partial arguments into {}.
              for (const tool of res.toolCalls) {
                if (!tool.name.trim()) throw new Error(`${target.protocol} SSE: missing tool name`);
                parseStreamObject(tool.argumentsJson, `${target.protocol} SSE: malformed tool arguments`);
              }
            }
            const costUsd = computeTurnCostUsd(res.usage, target);
            if (costUsd !== undefined) {
              res.usage.costUsd = costUsd;
            }
            logger.info('llm', 'Completed LLM turn', {
              provider: target.provider.id,
              model: target.model.id,
              protocol: target.protocol,
              durationMs: Date.now() - t0,
              tokens: res.usage.totalTokens,
              costUsd,
              toolCalls: res.toolCalls.length,
            });
            return res;
          } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err));
            if (params.abortSignal?.aborted) throw lastError;

            const { isAuthFail, isTransient } = retryClassification(lastError);

            logger.warn('llm', 'LLM attempt failed', {
              provider: target.provider.id,
              model: target.model.id,
              attempt: attempt + 1,
              error: lastError.message.slice(0, 200),
            });

            // For a signed continuation the pool contains only the original account.
            if (isAuthFail) break;
            // Ordinary non-retryable failures keep their original error.
            if (!isTransient) {
              if (signedAccount !== undefined) break;
              throw lastError;
            }
            // Transient -> exponential backoff before retrying same key
            if (attempt < maxRetries) {
              const delayMs = Math.min(4000, 450 * Math.pow(2, attempt)) + Math.floor(Math.random() * 200);
              await this.sleepAbortable(delayMs, params.abortSignal);
            }
          }
        }
      }

      if (signedAccount !== undefined) throw unavailableGeminiContinuation(lastError ?? undefined);
      throw lastError ?? new Error('All provider keys failed');
    } finally {
      this.releaseSlot(target.provider.id);
    }
  }

  public async generateImage(params: {
    target: ResolvedModelTarget;
    prompt: string;
    abortSignal?: { aborted: boolean };
  }): Promise<{ buffer: Buffer; mimeType: string; revisedPrompt?: string }> {
    const { target, prompt } = params;
    const orderedKeys = this.orderKeys(target.provider, target.keys);
    const keyCandidates = orderedKeys.length > 0 ? orderedKeys : [null];
    const network = this.getSettings().network;

    await this.acquireSlot(target.provider.id, target.provider.maxConcurrency, params.abortSignal);
    try {
      let lastError: Error | null = null;
      for (const keyAccount of keyCandidates) {
        if (params.abortSignal?.aborted) throw new Error('Execution aborted');
        const apiKey = keyAccount?.apiKey ?? '';
        try {
          return await this.executeSingleImageAttempt(target, apiKey, network, prompt, params.abortSignal);
        } catch (err) {
          lastError = err instanceof Error ? err : new Error(String(err));
          if (params.abortSignal?.aborted) throw lastError;
          if (!retryClassification(lastError).isFailoverable) throw lastError;
        }
      }
      throw lastError ?? new Error('Image generation failed across all provider keys');
    } finally {
      this.releaseSlot(target.provider.id);
    }
  }

  private async executeSingleImageAttempt(
    target: ResolvedModelTarget,
    apiKey: string,
    network: NetworkSettings,
    prompt: string,
    abortSignal?: { aborted: boolean },
  ): Promise<{ buffer: Buffer; mimeType: string; revisedPrompt?: string }> {
    if (target.protocol === 'gemini') {
      const base = target.baseUrl.includes('/v1') ? target.baseUrl : `${target.baseUrl}/v1beta`;
      const url = `${base}/models/${encodeURIComponent(target.model.id)}:generateContent${
        apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''
      }`;
      const headers = this.buildHeaders('gemini', apiKey, target.provider.authHeader, target.provider.customHeaders);
      const { response } = await outboundFetch(
        url,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
          }),
        },
        {
          globalNetwork: network,
          providerOverride: { proxyMode: target.provider.proxyMode, proxyUrl: target.provider.proxyUrl },
          timeoutMs: Math.max(45_000, target.provider.timeoutMs),
          abortSignal,
        },
      );
      if (!response.ok) {
        throw new Error(`Image generation failed (${httpFailureDiagnostic(response)})`);
      }
      const json = await readProviderJson<{
        candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string }; text?: string }> } }>;
      }>(response);
      for (const part of json.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          return {
            buffer: Buffer.from(part.inlineData.data, 'base64'),
            mimeType: part.inlineData.mimeType || 'image/png',
          };
        }
      }
      throw new Error('Model did not return image binary data');
    }

    // OpenAI-compatible `/images/generations`
    const url = `${target.baseUrl}/images/generations`;
    const headers = this.buildHeaders('chat', apiKey, target.provider.authHeader, target.provider.customHeaders);
    const { response } = await outboundFetch(
      url,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: target.model.id,
          prompt,
          n: 1,
          response_format: 'b64_json',
        }),
      },
      {
        globalNetwork: network,
        providerOverride: { proxyMode: target.provider.proxyMode, proxyUrl: target.provider.proxyUrl },
        timeoutMs: Math.max(60_000, target.provider.timeoutMs),
        abortSignal,
      },
    );
    if (!response.ok) {
      throw new Error(`Image generation failed (${httpFailureDiagnostic(response)})`);
    }
    const json = await readProviderJson<{
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
    }>(response);
    const item = json.data?.[0];
    if (item?.b64_json) {
      return {
        buffer: Buffer.from(item.b64_json, 'base64'),
        mimeType: 'image/png',
        revisedPrompt: item.revised_prompt,
      };
    }
    if (item?.url) {
      const imgRes = await outboundFetch(
        item.url,
        { method: 'GET' },
        { globalNetwork: network, timeoutMs: 30_000, abortSignal },
      );
      if (imgRes.response.ok) {
        const arr = await readNetworkBody(imgRes.response.arrayBuffer());
        return {
          buffer: Buffer.from(arr),
          mimeType: imgRes.response.headers.get('content-type') || 'image/png',
          revisedPrompt: item.revised_prompt,
        };
      }
    }
    throw new Error('Upstream image endpoint returned no image payload');
  }

  private async executeSingleAttempt(
    target: ResolvedModelTarget,
    keyAccount: ProviderKeyAccount | null,
    network: NetworkSettings,
    params: {
      messages: LlmMessage[];
      chatAssemblyProbe?: ChatAssemblyProbe;
      responsesAssemblyProbe?: ResponsesAssemblyProbe;
      tools?: LlmToolSpec[];
      temperature?: number;
      maxTokens?: number;
      reasoningEffortOverride?: string;
      onThinkingDelta?: (delta: string) => void;
      onTextDelta?: (delta: string) => void;
      abortSignal?: { aborted: boolean };
    },
  ): Promise<LlmTurnResult> {
    const apiKey = keyAccount?.apiKey ?? '';
    const extraBody = parseExtraBody(target.provider.extraBody);
    const maxOut = params.maxTokens ?? target.model.limit.output ?? 4096;
    const allowTemp = target.model.capabilities.temperature !== false;
    const temp = allowTemp ? (params.temperature ?? target.model.temperatureOverride) : undefined;

    if (target.protocol === 'anthropic') {
      return this.callAnthropic(target, apiKey, network, params, maxOut, temp, extraBody);
    }
    if (target.protocol === 'gemini') {
      const scope = this.geminiScope(target, keyAccount);
      return this.callGemini(target, apiKey, scope, network, params, maxOut, temp);
    }
    if (target.protocol === 'responses') {
      return this.callOpenAiResponses(target, apiKey, network, params, maxOut, extraBody);
    }
    return this.callOpenAiChat(target, apiKey, network, params, maxOut, temp, extraBody);
  }

  // ==========================================================================
  // Protocol 1: OpenAI Chat Completions (SSE Streaming)
  // ==========================================================================
  private async callOpenAiChat(
    target: ResolvedModelTarget,
    apiKey: string,
    network: NetworkSettings,
    params: {
      messages: LlmMessage[];
      chatAssemblyProbe?: ChatAssemblyProbe;
      tools?: LlmToolSpec[];
      onThinkingDelta?: (d: string) => void;
      onTextDelta?: (d: string) => void;
      abortSignal?: { aborted: boolean };
    },
    maxTokens: number,
    temperature: number | undefined,
    extraBody: Record<string, unknown>,
  ): Promise<LlmTurnResult> {
    const url = `${target.baseUrl}/chat/completions`;
    const wireMessages = params.messages.map((m) => {
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.toolCallId, content: m.content };
      }
      if (m.role === 'user' && m.images && m.images.length > 0) {
        return {
          role: 'user',
          content: [
            { type: 'text', text: m.content },
            ...m.images.map((img) => ({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
            })),
          ],
        };
      }
      if (m.role === 'assistant' && m.toolCalls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: tc.argumentsJson },
          })),
        };
      }
      return { role: m.role, content: m.content };
    });

    const stream = target.provider.streamEnabled !== false;
    const useCompletionTokensField = isOpenAiReasoningModel(target.model.id);
    const effectiveTemp = useCompletionTokensField ? undefined : temperature;
    const effectiveEffort =
      (params as { reasoningEffortOverride?: string }).reasoningEffortOverride ||
      target.model.reasoningConfig.defaultEffort;
    const body: Record<string, unknown> = {
      model: target.model.id,
      messages: wireMessages,
      ...(useCompletionTokensField ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(effectiveTemp !== undefined ? { temperature: effectiveTemp } : {}),
      ...(params.tools?.length
        ? {
            tools: params.tools.map((t) => ({
              type: 'function',
              function: { name: t.name, description: t.description, parameters: t.parameters },
            })),
          }
        : {}),
      ...(target.model.capabilities.reasoning && effectiveEffort
        ? { reasoning_effort: effectiveEffort }
        : {}),
      ...extraBody,
    };

    const headers = this.buildHeaders('chat', apiKey, target.provider.authHeader, target.provider.customHeaders);
    const serializedBody = JSON.stringify(body);
    const probe = params.chatAssemblyProbe;
    let state: LocalChatAssembly | undefined;
    if (probe) {
      // Inspect the very array just serialized, and the slot we mapped from the
      // original message object. An equal string in an override isn't that slot.
      const index = params.messages.indexOf(probe.userMessage);
      state = body.messages !== wireMessages ? 'replaced'
        : index >= 0 && params.messages.lastIndexOf(probe.userMessage) === index &&
          wireMessages[index]?.role === 'user' && !probe.userMessage.images?.length &&
          wireMessages[index]?.content === probe.originalContent ? 'retained' : 'unverifiable';
    }
    const { response } = await outboundFetch(
      url,
      { method: 'POST', headers, body: serializedBody },
      {
        globalNetwork: network,
        providerOverride: { proxyMode: target.provider.proxyMode, proxyUrl: target.provider.proxyUrl },
        timeoutMs: target.provider.timeoutMs,
        abortSignal: params.abortSignal,
        ...(probe && state && { onLocalFetchStart: () => probe.observe(state) }),
      },
    );

    if (!response.ok) {
      throw new Error(httpFailureDiagnostic(response));
    }

    let text = '';
    let thinking = '';
    const toolMap = new Map<number, { id: string; name: string; args: string }>();
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    if (!stream) {
      const json = await readProviderJson<Record<string, unknown>>(response);
      const choices = (json.choices as Array<Record<string, unknown>>) ?? [];
      const msg = (choices[0]?.message ?? {}) as Record<string, unknown>;
      text = String(msg.content ?? '');
      thinking = String(msg.reasoning_content ?? msg.reasoning ?? '');
      if (thinking) params.onThinkingDelta?.(thinking);
      if (text) params.onTextDelta?.(text);
      const tcs = (msg.tool_calls as Array<{ id?: string; function?: { name?: string; arguments?: string } }>) ?? [];
      tcs.forEach((tc, idx) => {
        toolMap.set(idx, {
          id: tc.id || `tc_${idx}`,
          name: tc.function?.name || '',
          args: tc.function?.arguments || '{}',
        });
      });
      const u = (json.usage ?? {}) as Record<string, number>;
      usage = {
        promptTokens: u.prompt_tokens ?? 0,
        completionTokens: u.completion_tokens ?? 0,
        totalTokens: u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0),
      };
    } else {
      await this.readSseEvents('chat', response.body, params.abortSignal, (chunk) => {
        const u = chunk.usage as Record<string, number> | undefined;
        if (u) {
          usage = {
            promptTokens: u.prompt_tokens ?? usage.promptTokens,
            completionTokens: u.completion_tokens ?? usage.completionTokens,
            totalTokens: u.total_tokens ?? (u.prompt_tokens ?? 0) + (u.completion_tokens ?? 0),
          };
        }
        type Choice = { index?: number; delta?: Record<string, unknown>; finish_reason?: string | null };
        const choice = primaryStreamItem<Choice>(chunk.choices);
        const finish = choice?.finish_reason;
        if (finish != null && finish !== 'stop' && finish !== 'tool_calls') {
          throw new Error('chat SSE: incomplete or unsupported finish_reason');
        }
        const delta = choice?.delta;
        const rDelta = (delta?.reasoning_content ?? delta?.reasoning) as string | undefined;
        if (rDelta) {
          thinking += rDelta;
          params.onThinkingDelta?.(rDelta);
        }
        const cDelta = delta?.content;
        if (cDelta != null && typeof cDelta !== 'string') throw new Error('chat SSE: malformed content');
        if (cDelta) {
          text += cDelta;
          params.onTextDelta?.(cDelta);
        }
        const tDeltas = delta?.tool_calls as
          | Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>
          | undefined;
        if (tDeltas) {
          for (const td of tDeltas) {
            const idx = td.index ?? 0;
            const prev = toolMap.get(idx) ?? { id: td.id || `tc_${idx}_${Date.now()}`, name: '', args: '' };
            if (td.id) prev.id = td.id;
            if (td.function?.name) prev.name += td.function.name;
            if (td.function?.arguments) prev.args += td.function.arguments;
            toolMap.set(idx, prev);
          }
        }
        if (finish === 'tool_calls' && !toolMap.size) throw new Error('chat SSE: missing tool calls');
        return finish != null;
      }, (chunk) => isTrailingUsageOrOtherItems(chunk.choices, chunk.usage));
    }

    const toolCalls: LlmToolCall[] = Array.from(toolMap.values())
      .filter((t) => stream || Boolean(t.name))
      .map((t) => ({ id: t.id, name: t.name, argumentsJson: t.args || '{}' }));

    return { text, thinking, toolCalls, usage, modelUsed: target.model.id, providerId: target.provider.id };
  }

  // ==========================================================================
  // Protocol 2: OpenAI Responses API (SSE Streaming)
  // ==========================================================================
  private async callOpenAiResponses(
    target: ResolvedModelTarget,
    apiKey: string,
    network: NetworkSettings,
    params: {
      messages: LlmMessage[];
      responsesAssemblyProbe?: ResponsesAssemblyProbe;
      tools?: LlmToolSpec[];
      onThinkingDelta?: (d: string) => void;
      onTextDelta?: (d: string) => void;
      abortSignal?: { aborted: boolean };
    },
    maxTokens: number,
    extraBody: Record<string, unknown>,
  ): Promise<LlmTurnResult> {
    const url = `${target.baseUrl}/responses`;
    const systemText = params.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const inputItems: unknown[] = [];
    const probe = params.responsesAssemblyProbe;
    let sourceItem: { role: 'user'; content: string } | undefined;
    let duplicateSource = false;
    let includesImages = false;
    for (const m of params.messages) {
      if (m.role === 'system') continue;
      if (m.role === 'user') {
        if (m.images && m.images.length > 0) {
          includesImages = true;
          inputItems.push({
            role: 'user',
            content: [
              { type: 'input_text', text: m.content },
              ...m.images.map((img) => ({
                type: 'input_image',
                image_url: `data:${img.mimeType};base64,${img.base64}`,
              })),
            ],
          });
        } else {
          const item = { role: 'user' as const, content: m.content };
          inputItems.push(item);
          // Track the item from this exact original message, not a later item's text.
          if (m === probe?.userMessage) {
            if (sourceItem) duplicateSource = true;
            sourceItem = item;
          }
        }
      } else if (m.role === 'assistant') {
        if (m.content) inputItems.push({ role: 'assistant', content: m.content });
        for (const tc of m.toolCalls ?? []) {
          inputItems.push({
            type: 'function_call',
            call_id: tc.id,
            name: tc.name,
            arguments: tc.argumentsJson,
          });
        }
      } else if (m.role === 'tool') {
        inputItems.push({
          type: 'function_call_output',
          call_id: m.toolCallId,
          output: m.content,
        });
      }
    }

    const body: Record<string, unknown> = {
      model: target.model.id,
      ...(systemText ? { instructions: systemText } : {}),
      input: inputItems,
      max_output_tokens: maxTokens,
      stream: true,
      ...(params.tools?.length
        ? {
            tools: params.tools.map((t) => ({
              type: 'function',
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
          }
        : {}),
      ...(target.model.capabilities.reasoning &&
      ((params as { reasoningEffortOverride?: string }).reasoningEffortOverride ||
        target.model.reasoningConfig.defaultEffort)
        ? {
            reasoning: {
              effort:
                (params as { reasoningEffortOverride?: string }).reasoningEffortOverride ||
                target.model.reasoningConfig.defaultEffort,
            },
          }
        : {}),
      ...extraBody,
    };

    const headers = this.buildHeaders('responses', apiKey, target.provider.authHeader, target.provider.customHeaders);
    const serializedBody = JSON.stringify(body);
    // Any other custom option may carry continuation, truncation or unknown
    // semantics. Do not observe it, even when this body contains identical text.
    const keys = probe ? Object.keys(extraBody) : [];
    const supported = keys.length === 0 ||
      (keys.length === 1 && keys[0] === 'input' && isPlainResponsesInputOverride(extraBody.input));
    const firstState = !probe ? undefined
      : includesImages || !supported ? 'out-of-scope'
        : !sourceItem || duplicateSource || !inputItems.includes(sourceItem) ||
          sourceItem.content !== probe.originalContent ? 'unverifiable'
          : body.input === inputItems ? 'retained' : 'replaced';
    const { response } = await outboundFetch(
      url,
      { method: 'POST', headers, body: serializedBody },
      {
        globalNetwork: network,
        providerOverride: { proxyMode: target.provider.proxyMode, proxyUrl: target.provider.proxyUrl },
        timeoutMs: target.provider.timeoutMs,
        abortSignal: params.abortSignal,
        ...(probe && firstState && { onLocalFetchStart: () => probe.observe(firstState) }),
      },
    );

    if (!response.ok) {
      throw new Error(httpFailureDiagnostic(response));
    }

    let text = '';
    let thinking = '';
    const toolCalls: LlmToolCall[] = [];
    let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    await this.readSseEvents('responses', response.body, params.abortSignal, (ev) => {
      const evType = ev.type as string | undefined;
      if (evType === 'response.output_text.delta') {
        if (typeof ev.delta !== 'string') throw new Error('responses SSE: malformed text delta');
        text += ev.delta;
        params.onTextDelta?.(ev.delta);
      } else if (
        (evType === 'response.reasoning_summary_text.delta' || evType === 'response.reasoning_text.delta') &&
        typeof ev.delta === 'string'
      ) {
        thinking += ev.delta;
        params.onThinkingDelta?.(ev.delta);
      } else if (evType === 'response.output_item.done') {
        const item = ev.item as Record<string, unknown> | undefined;
        if (typeof item?.type !== 'string') throw new Error('responses SSE: malformed output item');
        if (item.status != null && item.status !== 'completed') {
          throw new Error('responses SSE: incomplete output item');
        }
        if (item.type === 'function_call') {
          if (typeof item.name !== 'string' || typeof item.arguments !== 'string') {
            throw new Error('responses SSE: malformed tool call');
          }
          toolCalls.push({
            id: String(item.call_id ?? item.id ?? `fc_${toolCalls.length}`),
            name: item.name,
            argumentsJson: item.arguments,
          });
        }
      } else if (evType === 'response.completed') {
        const resp = ev.response as { status?: string; error?: unknown; usage?: Record<string, number> } | undefined;
        if (resp?.error != null || (resp?.status != null && resp.status !== 'completed')) {
          throw new Error('responses SSE: incomplete or failed response');
        }
        if (resp?.usage) {
          usage = {
            promptTokens: resp.usage.input_tokens ?? 0,
            completionTokens: resp.usage.output_tokens ?? 0,
            totalTokens:
              resp.usage.total_tokens ??
              (resp.usage.input_tokens ?? 0) + (resp.usage.output_tokens ?? 0),
          };
        }
        return true;
      }
    });

    return { text, thinking, toolCalls, usage, modelUsed: target.model.id, providerId: target.provider.id };
  }

  // ==========================================================================
  // Protocol 3: Anthropic Messages API (SSE Streaming)
  // ==========================================================================
  private async callAnthropic(
    target: ResolvedModelTarget,
    apiKey: string,
    network: NetworkSettings,
    params: {
      messages: LlmMessage[];
      tools?: LlmToolSpec[];
      onThinkingDelta?: (d: string) => void;
      onTextDelta?: (d: string) => void;
      abortSignal?: { aborted: boolean };
    },
    maxTokens: number,
    temperature: number | undefined,
    extraBody: Record<string, unknown>,
  ): Promise<LlmTurnResult> {
    const url = target.baseUrl.endsWith('/v1')
      ? `${target.baseUrl}/messages`
      : `${target.baseUrl}/v1/messages`;

    const systemText = params.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const wireMsgs = buildAnthropicMessages(params.messages);

    const rawBudget = target.model.capabilities.reasoning
      ? mapReasoningEffortToAnthropicBudget(
          (params as { reasoningEffortOverride?: string }).reasoningEffortOverride ?? '',
          target.model.reasoningConfig.budgetTokens,
        )
      : undefined;
    // Anthropic strictly requires max_tokens > thinking.budget_tokens and forbids custom temperature when thinking is enabled
    const modelMaxOut = target.model.limit.output ?? 64_000;
    const effectiveMaxTokens = rawBudget
      ? Math.min(modelMaxOut, Math.max(maxTokens, rawBudget + 4096))
      : maxTokens;
    const effectiveBudget =
      rawBudget && effectiveMaxTokens > 1024
        ? Math.min(rawBudget, effectiveMaxTokens - 1024)
        : undefined;

    const body: Record<string, unknown> = {
      model: target.model.id,
      ...(systemText ? { system: systemText } : {}),
      messages: wireMsgs,
      max_tokens: effectiveMaxTokens,
      stream: true,
      ...(!effectiveBudget && temperature !== undefined ? { temperature } : {}),
      ...(params.tools?.length
        ? {
            tools: params.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters,
            })),
          }
        : {}),
      ...(effectiveBudget ? { thinking: { type: 'enabled', budget_tokens: effectiveBudget } } : {}),
      ...extraBody,
    };

    const headers = this.buildHeaders('anthropic', apiKey, target.provider.authHeader, target.provider.customHeaders);
    const { response } = await outboundFetch(
      url,
      { method: 'POST', headers, body: JSON.stringify(body) },
      {
        globalNetwork: network,
        providerOverride: { proxyMode: target.provider.proxyMode, proxyUrl: target.provider.proxyUrl },
        timeoutMs: target.provider.timeoutMs,
        abortSignal: params.abortSignal,
      },
    );

    if (!response.ok) {
      throw new Error(httpFailureDiagnostic(response));
    }

    let text = '';
    let thinking = '';
    const blockTools = new Map<number, { id: string; name: string; args: string }>();
    const thinkingBlocksByIdx = new Map<number, LlmThinkingBlock>();
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    await this.readSseEvents('anthropic', response.body, params.abortSignal, (ev) => {
      const evType = ev.type as string | undefined;
      if (evType === 'message_start') {
        const msg = ev.message as { usage?: { input_tokens?: number } } | undefined;
        if (msg?.usage?.input_tokens) usage.promptTokens = msg.usage.input_tokens;
      } else if (evType === 'content_block_start') {
        const idx = Number(ev.index ?? 0);
        const block = ev.content_block as Record<string, unknown> | undefined;
        if (block?.type === 'tool_use') {
          blockTools.set(idx, {
            id: String(block.id ?? `tu_${idx}`),
            name: String(block.name ?? ''),
            args: '',
          });
        } else if (block?.type === 'thinking') {
          thinkingBlocksByIdx.set(idx, {
            type: 'thinking',
            thinking: typeof block.thinking === 'string' ? block.thinking : '',
            signature: typeof block.signature === 'string' ? block.signature : undefined,
          });
        } else if (block?.type === 'redacted_thinking') {
          thinkingBlocksByIdx.set(idx, {
            type: 'redacted_thinking',
            data: typeof block.data === 'string' ? block.data : '',
          });
        }
      } else if (evType === 'content_block_delta') {
        const idx = Number(ev.index ?? 0);
        const delta = ev.delta as Record<string, unknown> | undefined;
        if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          thinking += delta.thinking;
          const tb = thinkingBlocksByIdx.get(idx);
          if (tb && tb.type === 'thinking') tb.thinking += delta.thinking;
          params.onThinkingDelta?.(delta.thinking);
        } else if (delta?.type === 'signature_delta' && typeof delta.signature === 'string') {
          const tb = thinkingBlocksByIdx.get(idx);
          if (tb && tb.type === 'thinking') {
            tb.signature = (tb.signature ?? '') + delta.signature;
          }
        } else if (delta?.type === 'text_delta') {
          if (typeof delta.text !== 'string') throw new Error('anthropic SSE: malformed text delta');
          text += delta.text;
          params.onTextDelta?.(delta.text);
        } else if (delta?.type === 'input_json_delta') {
          const bt = blockTools.get(idx);
          if (!bt || typeof delta.partial_json !== 'string') throw new Error('anthropic SSE: malformed tool delta');
          bt.args += delta.partial_json;
        }
      } else if (evType === 'message_delta') {
        const reason = (ev.delta as { stop_reason?: string } | undefined)?.stop_reason;
        if (reason != null && !['end_turn', 'stop_sequence', 'tool_use'].includes(reason)) {
          throw new Error('anthropic SSE: incomplete or unsupported stop_reason');
        }
        if (reason === 'tool_use' && !blockTools.size) throw new Error('anthropic SSE: missing tool calls');
        const u = ev.usage as { output_tokens?: number } | undefined;
        if (u?.output_tokens) usage.completionTokens = u.output_tokens;
      } else if (evType === 'message_stop') {
        return true;
      }
    }, (ev) => ev.type === 'ping');

    usage.totalTokens = usage.promptTokens + usage.completionTokens;
    const toolCalls: LlmToolCall[] = Array.from(blockTools.values()).map((b) => ({
      id: b.id,
      name: b.name,
      argumentsJson: b.args || '{}',
    }));
    const thinkingBlocks = Array.from(thinkingBlocksByIdx.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, block]) => block);

    return {
      text,
      thinking,
      thinkingBlocks: thinkingBlocks.length > 0 ? thinkingBlocks : undefined,
      toolCalls,
      usage,
      modelUsed: target.model.id,
      providerId: target.provider.id,
    };
  }

  // ==========================================================================
  // Protocol 4: Google Gemini GenerateContent (SSE Streaming)
  // ==========================================================================
  private geminiScope(target: ResolvedModelTarget, keyAccount: ProviderKeyAccount | null): symbol {
    // Both tool loops resolve their target only once per turn. Equivalent new
    // targets and rotated key accounts must not receive the original wire parts.
    let accounts = this.geminiScopes.get(target);
    if (!accounts) {
      accounts = new Map();
      this.geminiScopes.set(target, accounts);
    }
    let scope = accounts.get(keyAccount);
    if (!scope) {
      scope = Symbol();
      accounts.set(keyAccount, scope);
    }
    return scope;
  }

  private signedGeminiAccount(
    target: ResolvedModelTarget,
    messages: LlmMessage[],
  ): ProviderKeyAccount | null | undefined {
    const knownScopes = this.geminiScopes.get(target);
    if (target.protocol !== 'gemini' || !knownScopes) return undefined;

    let owner: ProviderKeyAccount | null | undefined;
    // Tool results are not fresh user turns. Each signature in the active
    // exchange must belong to the same exact target/account.
    const userIndex = lastGeminiUserIndex(messages);
    for (let i = messages.length - 1; i > userIndex; i--) {
      const message = messages[i];
      if (message?.role !== 'assistant') continue;
      const native = message[geminiContinuation];
      if (!native?.signed) continue;
      for (const [account, scope] of knownScopes) {
        if (scope !== native.scope) continue;
        if (owner !== undefined && owner !== account) throw unavailableGeminiContinuation();
        owner = account;
        break;
      }
    }
    return owner;
  }

  private isSignedGeminiAccountCurrent(
    target: ResolvedModelTarget,
    account: ProviderKeyAccount | null,
  ): boolean {
    // The provider store replaces snapshots on save. Revalidate the destination
    // and authentication before every signed attempt, including retries.
    const current = this.providerStore.getRaw(target.provider.id);
    if (!current?.enabled || current.authHeader !== target.provider.authHeader) return false;
    const models = current.models.filter((model) => model.id === target.model.id);
    const model = models[0];
    if (models.length !== 1 || !model?.picked) return false;
    const configured = this.buildTarget(current, model);
    if (configured?.protocol !== 'gemini' || configured.baseUrl !== target.baseUrl) return false;

    const apiKey = account?.apiKey ?? '';
    if (account === null) {
      if (target.keys.some((key) => key.enabled) || configured.keys.length > 0) return false;
    } else {
      const matches = current.keys.filter((key) => key.id === account.id);
      if (!account.enabled || !target.keys.includes(account) || matches.length !== 1 ||
          !matches[0]?.enabled || matches[0].apiKey !== apiKey) return false;
    }

    // Arbitrary custom headers may carry authentication or tenant identity.
    // Compare the effective wire values without keeping or logging a copy.
    try {
      const headers = (provider: ProviderConfig) => Array.from(new Headers(
        this.buildHeaders('gemini', apiKey, provider.authHeader, provider.customHeaders),
      ).entries());
      const original = headers(target.provider);
      const live = headers(current);
      return original.length === live.length && original.every(([name, value], i) =>
        live[i]?.[0] === name && live[i]?.[1] === value);
    } catch {
      return false;
    }
  }

  private async callGemini(
    target: ResolvedModelTarget,
    apiKey: string,
    scope: symbol,
    network: NetworkSettings,
    params: {
      messages: LlmMessage[];
      tools?: LlmToolSpec[];
      onThinkingDelta?: (d: string) => void;
      onTextDelta?: (d: string) => void;
      abortSignal?: { aborted: boolean };
    },
    maxTokens: number,
    temperature: number | undefined,
  ): Promise<LlmTurnResult> {
    const base = target.baseUrl.includes('/v1') ? target.baseUrl : `${target.baseUrl}/v1beta`;
    const url = `${base}/models/${encodeURIComponent(target.model.id)}:streamGenerateContent?alt=sse${
      apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''
    }`;

    const systemText = params.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');

    const replaysNativeParts = params.messages.slice(lastGeminiUserIndex(params.messages) + 1).some((message) => {
      const state = message.role === 'assistant' ? message[geminiContinuation] : undefined;
      return state?.signed === true && state.scope === scope;
    });
    const contents = buildGeminiContents(params.messages, replaysNativeParts ? scope : undefined);

    const body: Record<string, unknown> = {
      ...(systemText ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
      contents,
      generationConfig: {
        maxOutputTokens: maxTokens,
        ...(temperature !== undefined ? { temperature } : {}),
      },
      ...(params.tools?.length
        ? {
            tools: [
              {
                functionDeclarations: params.tools.map((t) => ({
                  name: t.name,
                  description: t.description,
                  parameters: sanitizeSchemaForGemini(t.parameters),
                })),
              },
            ],
          }
        : {}),
    };

    const headers = this.buildHeaders('gemini', apiKey, target.provider.authHeader, target.provider.customHeaders);
    const { response } = await outboundFetch(
      url,
      {
        method: 'POST', headers, body: JSON.stringify(body),
        // A replay must not forward opaque parts through an HTTP redirect.
        ...(replaysNativeParts ? { redirect: 'error' } : {}),
      },
      {
        globalNetwork: network,
        providerOverride: { proxyMode: target.provider.proxyMode, proxyUrl: target.provider.proxyUrl },
        timeoutMs: target.provider.timeoutMs,
        abortSignal: params.abortSignal,
      },
    );

    if (!response.ok) {
      throw new Error(httpFailureDiagnostic(response));
    }

    let text = '';
    let thinking = '';
    const toolCalls: LlmToolCall[] = [];
    const nativeParts: Record<string, unknown>[] = [];
    const nativeCallIds = new Map<string, string>();
    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

    await this.readSseEvents('gemini', response.body, params.abortSignal, (chunk) => {
      const um = chunk.usageMetadata as Record<string, number> | undefined;
      if (um) {
        usage.promptTokens = um.promptTokenCount ?? usage.promptTokens;
        usage.completionTokens = um.candidatesTokenCount ?? usage.completionTokens;
        usage.totalTokens = um.totalTokenCount ?? usage.promptTokens + usage.completionTokens;
      }
      const feedback = chunk.promptFeedback as { blockReason?: string } | undefined;
      if (feedback?.blockReason && feedback.blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
        throw new Error('gemini SSE: prompt blocked');
      }
      type Candidate = { index?: number; finishReason?: string; content?: { parts?: Array<Record<string, unknown>> } };
      const candidate = primaryStreamItem<Candidate>(chunk.candidates);
      const reason = candidate?.finishReason;
      if (reason && reason !== 'FINISH_REASON_UNSPECIFIED' && reason !== 'STOP') {
        throw new Error('gemini SSE: incomplete or blocked candidate');
      }
      for (const part of candidate?.content?.parts ?? []) {
        nativeParts.push(part);
        if (part.thought && typeof part.text === 'string') {
          thinking += part.text;
          params.onThinkingDelta?.(part.text);
        } else if (typeof part.text === 'string') {
          text += part.text;
          params.onTextDelta?.(part.text);
        } else if (part.functionCall && typeof part.functionCall === 'object') {
          const fc = part.functionCall as { id?: string; name?: string; args?: unknown };
          if (typeof fc.name !== 'string') throw new Error('gemini SSE: malformed tool name');
          const id = `gem_${toolCalls.length}_${Date.now()}`;
          if (typeof fc.id === 'string' && fc.id) nativeCallIds.set(id, fc.id);
          toolCalls.push({
            id,
            name: fc.name,
            argumentsJson: JSON.stringify(fc.args ?? {}),
          });
        }
      }
      return reason === 'STOP';
    }, (chunk) => isTrailingUsageOrOtherItems(chunk.candidates, chunk.usageMetadata));

    const signed = nativeParts.some((part) => typeof part.thoughtSignature === 'string' && part.thoughtSignature.length > 0);
    return {
      text, thinking, toolCalls, usage, modelUsed: target.model.id, providerId: target.provider.id,
      // Only a signed round needs native replay. Preserve ID-only followers
      // within it, but leave an independent unsigned turn on the legacy path.
      // A followed redirect may have produced state for a different endpoint.
      ...(!response.redirected && toolCalls.length > 0 && (signed || replaysNativeParts)
        ? { [geminiContinuation]: { scope, signed, parts: nativeParts, callIds: nativeCallIds } }
        : {}),
    };
  }

  // ==========================================================================
  // Helpers
  // ==========================================================================

  // A provider terminal event confirms success; a transport EOF (or [DONE]) alone does not.
  private async readSseEvents(
    protocol: WireProtocol,
    body: ReadableStream<Uint8Array> | null,
    abortSignal: { aborted: boolean } | undefined,
    onData: (event: Record<string, unknown>) => boolean | void,
    isTrailingMetadata: (event: Record<string, unknown>) => boolean = () => false,
  ): Promise<void> {
    const incomplete = () => new Error(`${protocol} SSE: incomplete stream, no successful terminal event`);
    if (!body) throw incomplete();
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const idleTimeoutMs = 90_000;
    let buffer = '';
    let skipLeadingLf = false;
    let completed = false;
    let eventName = '';
    let dataLines: string[] = [];

    const checkFailure = (type: unknown) => {
      switch (type) {
        case 'error':
        case 'response.failed':
        case 'response.incomplete':
        case 'response.cancelled':
          // Do not echo provider payloads: they can contain the original request.
          throw new Error(`${protocol} SSE: ${type}`);
      }
    };

    const dispatch = () => {
      checkFailure(eventName);
      eventName = '';
      if (dataLines.length === 0) return;
      const payload = dataLines.join('\n').trim();
      dataLines = [];
      if (payload === '[DONE]') {
        if (!completed) throw incomplete();
        return true; // Framing terminator: do not wait for the upstream connection to close.
      }
      const event = parseStreamObject(payload, `${protocol} SSE: malformed event`);
      checkFailure(event.type);
      if (event.error != null) throw new Error(`${protocol} SSE: provider error`);
      if (completed && !isTrailingMetadata(event)) {
        throw new Error(`${protocol} SSE: unexpected event after model completion`);
      }
      // Callback errors are not parse failures, and must reach the caller.
      if (onData(event)) completed = true;
    };

    const consumeLine = (line: string) => {
      if (abortSignal?.aborted) throw new Error('Execution aborted');
      if (!line) return dispatch();
      if (line.startsWith(':')) return; // Heartbeat
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'data') dataLines.push(value);
      if (field === 'event') eventName = value;
    };

    const readNextWithGuard = async () => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let abortPoll: ReturnType<typeof setInterval> | null = null;
      try {
        return await Promise.race([
          readNetworkBody(reader.read()),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`SSE stream stalled for ${idleTimeoutMs}ms`)),
              idleTimeoutMs,
            );
            if (abortSignal) {
              abortPoll = setInterval(() => {
                if (abortSignal.aborted) reject(new Error('Execution aborted'));
              }, 120);
            }
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        if (abortPoll) clearInterval(abortPoll);
      }
    };

    try {
      while (true) {
        if (abortSignal?.aborted) throw new Error('Execution aborted');
        const { done, value } = await readNextWithGuard();
        if (abortSignal?.aborted) throw new Error('Execution aborted');
        let chunk = decoder.decode(value, { stream: !done });
        if (chunk) {
          // CR is itself a newline. If the following byte is LF, ignore it so
          // CRLF split across chunks is not mistaken for an event boundary.
          if (skipLeadingLf && chunk.startsWith('\n')) chunk = chunk.slice(1);
          skipLeadingLf = chunk.endsWith('\r');
          const lines = (buffer + chunk).split(/\r\n?|\n/);
          buffer = lines.pop()!;
          for (const line of lines) {
            if (consumeLine(line)) {
              void reader.cancel().catch(() => {});
              return;
            }
          }
        }
        if (done) {
          if (buffer) consumeLine(buffer);
          dispatch(); // Accept a complete final event without a trailing blank line.
          if (!completed) throw incomplete();
          break;
        }
      }
    } catch (err) {
      void reader.cancel().catch(() => {});
      throw err;
    } finally {
      reader.releaseLock();
    }
  }

  private requireSelectedTarget(providers: ProviderConfig[], ref: string): ResolvedModelTarget {
    // A slash is the provider delimiter. An unqualified legacy ID with a slash
    // needs reselection because it cannot be distinguished from a stale qualified ref.
    const slash = ref.indexOf('/');
    const providerId = slash < 0 ? undefined : ref.slice(0, slash);
    const modelId = slash < 0 ? ref : ref.slice(slash + 1);
    const matches = providers.flatMap((provider) =>
      providerId !== undefined && provider.id !== providerId
        ? []
        : provider.models.filter((model) => model.id === modelId).map((model) => ({ provider, model })),
    );
    if (matches.length > 1) {
      throw new NoConfiguredModelError('指定的模型引用不唯一，请重新选择带供应商的模型；本次请求未发出。');
    }
    const selected = matches[0];
    const target = selected?.provider.enabled && selected.model.picked
      ? this.buildTarget(selected.provider, selected.model)
      : null;
    if (!target) {
      throw new NoConfiguredModelError('指定的模型不可用。请检查供应商是否启用、接口地址和模型勾选状态，或从供应商列表重新选择；本次请求未发出。');
    }
    return target;
  }

  private findByRef(providers: ProviderConfig[], ref: string): ResolvedModelTarget | null {
    const slash = ref.indexOf('/');
    if (slash > 0) {
      const provId = ref.slice(0, slash);
      const modelId = ref.slice(slash + 1);
      const p = providers.find((x) => x.id === provId);
      const m = p?.models.find((x) => x.id === modelId);
      if (p && m) return this.buildTarget(p, m);
    }
    for (const p of providers) {
      const m = p.models.find((x) => x.id === ref);
      if (m) return this.buildTarget(p, m);
    }
    return null;
  }

  private buildTarget(provider: ProviderConfig, model: ProviderModelEntry): ResolvedModelTarget | null {
    const order: WireProtocol[] = [
      ...(model.protocolOverride ? [model.protocolOverride] : []),
      provider.primaryProtocol,
      'chat',
      'responses',
      'anthropic',
      'gemini',
    ];
    for (const proto of order) {
      const url = provider.endpoints[proto]?.trim();
      if (url) {
        return {
          provider,
          model,
          protocol: proto,
          baseUrl: url.replace(/\/+$/, ''),
          keys: provider.keys.filter((k) => k.enabled),
        };
      }
    }
    return null;
  }

  private orderKeys(provider: ProviderConfig, keys: ProviderKeyAccount[]): ProviderKeyAccount[] {
    if (keys.length <= 1) return keys;
    if (provider.keyRoutingStrategy === 'round_robin') {
      const idx = (this.rrCounters.get(provider.id) ?? 0) % keys.length;
      this.rrCounters.set(provider.id, idx + 1);
      return [...keys.slice(idx), ...keys.slice(0, idx)];
    }
    if (provider.keyRoutingStrategy === 'weighted') {
      return [...keys].sort((a, b) => b.weight - a.weight);
    }
    return keys;
  }

  private buildHeaders(
    protocol: WireProtocol,
    apiKey: string,
    strategy: AuthHeaderStrategy,
    customHeaders: Record<string, string>,
  ): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...customHeaders,
    };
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


}

function unavailableGeminiContinuation(error?: Error): Error {
  const status = error && /^HTTP \d{3}$/.test(error.message) ? `（${error.message}）` : '';
  return new Error(`Gemini 工具续轮未能在原账户完成${status}，未切换其他账户。请重试或检查原账户。`);
}

function classifyRetryMessage(message: string) {
  return {
    isAuthFail: /HTTP (401|402|403)\b/i.test(message),
    isTransient: /HTTP (429|5\d\d)\b|timeout|ECONN|ETIMEDOUT|fetch failed|socket/i.test(message),
    isFailoverable: /HTTP (401|402|403|429|5\d\d)\b/i.test(message),
  };
}

class ResponseReadDiagnosticError extends Error {
  readonly retry: ReturnType<typeof classifyRetryMessage>;

  constructor(error: unknown) {
    super(networkErrorDiagnostic(error));
    // Preserve only the pre-redaction decision. The safe diagnostic's wording
    // must not introduce retries or retain the raw exception as a cause.
    this.retry = classifyRetryMessage(error instanceof Error ? error.message : String(error));
  }
}

function retryClassification(error: Error) {
  return error instanceof ResponseReadDiagnosticError ? error.retry : classifyRetryMessage(error.message);
}

async function readProviderJson<T>(response: { json(): Promise<unknown> }): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch (err) {
    // JSON parsers can quote the upstream payload, including credentials or request data.
    if (err instanceof SyntaxError) throw new Error('Upstream model returned invalid JSON');
    throw new ResponseReadDiagnosticError(err);
  }
}

function readNetworkBody<T>(body: Promise<T>): Promise<T> {
  return body.catch((err: unknown) => {
    throw new ResponseReadDiagnosticError(err);
  });
}

function primaryStreamItem<T extends { index?: number }>(raw: unknown): T | undefined {
  if (raw == null) return undefined;
  if (!Array.isArray(raw) || raw.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('SSE: malformed choices or candidates');
  }
  const items = raw as T[];
  const first = items[0];
  // Some providers omit index zero. Never turn an explicit nonzero candidate
  // into our primary choice, even when it is alone in a later chunk.
  return items.find((item) => item.index === 0) ?? (first?.index === undefined ? first : undefined);
}

function isTrailingUsageOrOtherItems(items: unknown, usage: unknown): boolean {
  return items == null ? usage != null : primaryStreamItem(items) === undefined;
}

function parseStreamObject(raw: string, message: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(message);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(message);
  return parsed as Record<string, unknown>;
}

function safeParseObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
