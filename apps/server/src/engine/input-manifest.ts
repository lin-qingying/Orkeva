import { isContextEdge, type CompiledContext, type Graph, type GraphNode, type NodeInputManifest, type VerifySuccessReceipt } from '@orkeva/shared';

export const IMAGE_CONTEXT_PREFIX_LENGTH = 1200;
const MAX_OBSERVATIONS = 128;

export function createInputManifest(graph: Graph, node: GraphNode, released?: VerifySuccessReceipt): NodeInputManifest {
  return {
    version: 1,
    declared: {
      nodeInstruction: true,
      inheritGoal: node.config.inheritGoal,
      edges: graph.edges.filter((edge) => edge.target === node.id).map((edge) => ({
        edgeId: edge.id,
        sourceNodeId: edge.source,
        requestedMode: edge.payloadMode,
        kind: edge.edgeKind ?? 'context',
        enabled: edge.enabled !== false,
        consideredByCompiler: isContextEdge(edge) && node.reviewDocumentInput?.waitFor?.edgeId !== edge.id,
        ...(released && node.reviewDocumentInput?.waitFor?.edgeId === edge.id ? { orderRelease: released } : {}),
      })),
    },
    resolved: [],
    handoffs: [],
    sent: 'not-instrumented',
    observations: [],
    unlistedObservationCount: 0,
  };
}

export function imageTextCoverage(slices: CompiledContext['slices']) {
  let remaining = IMAGE_CONTEXT_PREFIX_LENGTH;
  return slices.map(({ edgeId, content }, index) => {
    if (index > 0) remaining -= 1; // The image adapter input joins these slices with newlines.
    const coverage = content.length === 0 || remaining <= 0 ? 'omitted'
      : content.length <= remaining ? 'complete' : 'prefix';
    remaining -= content.length;
    return { edgeId, coverage } as const;
  });
}

export function recordInputObservation(
  manifest: NodeInputManifest,
  observation: NodeInputManifest['observations'][number],
): boolean {
  if (manifest.observations.length < MAX_OBSERVATIONS) {
    manifest.observations.push(observation);
    return true;
  }
  manifest.unlistedObservationCount++;
  return false;
}
