import type { Graph, GraphNode } from '@orkeva/shared';
import type { PreviewCondition } from './edge-binding-preview';

type ShadowGraph = Readonly<Pick<Graph, 'id' | 'createdAt' | 'nodes' | 'edges'>>;
type Selection = { documentId: string; revisionId: string; condition?: PreviewCondition };

export interface VerifyReviewShadowContract {
  schemaVersion: 2;
  kind: 'readonly-shadow';
  basis: { graphId: string; generation: number; canvasEdgeId: string };
  target: { nodeId: string };
  inputs: [
    { port: 'draft'; source: { kind: 'artifact-revision'; nodeId: string; revisionId: string; version: number }; state: 'fixed-reference' },
    { port: 'proof'; source: { kind: 'future-producer-slot'; nodeId: string; output: 'verification' }; state: 'awaiting-planned-output' },
  ];
  waitingCondition: { sourceNodeId: string; condition: PreviewCondition; transfersMaterial: false };
}

type ShadowResult =
  | { state: 'unsupported-pair' | 'choose-document' | 'document-unavailable' | 'no-revisions' |
    'choose-revision' | 'revision-unavailable' | 'body-unrecorded' | 'choose-condition' }
  | { state: 'draft'; contract: VerifyReviewShadowContract };

function process(node: GraphNode | undefined, type: GraphNode['type']): node is GraphNode {
  return node?.type === type && (node.nodeKind === 'process' || node.nodeKind == null) &&
    !node.artifactEntity && !node.toolConfig && !node.decisionState;
}

function isDocument(node: GraphNode) {
  return node.artifactEntity?.kind === 'document' && (node.nodeKind === 'artifact' || node.type === 'artifact');
}

export function shadowDocuments(graph: ShadowGraph) {
  return graph.nodes.filter(isDocument).map((node) => ({
    id: node.id,
    title: node.title,
    revisions: (node.artifactEntity?.revisions ?? []).map(({ id, version, content }) => ({
      id, version,
      body: typeof content !== 'string' ? 'unrecorded' : content.length === 0 ? 'empty' : 'recorded',
    } as const)),
  }));
}

export function supportsVerifyReviewShadow(graph: ShadowGraph, canvasEdgeId: string): boolean {
  const edge = graph.edges.find((e) => e.id === canvasEdgeId);
  return Boolean(edge && process(graph.nodes.find((node) => node.id === edge.source), 'verify') &&
    process(graph.nodes.find((node) => node.id === edge.target), 'review'));
}

// No reads of run IDs, current results, or active artifact version. The legacy
// edge supplies the two endpoint identities only, not a binding or approval.
export function createVerifyReviewShadow(
  graph: ShadowGraph, canvasEdgeId: string, selection: Selection,
): ShadowResult {
  const edge = graph.edges.find((e) => e.id === canvasEdgeId);
  if (!edge || !supportsVerifyReviewShadow(graph, canvasEdgeId)) return { state: 'unsupported-pair' };
  if (!selection.documentId) return { state: 'choose-document' };
  const documents = shadowDocuments(graph).filter((entry) => entry.id === selection.documentId);
  if (documents.length !== 1) return { state: 'document-unavailable' };
  const revisions = documents[0]!.revisions;
  if (!selection.revisionId && revisions.length === 0) return { state: 'no-revisions' };
  if (!selection.revisionId && revisions.every((revision) => revision.body === 'unrecorded')) {
    return { state: 'body-unrecorded' };
  }
  if (!selection.revisionId) return { state: 'choose-revision' };
  const matches = revisions.filter((revision) => revision.id === selection.revisionId);
  if (matches.length !== 1) return { state: 'revision-unavailable' };
  const revision = matches[0]!;
  if (revision.body === 'unrecorded') return { state: 'body-unrecorded' };
  if (!selection.condition) return { state: 'choose-condition' };

  return {
    state: 'draft',
    contract: {
      schemaVersion: 2,
      kind: 'readonly-shadow',
      basis: { graphId: graph.id, generation: graph.createdAt, canvasEdgeId },
      target: { nodeId: edge.target },
      inputs: [
        {
          port: 'draft',
          source: { kind: 'artifact-revision', nodeId: selection.documentId, revisionId: revision.id, version: revision.version },
          state: 'fixed-reference',
        },
        {
          port: 'proof',
          source: { kind: 'future-producer-slot', nodeId: edge.source, output: 'verification' },
          state: 'awaiting-planned-output',
        },
      ],
      waitingCondition: { sourceNodeId: edge.source, condition: selection.condition, transfersMaterial: false },
    },
  };
}
