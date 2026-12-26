import {
  isTrustedNetworkDiagnostic, ToolNodeSnapshotSchema,
  type GraphNode, type ToolNodeConfig, type ToolNodeSnapshot,
} from '@orkeva/shared';

type ResponseMetadata = { httpStatus?: number; latencyMs?: number };
export type HttpResponseResult =
  | { kind: 'idle' }
  | { kind: 'running' }
  | ({ kind: 'body'; body: string } & ResponseMetadata)
  | ({ kind: 'empty' } & ResponseMetadata)
  | ({ kind: 'failed'; detail?: string } & ResponseMetadata)
  | ({ kind: 'unconfirmed'; preview?: string } & ResponseMetadata);

function metadata(snapshot: ToolNodeSnapshot): ResponseMetadata {
  return {
    httpStatus: Number.isInteger(snapshot.httpStatus) && snapshot.httpStatus! >= 100 && snapshot.httpStatus! <= 599
      ? snapshot.httpStatus : undefined,
    latencyMs: Number.isInteger(snapshot.latencyMs) && snapshot.latencyMs! >= 0 ? snapshot.latencyMs : undefined,
  };
}

/** The runtime explicitly produces a string (including '') for a successful
 * HTTP response. Neither the currently edited method nor a missing legacy
 * preview proves that the received response had no body. */
export function httpResponseResult(snapshot: ToolNodeSnapshot | undefined): HttpResponseResult {
  if (!snapshot) return { kind: 'idle' };
  if (snapshot.status === 'running') return { kind: 'running' };
  const meta = metadata(snapshot);
  if (snapshot.status === 'error') {
    const detail = snapshot.error === 'Missing URL' ||
      (snapshot.error && (isTrustedNetworkDiagnostic(snapshot.error) ||
        (meta.httpStatus === undefined && /^HTTP [1-5]\d\d$/.test(snapshot.error)))) ? snapshot.error : undefined;
    return { kind: 'failed', ...meta, detail };
  }
  const evidence = snapshot.httpStatus !== undefined || snapshot.latencyMs !== undefined ||
    snapshot.responsePreview !== undefined || snapshot.responseHeaders !== undefined || snapshot.error !== undefined;
  if (snapshot.status === 'idle' && !evidence) return { kind: 'idle' };
  const confirmed = snapshot.status === 'ok' && meta.httpStatus !== undefined &&
    meta.httpStatus >= 200 && meta.httpStatus < 300 && snapshot.error === undefined;
  if (confirmed && typeof snapshot.responsePreview === 'string') {
    return snapshot.responsePreview === ''
      ? { kind: 'empty', ...meta }
      : { kind: 'body', ...meta, body: snapshot.responsePreview };
  }
  // Preserve a readable historical preview, without claiming that its
  // missing/mismatched status or missing completion was confirmed.
  return { kind: 'unconfirmed', ...meta,
    preview: snapshot.status === 'ok' && snapshot.error === undefined &&
      (meta.httpStatus === undefined || (meta.httpStatus >= 200 && meta.httpStatus < 300)) &&
      typeof snapshot.responsePreview === 'string' && snapshot.responsePreview.length > 0
      ? snapshot.responsePreview : undefined };
}

export function httpResultHasRecord(result: HttpResponseResult): boolean {
  return result.kind !== 'idle' && result.kind !== 'running';
}

export function httpResponseStateText(result: HttpResponseResult, isZh: boolean): string | undefined {
  switch (result.kind) {
    case 'idle': return isZh ? '尚未发送请求。' : 'No request sent yet.';
    case 'running': return isZh ? '请求处理中…' : 'Request in progress…';
    case 'empty': return isZh ? '已收到响应（无响应正文）。' : 'Response received (no response body).';
    case 'failed': return isZh ? '请求失败。' : 'Request failed.';
    case 'unconfirmed': return isZh ? '响应记录不完整，无法确认正文。' : 'Incomplete response record; body unconfirmed.';
    case 'body': return undefined;
  }
}

export function httpResponseMetaText(result: HttpResponseResult): string | undefined {
  if (!('httpStatus' in result)) return undefined;
  const parts: string[] = [];
  if (result.httpStatus !== undefined) parts.push('HTTP ' + result.httpStatus);
  if (result.latencyMs !== undefined) parts.push(result.latencyMs + 'ms');
  return parts.length ? parts.join(' · ') : undefined;
}

/** The run endpoint for HTTP completes with an explicit terminal snapshot.
 * Schema defaults alone cannot turn a missing receipt into a confirmation. */
export function httpTerminalReceipt(value: unknown): ToolNodeSnapshot | undefined {
  if (!value || typeof value !== 'object' || !('status' in value) ||
      (value.status !== 'ok' && value.status !== 'error')) return undefined;
  const parsed = ToolNodeSnapshotSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

const sortedEntries = (value: Record<string, string> | undefined) =>
  Object.entries(value ?? {}).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);

// These identities are in-memory equality only. They are never displayed,
// persisted, logged, or sent anywhere.
export function httpRequestIdentity(config: ToolNodeConfig | undefined): string | undefined {
  if (config?.toolKind !== 'http_client') return undefined;
  return JSON.stringify([config.method ?? 'GET', config.url ?? '', sortedEntries(config.headers), config.body ?? '']);
}
export function httpSnapshotIdentity(snapshot: ToolNodeSnapshot | undefined): string {
  return snapshot ? JSON.stringify([snapshot.status, snapshot.updatedAt, snapshot.httpStatus,
    snapshot.latencyMs, snapshot.responsePreview, snapshot.error, sortedEntries(snapshot.responseHeaders),
    snapshot.responseHeaders !== undefined]) : '';
}

export type HttpReceiptOwner = {
  openingConfig?: string;
  submittedConfig?: string;
  priorSnapshot: string;
};

export function httpReceiptOwner(node: Pick<GraphNode, 'toolConfig' | 'toolSnapshot'>, submitted: ToolNodeConfig): HttpReceiptOwner {
  return { openingConfig: httpRequestIdentity(node.toolConfig), submittedConfig: httpRequestIdentity(submitted),
    priorSnapshot: httpSnapshotIdentity(node.toolSnapshot) };
}

/** A cloned PATCH/WS echo of the same prior result is harmless, but an
 * independently confirmed newer result or a different request must win. The
 * caller also checks the real task/graph/node/opening owner. */
export function ownsHttpReceipt(node: Pick<GraphNode, 'toolConfig' | 'toolSnapshot'>, owner: HttpReceiptOwner): boolean {
  const config = httpRequestIdentity(node.toolConfig);
  return config !== undefined && (config === owner.openingConfig || config === owner.submittedConfig) &&
    httpSnapshotIdentity(node.toolSnapshot) === owner.priorSnapshot;
}
