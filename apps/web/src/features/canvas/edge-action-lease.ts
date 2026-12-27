import { useSyncExternalStore } from 'react';
import { createActionLeases } from '../../components/ui/action-leases';
import { useGraphStore } from '../../stores/graphStore';
import { captureCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';

/** All representations of an edge serialize editing and cutting the same actual connection. */
export const edgeActionLeases = createActionLeases();
export const edgeActionKey = (visit: CanvasTaskVisit, edgeId: string) =>
  JSON.stringify([visit.taskId, visit.graphId, visit.graphCreatedAt, edgeId]);

export function useEdgeActionPending(edgeId: string | undefined) {
  const key = useGraphStore(s => {
    const visit = captureCanvasTaskVisit(s);
    return visit && edgeId ? edgeActionKey(visit, edgeId) : '';
  });
  return useSyncExternalStore(edgeActionLeases.subscribe, () => edgeActionLeases.busy(key), () => false);
}
