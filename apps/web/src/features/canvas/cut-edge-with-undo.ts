import type { GraphEdge } from '@orkeva/shared';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit } from './canvas-task-visit';
import { apiClient, CanvasEdgeGraphChanged, LockedReviewEdgeConflict, type OrdinaryEdgeHistoryScope } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { edgeActionKey, edgeActionLeases } from './edge-action-lease';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

type ReadEdgeHistoryScope = () => OrdinaryEdgeHistoryScope | null;

export function captureEdgeHistoryVisit(taskId: string): ReadEdgeHistoryScope {
  const origin = captureCanvasTaskVisit(useGraphStore.getState());
  if (!origin || origin.taskId !== taskId) return () => null;
  const scope = { graphId: origin.graphId, graphCreatedAt: origin.graphCreatedAt };
  return () => {
    const route = useLayoutStore.getState().route;
    return route.kind === 'task' && route.taskId === taskId && isCurrentCanvasTaskVisit(origin, useGraphStore.getState()) ? scope : null;
  };
}

function requireOrdinaryHistoryVisit(readScope: ReadEdgeHistoryScope, isZh: boolean): OrdinaryEdgeHistoryScope {
  const scope = readScope();
  if (!scope) throw graphHistoryConflict(isZh);
  return scope;
}

const matchingIdentity = (left: GraphEdge | undefined, right: GraphEdge) =>
  !!left && left.id === right.id && left.source === right.source && left.target === right.target;
const cutFailure = (isZh: boolean) => new Error(isZh ? '无法确认连线断开' : 'Could not confirm connection removal');

function graphHistoryConflict(isZh: boolean) {
  return new CanvasEdgeGraphChanged(isZh ? '画布已变化，无法使用这条旧的撤销或重做记录。'
    : 'The graph changed. This older Undo or Redo entry is no longer available.');
}

function ordinaryHistoryConflict(isZh: boolean) {
  return new LockedReviewEdgeConflict(isZh ? '连线已变化或已固定，无法使用这条旧的撤销记录。请在画布上查看。'
    : 'The connection changed or was fixed. This older Undo or Redo entry is no longer available. Check the canvas.');
}

async function deleteFromOrdinaryHistory(taskId: string, edgeId: string, sameVisit: ReadEdgeHistoryScope, isZh: boolean) {
  const scope = requireOrdinaryHistoryVisit(sameVisit, isZh);
  const origin = captureCanvasTaskVisit(useGraphStore.getState());
  if (!origin || origin.taskId !== taskId) throw graphHistoryConflict(isZh);
  const release = edgeActionLeases.begin(edgeActionKey(origin, edgeId));
  if (!release) throw new Error(isZh ? '连线操作正在进行，请稍后重试。' : 'A connection operation is already in progress. Try again shortly.');
  try {
    const result = await apiClient.deleteEdge(taskId, edgeId, scope);
    if (result?.ok !== true) throw cutFailure(isZh);
    if (result.lockedReviewUndo !== undefined) throw ordinaryHistoryConflict(isZh);
  } catch (error) {
    if (error instanceof CanvasEdgeGraphChanged) throw graphHistoryConflict(isZh);
    if (error instanceof LockedReviewEdgeConflict) throw ordinaryHistoryConflict(isZh);
    throw error;
  } finally { release(); }
}

async function recreateOrdinaryEdge(taskId: string, edge: GraphEdge, sameVisit: ReadEdgeHistoryScope, isZh: boolean) {
  const expectedGraph = requireOrdinaryHistoryVisit(sameVisit, isZh);
  try {
    const result = await apiClient.createEdge(taskId, edge.source, edge.target, edge.payloadMode, edge.edgeKind, {
      label: edge.label, enabled: edge.enabled !== false, expectedGraph,
    });
    const received = result?.edge;
    if (!received || typeof received.id !== 'string' || !received.id.trim() ||
        received.source !== edge.source || received.target !== edge.target ||
        received.payloadMode !== edge.payloadMode || received.edgeKind !== edge.edgeKind ||
        received.label !== edge.label || received.enabled !== (edge.enabled !== false)) {
      throw new Error(isZh ? '未能确认连线已完整恢复，请检查画布。' : 'Could not confirm that the connection was fully restored. Check the canvas.');
    }
    return received.id;
  } catch (error) {
    if (error instanceof CanvasEdgeGraphChanged) throw graphHistoryConflict(isZh);
    if (error instanceof LockedReviewEdgeConflict) throw ordinaryHistoryConflict(isZh);
    throw error;
  }
}

export function recordCreatedEdgeUndo(
  taskId: string, edge: GraphEdge, label: string, isZh: boolean, sameVisit: ReadEdgeHistoryScope,
): void {
  if (!sameVisit()) return;
  const snapshot = { ...edge };
  let currentEdgeId = edge.id;
  useGraphStore.getState().pushUndoEntry({
    label, edgeHistoryMode: 'unlocked-only',
    undo: () => deleteFromOrdinaryHistory(taskId, currentEdgeId, sameVisit, isZh),
    redo: async () => { currentEdgeId = await recreateOrdinaryEdge(taskId, snapshot, sameVisit, isZh); },
  });
}

