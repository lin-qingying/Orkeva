import type { Graph } from '@orkeva/shared';

export type BoxMoveSelection = {
  taskId: string;
  graphId: string;
  graphCreatedAt: number;
  visit: number;
  nodeIds: readonly string[];
};

type Region = { x: number; y: number; width: number; height: number };
type NodeBounds = {
  id: string;
  hidden?: boolean;
  selectable?: boolean;
  draggable?: boolean;
  parentId?: string;
  measured: { width?: number; height?: number };
  internals: { positionAbsolute: { x: number; y: number } };
};

export function boxedMoveNodeIds(rect: Region, [tx, ty, zoom]: readonly [number, number, number], nodes: Iterable<NodeBounds>): string[] {
  if (![rect.x, rect.y, rect.width, rect.height, tx, ty, zoom].every(Number.isFinite) ||
      rect.width <= 0 || rect.height <= 0 || zoom <= 0) return [];
  const left = (rect.x - tx) / zoom;
  const top = (rect.y - ty) / zoom;
  const right = left + rect.width / zoom;
  const bottom = top + rect.height / zoom;
  const available = [...nodes];
  const parents = new Set(available.flatMap((node) => node.parentId ? [node.parentId] : []));

  return available.filter((node) => {
    // Do not move descendants implicitly if the canvas ever gains parented
    // React Flow nodes. Only independently positioned visible nodes are in scope.
    if (node.hidden || node.draggable === false || node.selectable === false ||
        node.parentId || parents.has(node.id)) return false;
    const { width = 0, height = 0 } = node.measured;
    const { x, y } = node.internals.positionAbsolute;
    return width > 0 && height > 0 && x >= left && y >= top && x + width <= right && y + height <= bottom;
  }).map((node) => node.id);
}

export function retainedBoxMoveSelection(
  selection: BoxMoveSelection | null, taskId: string | null, graph: Graph | null, visit: number,
): BoxMoveSelection | null {
  if (!selection || !graph || graph.taskId !== taskId || taskId !== selection.taskId || graph.id !== selection.graphId ||
      graph.createdAt !== selection.graphCreatedAt || visit !== selection.visit) return null;
  if (!selection.nodeIds.length) return selection;
  const known = new Set(graph.nodes.map((node) => node.id));
  const nodeIds = selection.nodeIds.filter((id) => known.has(id));
  if (nodeIds.length === selection.nodeIds.length) return selection;
  return nodeIds.length ? { ...selection, nodeIds } : null;
}
