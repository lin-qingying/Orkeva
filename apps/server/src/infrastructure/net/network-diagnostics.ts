/**
 * Display/reporting only. Never pass this value back to the request layer.
 * Credentials can be in userinfo, arbitrary query fields, fragments or paths.
 * Dropping every non-origin component avoids depending on a list of key names.
 */
export function networkDiagnosticOrigin(raw: string): string {
  if (!raw.trim()) return '';
  try {
    const url = new URL(raw);
    if (url.host && ['https:', 'http:', 'socks5:', 'socks5h:'].includes(url.protocol)) {
      return `${url.protocol}//${url.host}`;
    }
  } catch {
    // Invalid URL errors may contain the original (credential-bearing) input.
  }
  return '[invalid URL]';
}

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

function trustedMessage(message: string): boolean {
  return SAFE_MESSAGES.has(message) || /^Request timed out after \d{1,6}ms$/.test(message);
}

/** Extract only known error categories, never raw exception messages, input or causes. */
export function networkErrorDiagnostic(error: unknown): string {
  if (error instanceof Error && trustedMessage(error.message)) return error.message;
  for (const detail of [error, error instanceof Error ? error.cause : undefined]) {
    if (!detail || typeof detail !== 'object' || !('code' in detail) || typeof detail.code !== 'string') continue;
    if (detail.code === 'ERR_INVALID_URL') return NETWORK_DIAGNOSTICS.invalidUrl;
    if (detail.code === 'UND_ERR_INVALID_ARG') return NETWORK_DIAGNOSTICS.invalidProxy;
    if (TRANSPORT_CODES.has(detail.code)) return `${NETWORK_DIAGNOSTICS.fetchFailed} (${detail.code})`;
  }
  return NETWORK_DIAGNOSTICS.fetchFailed;
}

/** A failed upstream body/HTTP reason phrase can echo arbitrary request secrets. */
export function httpFailureDiagnostic(response: { status: number; body: ReadableStream | null }): string {
  void response.body?.cancel().catch(() => {});
  return `HTTP ${response.status}`;
}

/** UI metadata is not an unrestricted copy of upstream Set-Cookie/auth/location headers. */
export function diagnosticResponseHeaders(headers: { get(name: string): string | null }): Record<string, string> {
  const metadata: Record<string, string> = {};
  const mediaType = headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (mediaType && /^[a-z0-9!#export function storedProbeDiagnostic^_.+-]+\/[a-z0-9!#export function storedProbeDiagnostic^_.+-]+$/.test(mediaType)) {
    metadata['content-type'] = mediaType;
  }
  const contentLength = headers.get('content-length');
  if (contentLength && /^\d{1,20}$/.test(contentLength)) metadata['content-length'] = contentLength;
  return metadata;
}

export function storedProbeDiagnostic(message: string | undefined): string | undefined {
  if (!message || trustedMessage(message)) return message;
  const status = /^HTTP ([1-5]\d\d)(?:$|[:\s])/.exec(message)?.[1];
  return status ? `HTTP ${status}` : NETWORK_DIAGNOSTICS.historicalFailure;
}