export async function cutEdgeWithUndo(
  taskId: string, edgeId: string, edge: GraphEdge | null, label: string, isZh: boolean, keepOrdinaryUndo = true,
): Promise<boolean> {
  const origin = captureCanvasTaskVisit(useGraphStore.getState());
  const latest = useGraphStore.getState().graph?.edges.find(candidate => candidate.id === edgeId);
  if (!origin || origin.taskId !== taskId || !edge || !matchingIdentity(latest, edge)) return false;
  const release = edgeActionLeases.begin(edgeActionKey(origin, edgeId));
  if (!release) return false;
  try {
    return await cutOwnedEdge(taskId, edgeId, { ...latest! }, label, isZh, keepOrdinaryUndo);
  } finally {
    release();
  }
}

async function cutOwnedEdge(
  taskId: string, edgeId: string, edge: GraphEdge, label: string, isZh: boolean, keepOrdinaryUndo: boolean,
): Promise<boolean> {
  const original = useGraphStore.getState();
  const sameVisit = captureEdgeHistoryVisit(taskId);
  const knownLocked = original.graph?.taskId === taskId &&
    original.graph.nodes.some((node) => node.reviewDocumentInput?.edgeId === edgeId || node.reviewDocumentInput?.proof?.edgeId === edgeId || node.reviewDocumentInput?.waitFor?.edgeId === edgeId);
  const staleMessage = isZh ? '无法撤销或重做这条固定连线。画布没有被此次操作改动。'
    : 'This fixed connection can no longer be undone or redone. The canvas was not changed.';
  let result: Awaited<ReturnType<typeof apiClient.deleteEdge>>;
  try {
    result = await apiClient.deleteEdge(taskId, edgeId, undefined, requireOrdinaryHistoryVisit(sameVisit, isZh));
  } catch (error) {
    if (error instanceof CanvasEdgeGraphChanged) throw new CanvasEdgeGraphChanged(isZh
      ? '画布已变化，未断开连线。请重新打开任务再试。'
      : 'The graph changed. No connection was removed. Reopen the task and try again.');
    if (error instanceof LockedReviewEdgeConflict && knownLocked) {
      throw new LockedReviewEdgeConflict(isZh ? '固定连线已变化，没有剪断。请刷新画布再试。'
        : 'The fixed connection changed and was not cut. Refresh the canvas and try again.');
    }
    throw cutFailure(isZh);
  }
  if (result?.ok !== true || (result.lockedReviewUndo != null &&
      (typeof result.lockedReviewUndo !== 'string' || !result.lockedReviewUndo.trim()))) throw cutFailure(isZh);
  if (!sameVisit()) return false;

  if (result.lockedReviewUndo !== undefined || knownLocked) {
    let token = result.lockedReviewUndo;
    if (!token) {
      useNotificationStore.getState().notify(isZh
        ? '固定连线已剪断，但本次无法安全撤销。可重新连线后明确选择文档版本。'
        : 'The fixed connection was cut but cannot safely be undone. Reconnect and explicitly choose a document version.',
      { kind: 'warning' });
      return true;
    }
    const toggle = async () => {
      if (!sameVisit() || !token) throw new LockedReviewEdgeConflict(staleMessage);
      try {
        const next = await apiClient.applyLockedReviewEdgeUndo(taskId, token);
        if (next?.ok !== true || typeof next.token !== 'string' || !next.token) throw new Error(isZh
          ? '未能确认固定连线的撤销或重做结果，请检查画布。'
          : 'Undo or Redo could not be confirmed. Check the canvas.');
        token = next.token;
      } catch (error) {
        if (error instanceof LockedReviewEdgeConflict) throw new LockedReviewEdgeConflict(staleMessage);
        throw error;
      }
    };
    useGraphStore.getState().pushUndoEntry({ label, undo: toggle, redo: toggle, edgeHistoryMode: 'fixed-review' });
    return true;
  }
  if (!keepOrdinaryUndo) return true;
  let recreatedId: string | null = null;
  useGraphStore.getState().pushUndoEntry({
    label, edgeHistoryMode: 'unlocked-only',
    undo: async () => {
      recreatedId = await recreateOrdinaryEdge(taskId, edge, sameVisit, isZh);
    },
    redo: async () => {
      if (recreatedId) await deleteFromOrdinaryHistory(taskId, recreatedId, sameVisit, isZh);
    },
  });
  return true;
}

/** One action entry for pointer, inspector and command invocation. The
 * operation cannot clear a newer selection or publish an old visit's result. */
export async function executeEdgeCut(taskId: string, edgeId: string, label: string, isZh: boolean): Promise<boolean> {
  const initial = useGraphStore.getState(), origin = captureCanvasTaskVisit(initial);
  const edge = initial.graph?.edges.find(candidate => candidate.id === edgeId);
  const current = () => {
    const route = useLayoutStore.getState().route;
    return !!origin && route.kind === 'task' && route.taskId === taskId &&
      isCurrentCanvasTaskVisit(origin, useGraphStore.getState());
  };
  if (!origin || origin.taskId !== taskId || !edge || !current()) return false;
  try {
    if (!(await cutEdgeWithUndo(taskId, edgeId, edge, label, isZh)) || !current()) return false;
    const state = useGraphStore.getState();
    const latest = state.graph?.edges.find(candidate => candidate.id === edgeId);
    if (state.selectedEdgeId === edgeId && (!latest || matchingIdentity(latest, edge))) state.selectEdge(null);
    useNotificationStore.getState().notify(label);
    return true;
  } catch (error) {
    if (!current()) return false;
    throw error;
  }
}
