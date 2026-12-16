import type { EdgePayloadMode, GraphNode, ToolNodeSnapshot } from '@orkeva/shared';

type ModelSnapshotUse = EdgePayloadMode | 'inspect';

/**
 * Network tool snapshots can contain explicitly requested local debugging data.
 * Project allowed fields at the model boundary instead of removing those details
 * from the UI snapshot. Historical failures are untrusted, too.
 */
export function projectToolSnapshotForModel(
  config: GraphNode['toolConfig'],
  snapshot: GraphNode['toolSnapshot'],
  use: ModelSnapshotUse,
): ToolNodeSnapshot | undefined {
  if (!snapshot) return undefined;
  const state = ['idle', 'running', 'ok', 'error'].includes(snapshot.status) ? snapshot.status : 'idle';
  if (!config) {
    // Without live-tool metadata the origin and purpose of an old snapshot are unknown.
    return { status: state, ports: [], logTail: [], consoleErrors: [], networkErrors: [] };
  }
  if (config.toolKind !== 'http_client' && config.toolKind !== 'browser') return snapshot;

  const diagnostics = use !== 'files' && use !== 'diff';
  const { httpStatus, latencyMs, screenshotUrl, responsePreview } = snapshot;
  const consoleCount = Array.isArray(snapshot.consoleErrors) ? snapshot.consoleErrors.length : 0;
  const networkCount = Array.isArray(snapshot.networkErrors) ? snapshot.networkErrors.length : 0;
  const status = httpStatus != null && Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599
    ? httpStatus
    : undefined;
  const useResponse = use === 'full' && config.toolKind === 'http_client' &&
    state === 'ok' && !snapshot.error && status != null && status >= 200 && status < 300;
  const screenshot = config.toolKind === 'browser' && (use === 'full' || use === 'files') &&
    typeof screenshotUrl === 'string' &&
    /^\/api\/assets\/(?!\.{1,2}\/)[a-z0-9._-]+\/(?!\.{1,2}$)[a-z0-9._-]+$/i.test(screenshotUrl)
    ? screenshotUrl
    : undefined;
  const error = diagnostics && (state === 'error' || Boolean(snapshot.error))
    ? status != null && status >= 400
      ? `HTTP ${status}`
      : config.toolKind === 'browser' ? 'Browser probe reported an error' : 'HTTP request failed'
    : undefined;

  return {
    status: state,
    httpStatus: diagnostics ? status : undefined,
    latencyMs: diagnostics && latencyMs != null && Number.isInteger(latencyMs) && latencyMs >= 0 ? latencyMs : undefined,
    ports: [],
    logTail: [],
    consoleErrors: diagnostics && config.toolKind === 'browser' && consoleCount
      ? [`${consoleCount} console error(s)`]
      : [],
    networkErrors: diagnostics && networkCount ? [`${networkCount} network error(s)`] : [],
    screenshotUrl: screenshot,
    responsePreview: useResponse && typeof responsePreview === 'string' ? responsePreview.slice(0, 6000) : undefined,
    error,
  };
}
