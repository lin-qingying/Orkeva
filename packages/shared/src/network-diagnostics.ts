// URL is available in supported Node and browser runtimes. Declare only what is
// needed here; bringing all DOM globals into this shared source changes Node stream types.
const WhatwgURL = (globalThis as typeof globalThis & {
  URL: new (input: string) => { readonly host: string; readonly protocol: string };
}).URL;

/**
 * Display/reporting only. Never pass this value back to the request layer.
 * Credentials can be in userinfo, arbitrary query fields, fragments or paths.
 * Dropping every non-origin component avoids depending on a list of key names.
 */
export function networkDiagnosticOrigin(raw: string): string {
  if (typeof raw !== 'string') return '[invalid URL]';
  if (!raw.trim()) return '';
  try {
    const url = new WhatwgURL(raw);
    if (url.host && ['https:', 'http:', 'socks5:', 'socks5h:'].includes(url.protocol)) {
      return `${url.protocol}//${url.host}`;
    }
  } catch {
    // Invalid URL errors may contain the original (credential-bearing) input.
  }
  return '[invalid URL]';
}

// Shared diagnostic vocabulary: a historical/local UI result must not echo
// arbitrary exception text or credential-bearing request material.
export const NETWORK_DIAGNOSTICS = {
  cancelled: 'Execution aborted',
  invalidUrl: 'Invalid network URL',
  invalidProxy: 'Invalid proxy address; use an HTTP/HTTPS proxy.',
  socksProxy: 'SOCKS5 proxy is not supported; use an HTTP/HTTPS proxy.',
  fetchFailed: 'Network fetch failed',
  historicalFailure: 'Previous provider check failed; run the check again for details.',
} as const;

const TRANSPORT_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH',
  'EHOSTUNREACH', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_SOCKET',
]);
const SAFE_MESSAGES = new Set<string>([
  ...Object.values(NETWORK_DIAGNOSTICS),
  ...Array.from(TRANSPORT_CODES, (code) => `${NETWORK_DIAGNOSTICS.fetchFailed} (${code})`),
]);

export function isTrustedNetworkDiagnostic(message: string): boolean {
  return SAFE_MESSAGES.has(message) || /^Request timed out after \d{1,6}ms$/.test(message);
}

export function isKnownNetworkTransportCode(code: string): boolean {
  return TRANSPORT_CODES.has(code);
}
