import type { ProviderEndpoints, WireProtocol } from '@orkeva/shared';

/**
 * Normalizes pasted full endpoint URLs down to clean protocol base URLs
 * (inspired by yetone/magpie's openAIBase, anthropicBase, GeminiBase).
 */
export function normalizeProtocolBaseUrl(protocol: WireProtocol, rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return '';

  if (protocol === 'chat' || protocol === 'responses') {
    return trimmed
      .replace(/\/chat\/completions$/i, '')
      .replace(/\/responses$/i, '')
      .replace(/\/models$/i, '');
  }

  if (protocol === 'anthropic') {
    return trimmed
      .replace(/\/v1\/messages$/i, '')
      .replace(/\/messages$/i, '')
      .replace(/\/v1\/models$/i, '');
  }

  if (protocol === 'gemini') {
    return trimmed
      .replace(/\/models$/i, '')
      .replace(/\/v1beta\/models$/i, '/v1beta');
  }

  return trimmed;
}

export function normalizeEndpoints(endpoints: ProviderEndpoints): ProviderEndpoints {
  return {
    chat: normalizeProtocolBaseUrl('chat', endpoints.chat),
    responses: normalizeProtocolBaseUrl('responses', endpoints.responses),
    anthropic: normalizeProtocolBaseUrl('anthropic', endpoints.anthropic),
    gemini: normalizeProtocolBaseUrl('gemini', endpoints.gemini),
  };
}

export function buildModelsListUrl(protocol: WireProtocol, baseUrl: string, apiKey: string): string {
  const clean = normalizeProtocolBaseUrl(protocol, baseUrl);
  if (!clean) return '';

  if (protocol === 'anthropic') {
    return clean.endsWith('/v1') ? `${clean}/models` : `${clean}/v1/models`;
  }

  if (protocol === 'gemini') {
    const hasPath = (() => {
      try {
        const u = new URL(clean);
        return u.pathname && u.pathname !== '/';
      } catch {
        return false;
      }
    })();
    const base = hasPath ? clean : `${clean}/v1beta`;
    return `${base}/models${apiKey ? `?key=${encodeURIComponent(apiKey)}` : ''}`;
  }

  // OpenAI Chat / Responses / Ollama compatible
  return `${clean}/models`;
}

/**
 * Infers a maker group label strictly for UI grouping of already-fetched models.
 */
export function inferMakerLabel(modelId: string): string {
  const lower = modelId.toLowerCase();
  if (lower.includes('claude') || lower.startsWith('anthropic/')) return 'Anthropic';
  if (lower.includes('gpt') || /^o[1-9]\b|^o[1-9]-/.test(lower) || lower.startsWith('openai/')) return 'OpenAI';
  if (lower.includes('gemini') || lower.startsWith('google/')) return 'Google';
  if (lower.includes('deepseek')) return 'DeepSeek';
  if (lower.includes('qwen')) return 'Qwen';
  if (lower.includes('glm')) return 'Zhipu';
  if (lower.includes('kimi') || lower.includes('moonshot')) return 'Moonshot';
  if (lower.includes('minimax')) return 'MiniMax';
  if (lower.includes('grok')) return 'xAI';
  if (lower.includes('mistral') || lower.includes('codestral')) return 'Mistral';
  if (lower.includes('llama')) return 'Meta';
  return 'Other';
}
