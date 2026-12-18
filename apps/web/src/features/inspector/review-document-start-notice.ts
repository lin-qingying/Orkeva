import type { Graph, ReviewDocumentIssue } from '@orkeva/shared';
import { apiClient } from '../../services/api-client';
import { ReviewDocumentStartError } from '../../services/review-document-start-error';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { labelReviewDocumentIssue } from './ReviewDocumentInput';
import {
  captureReviewStartScope, exactReviewForInspection, reviewInputInspectionFor, sameReviewGraphVisit, type ReviewStartScope,
} from './review-input-inspection-scope';

export function captureReviewStartAttempt(taskId: string, graph: Graph | null) {
  const state = useGraphStore.getState();
  if (!state.loadingTask && state.graph === graph && state.activeTaskId === taskId) {
    return captureReviewStartScope(graph, taskId, state.getTaskVisit());
  }
}

function issueForFailedStart(reason: ReviewDocumentIssue, isZh: boolean) {
  if (reason === 'verification-unavailable') {
    return isZh ? '无法核验固定文档。' : 'The fixed document could not be verified.';
  }
  return labelReviewDocumentIssue(reason, isZh);
}

function isVisibleTask(taskId: string) {
  const { route } = useLayoutStore.getState();
  return route.kind === 'task' && route.taskId === taskId;
}

export function isCurrentStartVisit(scope: ReviewStartScope | undefined): boolean {
  const state = useGraphStore.getState();
  return !!scope && isVisibleTask(scope.taskId) && !state.loadingTask &&
    sameReviewGraphVisit(scope, state.graph, state.activeTaskId, state.getTaskVisit());
}

export function reportReviewDocumentStartError(error: unknown, scope: ReviewStartScope | undefined, isZh: boolean): boolean {
  if (!(error instanceof ReviewDocumentStartError)) return false;
  const notify = useNotificationStore.getState().notify;
  const state = useGraphStore.getState();
  const headline = isZh ? '审查未启动' : 'Review did not start';
  const unconfirmed = isZh ? '无法确认当前固定输入，请在画布上重新查看。' : 'The current fixed input could not be verified. Check it on the canvas.';
  const presentation = { kind: 'error', durationMs: 0, canvasReadOnly: true } as const;
  // A response from a task that is no longer open is not a diagnostic for this canvas.
  if (!scope || !isCurrentStartVisit(scope)) return true;
  const request = reviewInputInspectionFor(scope, error.nodeId);
  const node = request && exactReviewForInspection(request, state.graph, state.activeTaskId, state.getTaskVisit());
  if (!request || !node) {
    notify(`${headline} · ${unconfirmed}`, presentation);
    return true;
  }
  const namesakes = state.graph?.nodes.filter((other) => other.type === 'review' && other.title === node.title) ?? [];
  const occurrence = namesakes.indexOf(node) + 1;
  const qualifier = namesakes.length > 1
    ? (isZh ? `（同名审查 ${occurrence}/${namesakes.length}）` : ` (same-name Review ${occurrence}/${namesakes.length})`)
    : '';
  const reason = issueForFailedStart(error.reason, isZh);
  // The server identifies the rejected node and reason, not the pin revision
  // it checked. The captured browser pin is only a navigation guard.
  notify(`${headline} · ${node.title}${qualifier} · ${reason}`, {
    ...presentation,
    actionLabel: isZh ? '查看固定文档输入' : 'View fixed document input',
    onAction: () => {
      if (!isVisibleTask(request.taskId)) return;
      const state = useGraphStore.getState();
      if (!state.inspectReviewInput(request) && !state.loadingTask &&
          sameReviewGraphVisit(request, state.graph, state.activeTaskId, state.getTaskVisit())) {
        notify(unconfirmed, { kind: 'warning', canvasReadOnly: true });
      }
    },
  });
  return true;
}

/** All node rerun affordances share the existing request and its actual outcome. */
export async function rerunWithReviewInputFeedback(
  taskId: string, nodeId: string, scope: ReviewStartScope | undefined, isZh: boolean,
): Promise<boolean> {
  try {
    return (await apiClient.rerunNode(taskId, nodeId)).ok === true;
  } catch (error) {
    if (!reportReviewDocumentStartError(error, scope, isZh)) {
      useNotificationStore.getState().notify(error instanceof Error ? error.message : (isZh ? '重跑失败' : 'Rerun failed'),
        { kind: 'error' });
    }
    return false;
  }
}
