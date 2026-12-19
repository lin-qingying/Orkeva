import { isContextEdge, ReviewDocumentInputSchema, type Graph, type GraphEdge, type GraphNode, type ReviewDocumentInput, type ReviewDocumentIssue, type ReviewProofPort, type ReviewSuccessGate, type Run } from '@orkeva/shared';

export type DocumentLocation = Pick<ReviewDocumentInput, 'edgeId' | 'sourceNodeId' | 'revisionId' | 'revisionVersion'>;
export type MaterialIdentifier = (material: string) => string;
type ResolvedDocument = { edge: GraphEdge; source: GraphNode; body: string };
type InvalidDocument = { issue: ReviewDocumentIssue };

/** A two-input recipe, never an implicit reinterpretation of additional legacy edges. */
export function validReviewProof(graph: Graph, target: GraphNode, docEdgeId: string, proof: ReviewProofPort): boolean {
  return proof.output === 'verification' && proof.port === 'proof' && validVerifyLink(graph, target, docEdgeId, proof);
}

export function validReviewWait(graph: Graph, target: GraphNode, docEdgeId: string, gate: ReviewSuccessGate): boolean {
  return gate.condition === 'success' && validVerifyLink(graph, target, docEdgeId, gate);
}

function validVerifyLink(graph: Graph, target: GraphNode, docEdgeId: string, proof: Pick<ReviewProofPort, 'edgeId'|'sourceNodeId'>): boolean {
  const inputs = graph.edges.filter((e) => e.target === target.id && isContextEdge(e));
  const selected = inputs.find((e) => e.id === proof.edgeId);
  const sources = graph.nodes.filter((n) => n.id === proof.sourceNodeId);
  const source = sources[0];
  return inputs.length === 2 &&
    inputs.some((e) => e.id === docEdgeId) && proof.edgeId !== docEdgeId &&
    graph.edges.filter((e) => e.id === proof.edgeId).length === 1 &&
    selected?.source === proof.sourceNodeId && (selected.edgeKind ?? 'context') === 'context' &&
    selected.payloadMode === 'summary' && sources.length === 1 && source?.type === 'verify' &&
    (!source.nodeKind || source.nodeKind === 'process') && !source.artifactEntity && !source.toolConfig &&
    !source.decisionState && source.config.lifecycleMode !== 'morph' && source.config.lifecycleMode !== 'dissolve';
}

export interface PublishedVerification {
  batchId: string; approvedRevision: string; sourceNodeId: string; sourceRunId: string; content: string;
}

/** Invoked only on the result of the launched producer attempt, not the node's active output. */
export function publishVerification(batchId: string, approvedRevision: string, sourceNodeId: string, run: Run): PublishedVerification | undefined {
  const result = run.artifact?.testResult;
  if (run.nodeId !== sourceNodeId || run.status !== 'completed' || !result || result.exitCode !== 0 ||
    !Number.isSafeInteger(result.passed) || result.passed < 1 || result.failed !== 0 || typeof result.output !== 'string') return;
  const content = JSON.stringify({ exitCode: 0, passedCommands: result.passed, failedCommands: 0, output: result.output });
  return { batchId, approvedRevision, sourceNodeId, sourceRunId: run.id, content };
}

function inspect(graph: Graph, target: GraphNode, location: DocumentLocation): ResolvedDocument | InvalidDocument {
  if (graph.nodes.filter((node) => node.id === target.id).length !== 1 || target.type !== 'review' ||
      (target.nodeKind != null && target.nodeKind !== 'process') || target.toolConfig || target.decisionState || target.artifactEntity ||
      target.config.lifecycleMode === 'morph' || target.config.lifecycleMode === 'dissolve') {
    return { issue: 'unsupported-target' };
  }
  const edges = graph.edges.filter((edge) => edge.id === location.edgeId);
  const edge = edges[0];
  if (edges.length !== 1 || !edge || edge.target !== target.id || edge.source !== location.sourceNodeId ||
      edge.enabled === false || (edge.edgeKind ?? 'context') !== 'context' || edge.payloadMode !== 'full' ||
      graph.edges.some((candidate) => candidate !== edge && candidate.source === edge.source &&
        candidate.target === target.id && isContextEdge(candidate))) {
    return { issue: 'connection-changed' };
  }
  const sources = graph.nodes.filter((node) => node.id === location.sourceNodeId);
  const source = sources[0];
  const entity = source?.artifactEntity;
  if (sources.length !== 1 || !source || source.type !== 'artifact' ||
      (source.nodeKind != null && source.nodeKind !== 'artifact') || entity?.kind !== 'document') {
    return { issue: 'source-unavailable' };
  }
  const revisions = entity.revisions.filter((revision) =>
    revision.id === location.revisionId || revision.version === location.revisionVersion);
  const revision = revisions[0];
  if (revisions.length !== 1 || !revision || revision.id !== location.revisionId || revision.version !== location.revisionVersion) {
    return { issue: 'revision-unavailable' };
  }
  if (typeof revision.content !== 'string') return { issue: 'body-unrecorded' };
  return { edge, source, body: revision.content };
}

export function reviewDocumentMaterialKey(graph: Graph, target: GraphNode, location: DocumentLocation, body: string): string {
  return JSON.stringify(['review-document-revision-v1', graph.taskId, graph.id, graph.createdAt, target.id,
    'required-document', location.edgeId, location.sourceNodeId, location.revisionId, location.revisionVersion, body]);
}

/** Call only for an explicitly selected revision on the existing full document edge. */
export function pinReviewDocumentInput(
  graph: Graph, target: GraphNode, location: DocumentLocation, identify: MaterialIdentifier,
): { input: ReviewDocumentInput } | InvalidDocument {
  const resolved = inspect(graph, target, location);
  if ('issue' in resolved) return resolved;
  return { input: {
    contract: 'review-document-revision-v1', port: 'required-document', edgeId: location.edgeId,
    sourceNodeId: location.sourceNodeId, revisionId: location.revisionId, revisionVersion: location.revisionVersion,
    materialIdentity: identify(reviewDocumentMaterialKey(graph, target, location, resolved.body)),
  } };
}

export function resolveReviewDocumentInput(
  graph: Graph, target: GraphNode, input: ReviewDocumentInput, identify?: MaterialIdentifier,
): ResolvedDocument | InvalidDocument {
  if (!ReviewDocumentInputSchema.safeParse(input).success) return { issue: 'verification-unavailable' };
  const resolved = inspect(graph, target, input);
  if ('issue' in resolved) return resolved;
  if (input.waitFor && (input.proof || !validReviewWait(graph, target, input.edgeId, input.waitFor))) return { issue: 'wait-connection-changed' };
  if (input.proof && !validReviewProof(graph, target, input.edgeId, input.proof)) return { issue: 'proof-connection-changed' };
  if (!identify) return { issue: 'verification-unavailable' };
  if (identify(reviewDocumentMaterialKey(graph, target, input, resolved.body)) !== input.materialIdentity) {
    return { issue: 'material-changed' };
  }
  return resolved;
}
