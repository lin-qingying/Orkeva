import type { GraphNode } from '@orkeva/shared';
import { apiClient } from '../../../services/api-client';
import { hasLocalSession } from '../../../services/local-session';
import { useGraphStore } from '../../../stores/graphStore';
import { useLayoutStore } from '../../../stores/layoutStore';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';

type GroupSize = NonNullable<GraphNode['groupSize']>;
const pendingNoticeByNode = new Map<string, { taskId: string; stop: () => void }>();

function renderedGroupSize(taskId: string, nodeId: string) {
  const { route } = useLayoutStore.getState();
  const { activeTaskId, graph, getTaskVisit } = useGraphStore.getState();
  if (route.kind !== 'task' || route.taskId !== taskId || activeTaskId !== taskId || graph?.taskId !== taskId) return;
  const node = graph.nodes.find((item) => item.id === nodeId);
  if (!node || (node.type !== 'group' && node.nodeKind !== 'group')) return;
  return {
    node, visit: getTaskVisit(), graphId: graph.id, createdAt: graph.createdAt,
    width: node.groupSize?.width, height: node.groupSize?.height,
  };
}

// Call on actual dimension changes, not on a handle press. A new gesture
// supersedes the old notice without cancelling its save or starting another.
export function supersedeGroupSizeNotice(taskId: string, node: GraphNode): void {
  const pending = pendingNoticeByNode.get(node.id);
  if (pending?.taskId === taskId && renderedGroupSize(taskId, node.id)?.node === node) pending.stop();
}

export async function saveGroupSize(taskId: string, nodeId: string, groupSize: GroupSize, unconfirmed: string): Promise<void> {
  const initial = renderedGroupSize(taskId, nodeId);
  let relevant = !!initial;
  let unsubscribeGraph: (() => void) | undefined;
  let unsubscribeRoute: (() => void) | undefined;
  const stop = () => {
    relevant = false;
    unsubscribeGraph?.();
    unsubscribeRoute?.();
    if (pendingNoticeByNode.get(nodeId)?.stop === stop) pendingNoticeByNode.delete(nodeId);
  };

  if (initial) {
    pendingNoticeByNode.get(nodeId)?.stop();
    pendingNoticeByNode.set(nodeId, { taskId, stop });
    const invalidateIfChanged = () => {
      const current = renderedGroupSize(taskId, nodeId);
      if (!current || current.visit !== initial.visit || current.graphId !== initial.graphId ||
          current.createdAt !== initial.createdAt || current.width !== initial.width ||
          current.height !== initial.height) stop();
    };
    unsubscribeGraph = useGraphStore.subscribe((state, prior) => {
      if (state.graph !== prior.graph || state.activeTaskId !== prior.activeTaskId) invalidateIfChanged();
    });
    unsubscribeRoute = useLayoutStore.subscribe((state, prior) => {
      if (state.route !== prior.route) invalidateIfChanged();
    });
  }

  try {
    await apiClient.updateNode(taskId, nodeId, { groupSize });
  } catch (error) {
    // No rollback or retry: the server may have saved this size before the
    // response was lost. Only report missing confirmation for the current edit.
    if (relevant && hasLocalSession() && !(error instanceof Error && error.name === 'AbortError')) {
      useNotificationStore.getState().notify(unconfirmed, { kind: 'error', announce: true });
    }
  } finally {
    stop();
  }
}
