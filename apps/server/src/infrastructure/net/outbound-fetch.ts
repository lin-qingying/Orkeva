import type { NetworkProbeResult, NetworkSettings, ProviderProxyMode } from '@orkeva/shared';
import { Agent, ProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';

export interface OutboundProxyOverride {
  proxyMode?: ProviderProxyMode;
  proxyUrl?: string;
}

function hostMatchesNoProxy(hostname: string, noProxyCsv: string): boolean {
  const host = hostname.toLowerCase();
  const entries = noProxyCsv
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  for (const raw of entries) {
    if (raw === '*') return true;
    const clean = raw.replace(/^\*\./, '.');
    if (clean.startsWith('.')) {
      if (host === clean.slice(1) || host.endsWith(clean)) return true;
    } else if (host === clean) {
      return true;
    }
  }
  return false;
}

function readSystemProxyEnv(protocol: string): string {
  const isHttps = protocol === 'https:';
  const candidates = isHttps
    ? [process.env.HTTPS_PROXY, process.env.https_proxy, process.env.ALL_PROXY, process.env.all_proxy]
    : [process.env.HTTP_PROXY, process.env.http_proxy, process.env.ALL_PROXY, process.env.all_proxy];
  return candidates.find((v) => Boolean(v && v.trim()))?.trim() ?? '';
}

export function resolveEffectiveProxy(
  targetUrl: string,
  globalNetwork: NetworkSettings,
  override?: OutboundProxyOverride,
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return null;
  }

  if (override?.proxyMode === 'direct') return null;

  if (override?.proxyMode === 'custom') {
    const custom = override.proxyUrl?.trim();
    return custom || null;
  }

  if (hostMatchesNoProxy(parsed.hostname, globalNetwork.noProxy)) {
    return null;
  }

  if (globalNetwork.proxyMode === 'direct') return null;

  if (globalNetwork.proxyMode === 'manual') {
    const manual = globalNetwork.proxyUrl.trim();
    return manual || null;
  }

  // system mode
  const envProxy = readSystemProxyEnv(parsed.protocol);
  return envProxy || null;
}

export async function outboundFetch(
  targetUrl: string,
  init: Omit<UndiciRequestInit, 'dispatcher'>,
  options: {
    globalNetwork: NetworkSettings;
    providerOverride?: OutboundProxyOverride;
    timeoutMs?: number;
  },
) {
  const effectiveProxy = resolveEffectiveProxy(
    targetUrl,
    options.globalNetwork,
    options.providerOverride,
  );
  const timeoutMs = options.timeoutMs ?? options.globalNetwork.defaultTimeoutMs ?? 60000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let dispatcher: ProxyAgent | Agent | undefined;
  try {
    if (effectiveProxy && /^https?:\/\//i.test(effectiveProxy)) {
      dispatcher = new ProxyAgent({
        uri: effectiveProxy,
        requestTls: options.globalNetwork.tlsSkipVerify
          ? { rejectUnauthorized: false }
          : undefined,
      });
    } else if (options.globalNetwork.tlsSkipVerify) {
      dispatcher = new Agent({
        connect: { rejectUnauthorized: false },
      });
    }

    const response = await undiciFetch(targetUrl, {
      ...init,
      dispatcher,
      signal: controller.signal,
    });
    return { response, effectiveProxy };
  } finally {
    clearTimeout(timer);
    if (dispatcher) {
      void dispatcher.close().catch(() => {});
    }
  }
}

export async function probeOutboundNetwork(
  targetUrl: string,
  globalNetwork: NetworkSettings,
): Promise<NetworkProbeResult> {
  const cleanTarget = targetUrl.trim() || 'https://api.openai.com';
  const startedAt = Date.now();
  const effectiveProxy = resolveEffectiveProxy(cleanTarget, globalNetwork);

  try {
    const { response } = await outboundFetch(
      cleanTarget,
      { method: 'HEAD' },
      { globalNetwork, timeoutMs: Math.min(10000, globalNetwork.defaultTimeoutMs) },
    );
    const latencyMs = Date.now() - startedAt;
    // Any HTTP response (including 401/403/404/405) proves TCP+TLS+Proxy reachability
    return {
      ok: true,
      targetUrl: cleanTarget,
      effectiveProxy,
      latencyMs,
      statusCode: response.status,
      message: `HTTP ${response.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      targetUrl: cleanTarget,
      effectiveProxy,
      latencyMs: Date.now() - startedAt,
      message: err instanceof Error ? err.message : 'Connection failed',
    };
  }
}
