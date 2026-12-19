import { ResolvedAutoFileReadsSchema, VerifySuccessReceiptSchema, isContextEdge, type NodeInputManifest, type Run } from '@orkeva/shared';

type DeclaredEdge = NodeInputManifest['declared']['edges'][number];
type Resolution = NodeInputManifest['resolved'][number];
type Row =
  | { edgeId: string; state: 'unverifiable'; declared?: DeclaredEdge }
  | { edgeId: string; state: 'disabled' | 'lineage' | 'not-recorded' | 'order-only'; declared: DeclaredEdge }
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

  if (projection === 'verification-result-v1') return mode === 'summary' && resolution.compiler === 'included' &&
    !!resolution.proof?.batchId && !!resolution.proof.sourceRunId && resolution.proof.output === 'verification' && resolution.proof.port === 'proof';
  if (resolution.proof !== undefined) return false;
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

function matchesFixedDocument(declared: DeclaredEdge, resolved: Resolution): boolean {
  const version = resolved.entityRevisionVersion;
  return resolved.fixedDocumentPort === 'required-document' &&
    declared.kind === 'context' && declared.enabled && declared.requestedMode === 'full' &&
    resolved.projection === 'entity-detail' && resolved.compiler === 'included' &&
    resolved.entityUsesUnversionedValue === false && resolved.entityProjectionClipped !== true &&
    Boolean(resolved.entityRevisionId?.trim()) && typeof version === 'number' &&
    Number.isSafeInteger(version) && version > 0;
}

/** Associate a declaration with only the metadata in its own saved attempt. */
export function savedInputProvenance(run: Run): Row[] {
  const manifest = run.inputManifest;
  if (manifest?.version !== 1) return [];
  const resolutions = indexUnique(manifest.resolved);
  const slices = indexUnique(run.compiledContext.slices);
  const markedCount = manifest.resolved.filter((entry) => entry.fixedDocumentPort !== undefined).length;
  return [...indexUnique(manifest.declared.edges)].map(([edgeId, declared]): Row => {
    if (!declared) return { edgeId, state: 'unverifiable' };
    const resolved = resolutions.get(edgeId);
    const slice = slices.get(edgeId);
    const unverifiable = { edgeId, state: 'unverifiable' as const, declared };
    if (declared.orderRelease !== undefined) {
      const receipt = VerifySuccessReceiptSchema.safeParse(declared.orderRelease);
      if (!receipt.success || receipt.data.sourceNodeId !== declared.sourceNodeId ||
        receipt.data.sourceRunId === run.id || declared.sourceNodeId === run.nodeId || !declared.enabled ||
        declared.kind !== 'context' || declared.requestedMode !== 'summary' || declared.consideredByCompiler ||
        resolved !== undefined || slice !== undefined || run.compiledContext.nodeId !== run.nodeId || markedCount !== 1 ||
        manifest.declared.edges.filter(e => e.orderRelease !== undefined).length !== 1 ||
        manifest.declared.edges.filter(e => isContextEdge({edgeKind:e.kind, enabled:e.enabled})).length !== 2 ||
        manifest.resolved.some(e => e.proof !== undefined) ||
        run.compiledContext.slices.some(s => s.sourceNodeId === declared.sourceNodeId)) return unverifiable;
      return { edgeId, state: 'order-only', declared };
    }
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
    if (resolved.autoFileReads !== undefined) {
      const refs = ResolvedAutoFileReadsSchema.safeParse(resolved.autoFileReads);
      if (!refs.success || !refs.data.producerRunId.trim() || refs.data.producerRunId === run.id ||
        refs.data.producerRunId.startsWith('run_preview_') || declared.sourceNodeId === run.nodeId ||
        resolved.projection !== 'files' || resolved.compiler !== 'included') return unverifiable;
    }
    if (resolved.proof && (declared.kind !== 'context' || !declared.enabled ||
      manifest.resolved.filter((entry) => entry.proof !== undefined).length !== 1 ||
      manifest.resolved.filter((entry) => entry.fixedDocumentPort === 'required-document').length !== 1 ||
      manifest.declared.edges.filter((e) => isContextEdge({edgeKind:e.kind,enabled:e.enabled})).length !== 2 ||
      !resolved.proof.approvedRevision)) return unverifiable;
    if (resolved.fixedDocumentPort !== undefined) {
      // The owning Review has only one fixed input. Its compiler rejects another
      // active context-bearing route from this source to this target. Every
      // declaration/slice here belongs to this same archived target, never the live graph.
      const sharedSource = (other: { edgeId: string; sourceNodeId: string }) =>
        other.edgeId !== edgeId && other.sourceNodeId === declared.sourceNodeId;
      if (!edgeId.trim() || !declared.sourceNodeId.trim() || !run.nodeId.trim() ||
        markedCount !== 1 || !matchesFixedDocument(declared, resolved) ||
        manifest.declared.edges.some((other) => sharedSource(other) &&
          isContextEdge({ edgeKind: other.kind, enabled: other.enabled })) ||
        run.compiledContext.slices.some(sharedSource)) {
        return unverifiable;
      }
    }
    // An omitted input has a saved resolution, not a compiled slice.
    if (resolved.compiler === 'budget-omitted') {
      if (slice) return unverifiable;
      return { edgeId, state: 'recorded', declared, resolved };
    }
    if (!slice || slice.truncated !== (resolved.compiler === 'budget-truncated')) return unverifiable;
    return { edgeId, state: 'recorded', declared, resolved, sourceTitle: slice.sourceTitle || undefined };
  });
}

/** Missing historical metadata never proves what the live graph or adapter did. */
export function savedFixedDocumentPortStatus(run: Run, provenance?: readonly Row[]) {
  const manifest = run.inputManifest;
  const markers = manifest?.version === 1
    ? manifest.resolved.filter((entry) => entry.fixedDocumentPort !== undefined) : [];
  if (markers.length === 0) return 'not-recorded';
  if (markers.length === 1 && (provenance ?? savedInputProvenance(run)).some((row) =>
    row.state === 'recorded' && row.resolved === markers[0])) return 'recorded';
  return 'unverifiable';
}
