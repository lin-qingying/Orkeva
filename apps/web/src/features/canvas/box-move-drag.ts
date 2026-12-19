import type { Graph, Position } from '@orkeva/shared';
import type { BoxMoveSelection } from './box-move-selection';

function samePoint(a: Position, b: Position): boolean {
  return a.x === b.x && a.y === b.y;
}

export interface BoxMoveDrag {
  opening: BoxMoveSelection;
  primaryId: string;
  pointerId: number | null;
  memberIds: ReadonlySet<string>;
  original: ReadonlyMap<string, { displayed: Position; stored: Position }>;
  preview: Record<string, Position>;
  retired: boolean;
}

export function captureBoxMoveDrag(
  opening: BoxMoveSelection,
  primaryId: string,
  pointerId: number | null,
  sdkIds: readonly string[],
  graph: Graph | null,
  layout: Record<string, Position>,
): BoxMoveDrag {
  const expected = new Set(opening.nodeIds);
  const actual = new Set(sdkIds);
  const original = new Map<string, { displayed: Position; stored: Position }>();
  for (const node of graph?.nodes ?? []) {
    if (expected.has(node.id)) original.set(node.id, {
      displayed: { ...(layout[node.id] ?? node.position) }, stored: { ...node.position },
    });
  }
  return {
    opening, primaryId, pointerId, original, preview: {},
    // Even an unexpected SDK member must not write through a retired batch.
    memberIds: new Set([...expected, ...actual, primaryId]),
    retired: !expected.has(primaryId) || expected.size !== actual.size || expected.size !== original.size ||
      [...actual].some((id) => !expected.has(id)),
  };
}

export function isCurrentBoxMoveDrag(
  drag: BoxMoveDrag,
  selection: BoxMoveSelection | null,
  taskId: string | null,
  graph: Graph | null,
  visit: number,
  layout: Record<string, Position>,
): boolean {
  const { opening } = drag;
  if (drag.retired || !graph || opening !== selection || visit !== opening.visit || taskId !== opening.taskId ||
      graph.taskId !== opening.taskId || graph.id !== opening.graphId || graph.createdAt !== opening.graphCreatedAt) return false;
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  return [...drag.original].every(([id, before]) => {
    const node = nodes.get(id);
    return node && samePoint(node.position, before.stored) && samePoint(layout[id] ?? node.position, before.displayed);
  });
}

export function completedBoxMoves(drag: BoxMoveDrag): Array<{ id: string; position: Position }> {
  if (drag.retired || Object.keys(drag.preview).length !== drag.original.size) return [];
  return [...drag.original].flatMap(([id, before]) => {
    const position = drag.preview[id];
    return position && !samePoint(position, before.displayed) ? [{ id, position }] : [];
  });
}
