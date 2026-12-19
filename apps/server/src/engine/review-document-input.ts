import { createHash } from 'node:crypto';
import { estimateTokens, resolveReviewDocumentInput } from '@orkeva/core';
import type { Graph, GraphEdge, ReviewDocumentIssue } from '@orkeva/shared';

export const identifyReviewDocument = (material: string) => createHash('sha256').update(material).digest('hex');

const message: Record<ReviewDocumentIssue, string> = {
  'wait-not-released': 'The selected Verify has not completed successfully in this approved batch. Queue Verify and Review together.',
  'wait-connection-changed': 'The selected success-only dependency or the fixed-document recipe changed.',
  'proof-not-produced': 'No successful verification result from this approved batch. Queue the selected Verify and Review together.',
  'proof-connection-changed': 'The selected Verify connection or the two-input recipe changed.',
  'proof-budget-insufficient': 'The document and verification result together exceed the input budget.',
  'unsupported-target': 'The chosen target no longer supports a fixed review document.',
  'connection-changed': 'The fixed document connection changed or was removed. Reconnect and select the saved version again.',
  'source-unavailable': 'The selected document is no longer available.',
  'revision-unavailable': 'The selected document revision is missing or no longer uniquely identified.',
  'body-unrecorded': 'The selected document revision does not have a saved body.',
  'material-changed': 'The selected revision no longer matches the material that was locked. Select the revision again.',
  'verification-unavailable': 'The fixed document could not be verified.',
  'model-unavailable': 'No usable model is configured for this fixed Review input. Choose a configured model and start again.',
  'adapter-input-overridden': 'The provider replaces the request input. Review cannot use its selected document with this setting.',
  'budget-insufficient': 'The fixed document does not fit the Review input budget. Increase the budget or select a shorter revision.',
};

export class ReviewDocumentInputError extends Error {
  readonly code = 'review-document-input-unavailable';
  constructor(readonly nodeId: string, readonly reason: ReviewDocumentIssue) {
    super(message[reason]);
  }
}

/** For edge displays only. A null means this is an ordinary unchanged edge. */
export function fixedReviewEdgePreview(graph: Graph, edge: GraphEdge): { tokens: number; preview?: string } | null {
  const input = graph.nodes.find((node) => node.id === edge.target)?.reviewDocumentInput;
  if (input?.waitFor?.edgeId === edge.id || input?.proof?.edgeId === edge.id) return { tokens: 0 };
  if (!input || input.edgeId !== edge.id) return null;
  const target = graph.nodes.find((n) => n.id === edge.target)!;
  const document = resolveReviewDocumentInput(graph, target, input, identifyReviewDocument);
  if ('issue' in document) return { tokens: 0 };
  const tokens = estimateTokens(document.body);
  if (tokens > target.config.budgetTokens) return { tokens: 0 };
  // GraphEdge is persisted and broadcast independently of a user's explicit
  // historical selection. Do not copy a locked revision's body into its preview.
  return { tokens };
}
