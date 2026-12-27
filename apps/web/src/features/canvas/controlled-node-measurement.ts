import type { GraphNode } from '@orkeva/shared';
import type { CanvasTaskVisit } from './canvas-task-visit';
import { getNodeDisplayRole } from './node-display-role';

interface PriorRender {
  measured?: { width?: number; height?: number };
  data: { node: GraphNode; measurementVisit?: CanvasTaskVisit };
}

/**
 * A refreshed controlled React Flow node must retain its last real measurement.
 * Otherwise the library treats it as unmeasured and temporarily hides the
 * actual DOM, dropping native focus even when its semantic card is unchanged.
 * The ResizeObserver remains responsible for any subsequent size changes.
 * Never reuse a measurement for a different graph visit, node or display role.
 */
export function retainedControlledNodeMeasurement(
  previous: PriorRender | undefined, visit: CanvasTaskVisit | undefined, node: GraphNode,
): { width: number; height: number } | undefined {
  const owner = previous?.data.measurementVisit;
  if (!previous || !owner || !visit || owner.taskId !== visit.taskId || owner.visit !== visit.visit ||
      owner.graphId !== visit.graphId || owner.graphCreatedAt !== visit.graphCreatedAt ||
      previous.data.node.id !== node.id || previous.data.node.type !== node.type ||
      previous.data.node.nodeKind !== node.nodeKind || getNodeDisplayRole(previous.data.node) !== getNodeDisplayRole(node)) return;
  const width = previous.measured?.width, height = previous.measured?.height;
  if (typeof width === 'number' && typeof height === 'number' &&
    Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) return { width, height };
}
