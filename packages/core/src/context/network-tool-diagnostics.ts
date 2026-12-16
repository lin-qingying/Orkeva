import type { EdgePayloadMode, GraphNode, ToolNodeSnapshot } from '@orkeva/shared';

type ModelSnapshotUse = EdgePayloadMode | 'inspect';

/** Older graphs do not always carry nodeKind or the original tool configuration. */
export function isLiveToolNode(node: GraphNode): boolean {
  return node.type === 'tool' || node.nodeKind === 'tool' || !!node.toolConfig;
}

/**
 * Tool snapshots can contain explicitly requested local debugging data.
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
  const diagnostics = use === 'summary' || use === 'inspect' || use === 'error' || use === 'full';
  if (config.toolKind !== 'http_client' && config.toolKind !== 'browser') {
    // Never spread the snapshot: a saved tool can have fields from an earlier configuration.
    const visible: ToolNodeSnapshot = {
      status: state, ports: [], logTail: [], consoleErrors: [], networkErrors: [],
    };
    if (!diagnostics) return visible;
    if (state === 'error' || snapshot.error) visible.error = 'Tool reported an error';
    if (config.toolKind === 'terminal') {
      if (Number.isSafeInteger(snapshot.exitCode)) visible.exitCode = snapshot.exitCode;
      if (Array.isArray(snapshot.ports)) {
        visible.ports = snapshot.ports.filter(port => Number.isInteger(port) && port > 0 && port <= 65535);
      }
      if (use === 'full' && Array.isArray(snapshot.logTail)) visible.logTail = snapshot.logTail.slice(-40);
    }
    if (config.toolKind === 'database') {
      const rows = Array.isArray(snapshot.rows) ? snapshot.rows : [];
      const { rowCount } = snapshot;
      if (snapshot.rowsTruncated === true) {
        visible.rowsTruncated = true;
      } else {
        visible.rowCount = rowCount != null && Number.isSafeInteger(rowCount) && rowCount >= 0
          ? rowCount : rows.length;
      }
      if (use === 'full') {
        visible.tables = snapshot.tables;
        visible.columns = snapshot.columns;
        visible.rows = rows.slice(0, 25);
      }
    }
    return visible;
  }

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
