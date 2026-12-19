import type { NetworkProbeResult, NetworkSettings, ProviderProxyMode } from '@orkeva/shared';
import { Agent, ProxyAgent, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici';
import { NETWORK_DIAGNOSTICS, networkDiagnosticOrigin, networkErrorDiagnostic } from './network-diagnostics.js';

export interface OutboundProxyOverride {
  proxyMode?: ProviderProxyMode;
  proxyUrl?: string;
}

// Reuse Keep-Alive dispatchers by (proxyUrl, tlsSkipVerify) so we never leak sockets
// or close a dispatcher while an SSE stream body is still reading!
const dispatcherCache = new Map<string, ProxyAgent | Agent>();

function getCachedDispatcher(proxyUrl: string | null, tlsSkipVerify: boolean): ProxyAgent | Agent | undefined {
  if (proxyUrl) {
    if (/^socks5h?:\/\//i.test(proxyUrl)) {
      throw new Error(NETWORK_DIAGNOSTICS.socksProxy);
    }
    if (!/^https?:\/\//i.test(proxyUrl)) {
      throw new Error(NETWORK_DIAGNOSTICS.invalidProxy);
    }
    const key = `proxy:${proxyUrl}|tls:${tlsSkipVerify ? 'skip' : 'verify'}`;
    let existing = dispatcherCache.get(key);
    if (!existing) {
      existing = new ProxyAgent({
        uri: proxyUrl,
        requestTls: tlsSkipVerify ? { rejectUnauthorized: false } : undefined,
      });
      dispatcherCache.set(key, existing);
    }
    return existing;
  }

  if (tlsSkipVerify) {
    const key = 'direct|tls:skip';
    let existing = dispatcherCache.get(key);
    if (!existing) {
      existing = new Agent({ connect: { rejectUnauthorized: false } });
      dispatcherCache.set(key, existing);
    }
    return existing;
  }

  return undefined;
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

/** Resolve the actual connection settings. Never put this value in a diagnostic. */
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
    abortSignal?: { aborted: boolean };
    /** Observes only a normally invoked local fetch, before awaiting network response. */
    onLocalFetchStart?: () => void;
    /** When true, keeps timeout + abort guard active through body read until caller invokes `clearGuard()`. */
    keepGuardForBody?: boolean;
  },
) {
  if (options.abortSignal?.aborted) {
    throw new Error(NETWORK_DIAGNOSTICS.cancelled);
  }

  const effectiveProxy = resolveEffectiveProxy(
    targetUrl,
    options.globalNetwork,
    options.providerOverride,
  );
  const timeoutMs = options.timeoutMs ?? options.globalNetwork.defaultTimeoutMs ?? 60000;
  const controller = new AbortController();
  let cleared = false;
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);

  // Bridge external cooperative abortSignal so clicking Stop immediately cancels in-flight requests!
  const abortPoll = options.abortSignal
    ? setInterval(() => {
        if (options.abortSignal?.aborted) {
          controller.abort(new Error(NETWORK_DIAGNOSTICS.cancelled));
        }
      }, 120)
    : null;

  const clearGuard = () => {
    if (cleared) return;
    cleared = true;
    clearTimeout(timer);
    if (abortPoll) clearInterval(abortPoll);
  };

  try {
    const dispatcher = getCachedDispatcher(effectiveProxy, Boolean(options.globalNetwork.tlsSkipVerify));
    const pending = undiciFetch(targetUrl, {
      ...init,
      dispatcher,
      signal: controller.signal,
    });
    if (options.onLocalFetchStart && !options.abortSignal?.aborted) {
      try {
        options.onLocalFetchStart();
      } catch {
        // Optional local evidence cannot change dispatch, response or retries.
      }
    }
    const response = await pending;
    if (!options.keepGuardForBody) clearGuard();
    return { response, effectiveProxy: effectiveProxy ? networkDiagnosticOrigin(effectiveProxy) : null, clearGuard };
  } catch (err) {
    clearGuard();
    throw new Error(networkErrorDiagnostic(controller.signal.aborted ? controller.signal.reason : err));
  }
}

export async function probeOutboundNetwork(
  targetUrl: string,
  globalNetwork: NetworkSettings,
): Promise<NetworkProbeResult> {
  const cleanTarget = targetUrl.trim() || 'https://api.openai.com';
  const startedAt = Date.now();
  const safeTarget = networkDiagnosticOrigin(cleanTarget);
  const proxyUrl = resolveEffectiveProxy(cleanTarget, globalNetwork);
  const effectiveProxy = proxyUrl ? networkDiagnosticOrigin(proxyUrl) : null;

  try {
    const { response } = await outboundFetch(
      cleanTarget,
      { method: 'HEAD' },
      { globalNetwork, timeoutMs: Math.min(10000, globalNetwork.defaultTimeoutMs) },
    );
    const latencyMs = Date.now() - startedAt;
    return {
      ok: true,
      targetUrl: safeTarget,
      effectiveProxy,
      latencyMs,
      statusCode: response.status,
      message: `HTTP ${response.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      targetUrl: safeTarget,
      effectiveProxy,
      latencyMs: Date.now() - startedAt,
      message: networkErrorDiagnostic(err),
    };
  }
}
