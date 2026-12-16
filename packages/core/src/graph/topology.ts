import { isContextEdge, type GraphEdge, type GraphNode } from '@orkeva/shared';

export interface UpstreamChain {
  directEdgeIds: Set<string>;
  directSourceIds: Set<string>;
  ancestorEdgeIds: Set<string>;
  ancestorNodeIds: Set<string>;
}

export interface DownstreamChain {
  edgeIds: Set<string>;
  nodeIds: Set<string>;
}

export function getIncomingEdges(edges: readonly GraphEdge[], nodeId: string): GraphEdge[] {
  return edges.filter((e) => e.target === nodeId);
}

export function getOutgoingEdges(edges: readonly GraphEdge[], nodeId: string): GraphEdge[] {
  return edges.filter((e) => e.source === nodeId);
}

export function getUpstreamContextChain(
  edges: readonly GraphEdge[],
  nodeId: string,
): UpstreamChain {
  const directEdgeIds = new Set<string>();
  const directSourceIds = new Set<string>();
  const ancestorEdgeIds = new Set<string>();
  const ancestorNodeIds = new Set<string>();

  for (const edge of edges) {
    if (edge.target === nodeId && isContextEdge(edge)) {
      directEdgeIds.add(edge.id);
      directSourceIds.add(edge.source);
    }
  }

  const queue: string[] = [nodeId];
  const visited = new Set<string>([nodeId]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.target === current && isContextEdge(edge)) {
        ancestorEdgeIds.add(edge.id);
        if (!visited.has(edge.source)) {
          visited.add(edge.source);
          ancestorNodeIds.add(edge.source);
          queue.push(edge.source);
        }
      }
    }
  }

  return { directEdgeIds, directSourceIds, ancestorEdgeIds, ancestorNodeIds };
}

export function getDownstreamChain(
  edges: readonly GraphEdge[],
  nodeId: string,
): DownstreamChain {
  const edgeIds = new Set<string>();
  const nodeIds = new Set<string>();

  const queue: string[] = [nodeId];
  const visited = new Set<string>([nodeId]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.source === current) {
        edgeIds.add(edge.id);
        if (!visited.has(edge.target)) {
          visited.add(edge.target);
          nodeIds.add(edge.target);
          queue.push(edge.target);
        }
      }
    }
  }

  return { edgeIds, nodeIds };
}

export function wouldCreateCycle(
  edges: readonly GraphEdge[],
  source: string,
  target: string,
): boolean {
  if (source === target) return true;
  return getDownstreamChain(edges, target).nodeIds.has(source);
}

export function topologicalOrder(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): GraphNode[] {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  const nodeMap = new Map<string, GraphNode>();

  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
    nodeMap.set(n.id, n);
  }

  for (const e of edges) {
    if (!nodeMap.has(e.source) || !nodeMap.has(e.target)) continue;
    adj.get(e.source)!.push(e.target);
    inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const ordered: GraphNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodeMap.get(id);
    if (node) ordered.push(node);
    for (const next of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  return ordered.length === nodes.length ? ordered : [...nodes];
}
