import { useSyncExternalStore } from 'react';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore, type MainRoute } from '../../stores/layoutStore';
import { refreshWorkbenchCommandContext } from '../../subsystems/keybindings/runtime';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { canConfirmNodeDelete, isCurrentDeleteVisit, resolveDeleteSelection, shouldClearDeletedNodeSelection, type PendingNodeDelete } from './delete-selection';

type State = Parameters<typeof resolveDeleteSelection>[1];
type Read = () => { route: MainRoute; state: State };
type Receipt = (taskId: string, nodeId: string) => Promise<{ ok: boolean }>;
type Report = (target: PendingNodeDelete, accepted: boolean) => void;
export function nodeDeletionLease(target: PendingNodeDelete) {
  return JSON.stringify([target.taskId, target.taskCreatedAt, target.graphId, target.graphCreatedAt, target.nodeId]);
}
export function createNodeDeleteActions(read: Read, remove: Receipt, clear: () => void) {
  const pending = new Set<string>(), listeners = new Set<() => void>();
  const change = () => listeners.forEach(listener => listener());
  const isPending = (target: PendingNodeDelete) => pending.has(nodeDeletionLease(target));
  async function confirm(target: PendingNodeDelete, report: Report) {
    const { route, state } = read(), lease = nodeDeletionLease(target);
    if (!canConfirmNodeDelete(route, state, target) || pending.has(lease)) return;
    pending.add(lease);change();
    let accepted = false;
    try { accepted = (await remove(target.taskId, target.nodeId))?.ok === true; } catch { /* no raw path or stale response */ }
    try {
      const latest = read();
      if (!isCurrentDeleteVisit(latest.route, latest.state, target)) return;
      if (accepted && shouldClearDeletedNodeSelection(latest.route, latest.state, target)) clear();
      report(target, accepted);
    } finally {
      pending.delete(lease);change();
    }
  }
  return { confirm, isPending, pendingKey: (key: string) => pending.has(key),
    subscribe(callback: () => void) { listeners.add(callback); return () => { listeners.delete(callback); }; } };
}
const read: Read = () => ({ route: useLayoutStore.getState().route, state: useGraphStore.getState() });
export const nodeDeleteActions = createNodeDeleteActions(read, apiClient.deleteNode, () => useGraphStore.getState().selectNode(null));
nodeDeleteActions.subscribe(refreshWorkbenchCommandContext);
export function confirmNodeDelete(target: PendingNodeDelete, success: string, isZh: boolean) {
  return nodeDeleteActions.confirm(target, (_target, accepted) => useNotificationStore.getState().notify(
    accepted ? success : isZh ? '无法删除节点' : 'Could not delete node',
    { kind: accepted ? 'success' : 'error', announce: true },
  ));
}
export function usePendingNodeDeletion(nodeId: string | undefined) {
  const route = useLayoutStore(s => s.route);
  const key = useGraphStore(s => {
    const target = nodeId ? resolveDeleteSelection(route, s, { kind: 'node', taskId: s.activeTaskId, nodeId }) : null;
    return target?.kind === 'node' ? nodeDeletionLease(target) : '';
  });
  return useSyncExternalStore(nodeDeleteActions.subscribe, () => nodeDeleteActions.pendingKey(key), () => false);
}
