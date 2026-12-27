// Kept in shared so browser previews and the model context compiler use the same policy.
export { networkDiagnosticOrigin } from '@orkeva/shared';

import { NETWORK_DIAGNOSTICS, isKnownNetworkTransportCode, isTrustedNetworkDiagnostic } from '@orkeva/shared';
export { NETWORK_DIAGNOSTICS } from '@orkeva/shared';

/** Extract only known error categories, never raw exception messages, input or causes. */
export function networkErrorDiagnostic(error: unknown): string {
  if (error instanceof Error && isTrustedNetworkDiagnostic(error.message)) return error.message;
  for (const detail of [error, error instanceof Error ? error.cause : undefined]) {
    if (!detail || typeof detail !== 'object' || !('code' in detail) || typeof detail.code !== 'string') continue;
    if (detail.code === 'ERR_INVALID_URL') return NETWORK_DIAGNOSTICS.invalidUrl;
    if (detail.code === 'UND_ERR_INVALID_ARG') return NETWORK_DIAGNOSTICS.invalidProxy;
    if (isKnownNetworkTransportCode(detail.code)) return `${NETWORK_DIAGNOSTICS.fetchFailed} (${detail.code})`;
  }
  return NETWORK_DIAGNOSTICS.fetchFailed;
}

/** A failed upstream body/HTTP reason phrase can echo arbitrary request secrets. */
export function httpFailureDiagnostic(response: { status: number; body: { cancel(): Promise<void> } | null }): string {
  void response.body?.cancel().catch(() => {});
  return `HTTP ${response.status}`;
}

export function storedProbeDiagnostic(message: string | undefined): string | undefined {
  if (!message || isTrustedNetworkDiagnostic(message)) return message;
  const status = /^HTTP ([1-5]\d\d)(?:$|[:\s])/.exec(message)?.[1];
  return status ? `HTTP ${status}` : NETWORK_DIAGNOSTICS.historicalFailure;
}
