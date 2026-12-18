import type { Graph, GraphNode, ReviewDocumentInput, ReviewDocumentIssue } from '@orkeva/shared';

type Locator = Pick<ReviewDocumentInput, 'edgeId' | 'sourceNodeId' | 'revisionId' | 'revisionVersion'>;
type ReviewInputPin = Locator & { bindingRevision: number };

type ReviewGraphVisit = {
  taskId: string;
  graphId: string;
  graphCreatedAt: number;
  taskVisit: number;
};
export type ReviewStartScope = ReviewGraphVisit & { pins: ReadonlyMap<string, ReviewInputPin> };
type ReviewInputScope = ReviewGraphVisit & { nodeId: string; pin: ReviewInputPin };
export type ReviewModelStartBlock = 'model-unavailable' | 'adapter-input-overridden';
export type BlockedReviewModelInspection = ReviewInputScope & {
  destination: 'config';
  reason: ReviewModelStartBlock;
  observedGraphUpdate: number;
};
export type ReviewInputInspection = (ReviewInputScope & { destination: 'context' }) | BlockedReviewModelInspection;

export function isReviewModelStartBlock(reason: ReviewDocumentIssue | undefined): reason is ReviewModelStartBlock {
  return reason === 'model-unavailable' || reason === 'adapter-input-overridden';
}

function inspectionPin(node: GraphNode): ReviewInputPin | undefined {
  const pin = node.reviewDocumentInput;
  const bindingRevision = node.reviewDocumentBindingRevision;
  if (node.type !== 'review' || !pin || pin.contract !== 'review-document-revision-v1' ||
      pin.port !== 'required-document' || !pin.edgeId || !pin.sourceNodeId || !pin.revisionId ||
      !Number.isSafeInteger(pin.revisionVersion) || pin.revisionVersion < 1 ||
      typeof bindingRevision !== 'number' || !Number.isSafeInteger(bindingRevision) || bindingRevision < 1) return;
  return { edgeId: pin.edgeId, sourceNodeId: pin.sourceNodeId, revisionId: pin.revisionId,
    revisionVersion: pin.revisionVersion, bindingRevision };
}

/** Copy locators of the submitted graph without retaining the graph or reading document bodies. */
export function captureReviewStartScope(graph: Graph | null, taskId: string, taskVisit: number): ReviewStartScope | undefined {
  if (!graph || graph.taskId !== taskId) return;
  const seen = new Set<string>();
  const pins = new Map<string, ReviewInputPin>();
  for (const node of graph.nodes) {
    if (seen.has(node.id)) {
      pins.delete(node.id);
      continue;
    }
    seen.add(node.id);
    const pin = inspectionPin(node);
    if (pin) pins.set(node.id, pin);
  }
  return { taskId, graphId: graph.id, graphCreatedAt: graph.createdAt, taskVisit, pins };
}

export function reviewInputInspectionFor(scope: ReviewStartScope, nodeId: string): ReviewInputInspection | undefined {
  const pin = scope.pins.get(nodeId);
  if (!pin) return;
  return { taskId: scope.taskId, graphId: scope.graphId, graphCreatedAt: scope.graphCreatedAt,
    taskVisit: scope.taskVisit, nodeId, pin, destination: 'context' };
}

/** Use only the exact node named by the existing visible, dedicated wave banner. */
export function captureBlockedReviewModelInspection(
  graph: Graph, node: GraphNode, taskId: string | null, taskVisit: number,
): BlockedReviewModelInspection | undefined {
  const reason = node.reviewDocumentStartBlock;
  const pin = inspectionPin(node);
  if (graph.taskId !== taskId || !pin || !isReviewModelStartBlock(reason)) return;
  const request: BlockedReviewModelInspection = { taskId, graphId: graph.id, graphCreatedAt: graph.createdAt,
    taskVisit, nodeId: node.id, pin, destination: 'config', reason, observedGraphUpdate: graph.updatedAt };
  return exactReviewForInspection(request, graph, taskId, taskVisit) === node ? request : undefined;
}

export function reviewInspectionTitle(graph: Graph | null, node: GraphNode, isZh: boolean): string {
  const namesakes = graph?.nodes.filter((other) => other.type === 'review' && other.title === node.title) ?? [];
  if (namesakes.length < 2) return node.title;
  const number = namesakes.indexOf(node) + 1;
  return node.title + (isZh ? `（同名审查 ${number}/${namesakes.length}）` : ` (same-name Review ${number}/${namesakes.length})`);
}

export function sameReviewGraphVisit(scope: ReviewGraphVisit, graph: Graph | null, taskId: string | null, visit: number) {
  return !!graph && scope.taskId === taskId && graph.taskId === taskId && scope.taskVisit === visit &&
    scope.graphId === graph.id && scope.graphCreatedAt === graph.createdAt;
}

export function exactReviewForInspection(
  scope: ReviewInputInspection, graph: Graph | null, taskId: string | null, visit: number,
): GraphNode | undefined {
  if (!graph || !sameReviewGraphVisit(scope, graph, taskId, visit)) return;
  const candidates = graph.nodes.filter((node) => node.id === scope.nodeId);
  const node = candidates[0];
  if (!node || candidates.length !== 1) return;
  if (scope.destination === 'config' &&
      (graph.status !== 'blocked' || graph.planningError || graph.updatedAt !== scope.observedGraphUpdate ||
        !isReviewModelStartBlock(scope.reason) || node.reviewDocumentStartBlock !== scope.reason ||
        graph.nodes.find((candidate) => candidate.reviewDocumentStartBlock) !== node)) return;
  const pin = inspectionPin(node);
  if (!pin || pin.bindingRevision !== scope.pin.bindingRevision || pin.edgeId !== scope.pin.edgeId ||
      pin.sourceNodeId !== scope.pin.sourceNodeId || pin.revisionId !== scope.pin.revisionId ||
      pin.revisionVersion !== scope.pin.revisionVersion) return;
  return node;
}
