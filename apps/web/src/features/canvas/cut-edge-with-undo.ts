import type { GraphEdge } from '@orkeva/shared';
import { apiClient, LockedReviewEdgeConflict, type OrdinaryEdgeHistoryScope } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

type ReadEdgeHistoryScope = () => OrdinaryEdgeHistoryScope | null;

export function captureEdgeHistoryVisit(taskId: string): ReadEdgeHistoryScope {
  const original = useGraphStore.getState();
  const scope = original.graph?.taskId === taskId
    ? { graphId: original.graph.id, graphCreatedAt: original.graph.createdAt } : null;
  const visit = original.getTaskVisit();
  return () => {
    const current = useGraphStore.getState();
    return !current.loadingTask && current.activeTaskId === taskId && current.getTaskVisit() === visit && scope &&
      current.graph?.taskId === taskId && current.graph.id === scope.graphId &&
      current.graph.createdAt === scope.graphCreatedAt ? scope : null;
  };
}

function requireOrdinaryHistoryVisit(readScope: ReadEdgeHistoryScope, isZh: boolean): OrdinaryEdgeHistoryScope {
  const scope = readScope();
  if (!scope) throw ordinaryHistoryConflict(isZh);
  return scope;
}

function ordinaryHistoryConflict(isZh: boolean) {
  return new LockedReviewEdgeConflict(isZh ? '连线已变化或已固定，无法使用这条旧的撤销记录。请在画布上查看。'
    : 'The connection changed or was fixed. This older Undo or Redo entry is no longer available. Check the canvas.');
}

async function deleteFromOrdinaryHistory(taskId: string, edgeId: string, sameVisit: ReadEdgeHistoryScope, isZh: boolean) {
  const scope = requireOrdinaryHistoryVisit(sameVisit, isZh);
  try {
    const result = await apiClient.deleteEdge(taskId, edgeId, scope);
    if (!result.ok || result.lockedReviewUndo !== undefined) throw ordinaryHistoryConflict(isZh);
  } catch (error) {
    if (error instanceof LockedReviewEdgeConflict) throw ordinaryHistoryConflict(isZh);
    throw error;
  }
}

export function recordCreatedEdgeUndo(
  taskId: string, edge: GraphEdge, label: string, isZh: boolean, sameVisit: ReadEdgeHistoryScope,
): void {
  if (!sameVisit()) return;
  const { id, source, target, payloadMode, edgeKind } = edge;
  let currentEdgeId = id;
  useGraphStore.getState().pushUndoEntry({
    label, edgeHistoryMode: 'unlocked-only',
    undo: () => deleteFromOrdinaryHistory(taskId, currentEdgeId, sameVisit, isZh),
    redo: async () => {
      requireOrdinaryHistoryVisit(sameVisit, isZh);
      const recreated = await apiClient.createEdge(taskId, source, target, payloadMode, edgeKind);
      currentEdgeId = recreated.edge.id;
    },
  });
}

export async function cutEdgeWithUndo(
  taskId: string, edgeId: string, edge: GraphEdge | null, label: string, isZh: boolean, keepOrdinaryUndo = true,
): Promise<void> {
  const original = useGraphStore.getState();
  const sameVisit = captureEdgeHistoryVisit(taskId);
  const knownLocked = original.graph?.taskId === taskId &&
    original.graph.nodes.some((node) => node.reviewDocumentInput?.edgeId === edgeId || node.reviewDocumentInput?.proof?.edgeId === edgeId || node.reviewDocumentInput?.waitFor?.edgeId === edgeId);
  const staleMessage = isZh ? '无法撤销或重做这条固定连线。画布没有被此次操作改动。'
    : 'This fixed connection can no longer be undone or redone. The canvas was not changed.';
  let result: Awaited<ReturnType<typeof apiClient.deleteEdge>>;
  try {
    result = await apiClient.deleteEdge(taskId, edgeId);
  } catch (error) {
    if (error instanceof LockedReviewEdgeConflict) {
      throw new LockedReviewEdgeConflict(isZh ? '固定连线已变化，没有剪断。请刷新画布再试。'
        : 'The fixed connection changed and was not cut. Refresh the canvas and try again.');
    }
    throw error;
  }

  if (result.lockedReviewUndo !== undefined || knownLocked) {
    if (!sameVisit()) return;
    let token = result.lockedReviewUndo;
    if (!token) {
      useNotificationStore.getState().notify(isZh
        ? '固定连线已剪断，但本次无法安全撤销。可重新连线后明确选择文档版本。'
        : 'The fixed connection was cut but cannot safely be undone. Reconnect and explicitly choose a document version.',
      { kind: 'warning' });
      return;
    }
    const toggle = async () => {
      if (!sameVisit() || !token) throw new LockedReviewEdgeConflict(staleMessage);
      try {
        const next = await apiClient.applyLockedReviewEdgeUndo(taskId, token);
        if (!next.ok || typeof next.token !== 'string' || !next.token) throw new Error(isZh
          ? '未能确认固定连线的撤销或重做结果，请检查画布。'
          : 'Undo or Redo could not be confirmed. Check the canvas.');
        token = next.token;
      } catch (error) {
        if (error instanceof LockedReviewEdgeConflict) throw new LockedReviewEdgeConflict(staleMessage);
        throw error;
      }
    };
    useGraphStore.getState().pushUndoEntry({ label, undo: toggle, redo: toggle, edgeHistoryMode: 'fixed-review' });
    return;
  }
  if (!keepOrdinaryUndo || !edge || !sameVisit()) return;
  let recreatedId: string | null = null;
  useGraphStore.getState().pushUndoEntry({
    label, edgeHistoryMode: 'unlocked-only',
    undo: async () => {
      requireOrdinaryHistoryVisit(sameVisit, isZh);
      const result = await apiClient.createEdge(taskId, edge.source, edge.target, edge.payloadMode, edge.edgeKind);
      recreatedId = result.edge.id;
    },
    redo: async () => {
      if (recreatedId) await deleteFromOrdinaryHistory(taskId, recreatedId, sameVisit, isZh);
    },
  });
}
