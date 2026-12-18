import type { Graph, GraphNode, ReviewDocumentInput } from '@orkeva/shared';

type Locator = Pick<ReviewDocumentInput, 'edgeId' | 'sourceNodeId' | 'revisionId' | 'revisionVersion'>;
type ReviewInputPin = Locator & { bindingRevision: number };

type ReviewGraphVisit = {
  taskId: string;
  graphId: string;
  graphCreatedAt: number;
  taskVisit: number;
};
export type ReviewStartScope = ReviewGraphVisit & { pins: ReadonlyMap<string, ReviewInputPin> };
export type ReviewInputInspection = ReviewGraphVisit & { nodeId: string; pin: ReviewInputPin };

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
    taskVisit: scope.taskVisit, nodeId, pin };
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
  const pin = inspectionPin(node);
  if (!pin || pin.bindingRevision !== scope.pin.bindingRevision || pin.edgeId !== scope.pin.edgeId ||
      pin.sourceNodeId !== scope.pin.sourceNodeId || pin.revisionId !== scope.pin.revisionId ||
      pin.revisionVersion !== scope.pin.revisionVersion) return;
  return node;
}
