import type { ELK } from 'elkjs/lib/elk.bundled.js';
import type { GraphEdge, GraphNode, Position } from '@orkeva/shared';
import { NODE_TYPE_META } from './theme';

let elkInstancePromise: Promise<ELK> | null = null;

async function getElk(): Promise<ELK> {
  if (!elkInstancePromise) {
    elkInstancePromise = import('elkjs/lib/elk.bundled.js').then((mod) => {
      const ElkCtor = mod.default;
      return new ElkCtor();
    });
  }
  return elkInstancePromise;
}

const SPACING_MAP = {
  compact: { nodeNode: '38', betweenLayers: '76' },
  normal: { nodeNode: '54', betweenLayers: '104' },
  spacious: { nodeNode: '74', betweenLayers: '140' },
} as const;

function estimateNodeSize(node: GraphNode): { width: number; height: number } {
  const meta = NODE_TYPE_META[node.type] ?? NODE_TYPE_META.code;
  let height = meta.baseHeight;

  if (node.type === 'code' || node.type === 'test' || node.type === 'docs') {
    const fileRows = Math.min(3, node.artifact?.files.length ?? 0);
    if (fileRows > 0) height += fileRows * 22;
  } else if (node.type === 'verify' || node.type === 'shell') {
    if (node.status === 'failed') height += 26;
  } else if (node.type === 'fix') {
    if (node.meta?.triggerErrorFrom) height += 22;
  }

  return { width: meta.defaultWidth, height };
}

/** Editable geometry used by an explicit layout. Another commit may change
 * task metadata without invalidating this gesture. A moved, resized or
 * replaced member must never receive positions computed for the prior graph. */
export function canvasLayoutInput(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): string {
  return JSON.stringify([
    nodes.map(n => [n.id, n.type, n.position, n.userPositioned, n.groupSize, estimateNodeSize(n)]),
    edges.map(e => [e.id, e.source, e.target]),
  ]);
}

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
    children: nodes.map((n) => {
      const size = estimateNodeSize(n);
      return { id: n.id, width: size.width, height: size.height };
    }),
    edges: edges
      .filter((e) => nodes.some((n) => n.id === e.source) && nodes.some((n) => n.id === e.target))
      .map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
  };

  const elk = await getElk();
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
