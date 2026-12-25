import type { ChatActionCard, Graph } from '@orkeva/shared';

type CardTarget = { kind: 'node' | 'edge'; id: string };

export function chatCardTarget(card: ChatActionCard, graph: Pick<Graph, 'nodes' | 'edges'> | null): CardTarget | undefined {
  const edgeId = card.targetEdgeIds.find(id => graph?.edges.some(edge => edge.id === id));
  // The server's edge_updated card includes both the edge and destination node.
  // Its semantic target is the edge, and the destination is not a substitute.
  if (card.kind === 'edge_updated') return edgeId ? { kind: 'edge', id: edgeId } : undefined;
  const nodeId = card.targetNodeIds.find(id => graph?.nodes.some(node => node.id === id));
  return nodeId ? { kind: 'node', id: nodeId } : edgeId ? { kind: 'edge', id: edgeId } : undefined;
}
