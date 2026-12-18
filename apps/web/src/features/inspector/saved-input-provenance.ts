import { isContextEdge, type NodeInputManifest, type Run } from '@orkeva/shared';

type DeclaredEdge = NodeInputManifest['declared']['edges'][number];
type Resolution = NodeInputManifest['resolved'][number];
type Row =
  | { edgeId: string; state: 'unverifiable'; declared?: DeclaredEdge }
  | { edgeId: string; state: 'disabled' | 'lineage' | 'not-recorded'; declared: DeclaredEdge }
  | { edgeId: string; state: 'recorded'; declared: DeclaredEdge; resolved: Resolution; sourceTitle?: string };

function indexUnique<T extends { edgeId: string }>(entries: readonly T[]): Map<string, T | null> {
  // null means there is a record, but it is not unique. Never pick a winner.
  const index = new Map<string, T | null>();
  for (const entry of entries) index.set(entry.edgeId, index.has(entry.edgeId) ? null : entry);
  return index;
}

/** The compiler can substitute a source-specific view before interpreting the edge mode. */
function matchesProjection(mode: DeclaredEdge['requestedMode'], resolution: Resolution): boolean {
  const projection = resolution.projection;
  const isEntity = projection === 'entity-summary' || projection === 'entity-detail';
  if (resolution.traceRunId !== undefined && projection !== 'full') return false;
  const hasEntityId = resolution.entityRevisionId !== undefined;
  const hasEntityVersion = resolution.entityRevisionVersion !== undefined;
  if (hasEntityId !== hasEntityVersion || (!isEntity && (hasEntityId || resolution.entityUsesUnversionedValue))
    || (resolution.entityProjectionClipped && projection !== 'entity-summary')) return false;

  switch (projection) {
    case 'tool-snapshot':
    case 'decision':
    case 'goal':
    case 'awaiting-artifact':
      return true;
    case 'entity-summary':
      return mode === 'summary';
    case 'entity-detail':
      return mode !== 'summary';
    case 'summary-fallback':
      return mode === 'diff' || mode === 'files' || mode === 'error';
    default:
      return projection === mode;
  }
}

/** Associate a declaration with only the metadata in its own saved attempt. */
export function savedInputProvenance(run: Run): Row[] {
  const manifest = run.inputManifest;
  if (manifest?.version !== 1) return [];
  const resolutions = indexUnique(manifest.resolved);
  const slices = indexUnique(run.compiledContext.slices);
  return [...indexUnique(manifest.declared.edges)].map(([edgeId, declared]): Row => {
    if (!declared) return { edgeId, state: 'unverifiable' };
    const resolved = resolutions.get(edgeId);
    const slice = slices.get(edgeId);
    const unverifiable = { edgeId, state: 'unverifiable' as const, declared };
    const considered = isContextEdge({ edgeKind: declared.kind, enabled: declared.enabled });
    if (resolved === null || slice === null || run.compiledContext.nodeId !== run.nodeId
      || declared.consideredByCompiler !== considered
      || (slice && (slice.sourceNodeId !== declared.sourceNodeId || slice.mode !== declared.requestedMode))) {
      return unverifiable;
    }
    if (!considered) {
      if (slice || resolved) return unverifiable;
      return { edgeId, state: declared.enabled ? 'lineage' : 'disabled', declared };
    }
    if (!resolved) return { edgeId, state: 'not-recorded', declared };
    if (!matchesProjection(declared.requestedMode, resolved)) return unverifiable;
    // An omitted input has a saved resolution, not a compiled slice.
    if (resolved.compiler === 'budget-omitted') {
      if (slice) return unverifiable;
      return { edgeId, state: 'recorded', declared, resolved };
    }
    if (!slice || slice.truncated !== (resolved.compiler === 'budget-truncated')) return unverifiable;
    return { edgeId, state: 'recorded', declared, resolved, sourceTitle: slice.sourceTitle || undefined };
  });
}
