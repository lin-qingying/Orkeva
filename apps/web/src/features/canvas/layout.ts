import ELK from 'elkjs/lib/elk.bundled.js';
import type { GraphEdge, GraphNode, Position } from '@orkeva/shared';

const elk = new ELK();

const SPACING_MAP = {
  compact: { nodeNode: '36', betweenLayers: '72' },
  normal: { nodeNode: '52', betweenLayers: '98' },
  spacious: { nodeNode: '72', betweenLayers: '136' },
} as const;

export async function computeElkLayout(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  userPositions: Record<string, Position>,
  respectUserPositions = true,
  spacing: 'compact' | 'normal' | 'spacious' = 'normal',
): Promise<Record<string, Position>> {
  if (nodes.length === 0) return {};

  const gap = SPACING_MAP[spacing];
  const elkGraph = {
    id: 'orkeva-root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'RIGHT',
      'elk.spacing.nodeNode': gap.nodeNode,
      'elk.layered.spacing.nodeNodeBetweenLayers': gap.betweenLayers,
      'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
      'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
      'elk.padding': '[top=36,left=36,bottom=36,right=36]',
    },
    children: nodes.map((n) => ({
      id: n.id,
      width: n.type === 'goal' ? 244 : 268,
      height: n.type === 'goal' ? 104 : 148,
    })),
    edges: edges
      .filter((e) => nodes.some((n) => n.id === e.source) && nodes.some((n) => n.id === e.target))
      .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  };

  const laidOut = await elk.layout(elkGraph);
  const positions: Record<string, Position> = {};

  for (const child of laidOut.children ?? []) {
    if (respectUserPositions && userPositions[child.id]) {
      positions[child.id] = userPositions[child.id]!;
    } else {
      positions[child.id] = {
        x: Math.round(child.x ?? 0),
        y: Math.round(child.y ?? 0),
      };
    }
  }
  return positions;
}
