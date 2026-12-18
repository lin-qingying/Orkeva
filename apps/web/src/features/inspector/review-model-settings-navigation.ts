import type { Graph } from '@orkeva/shared';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import type { BlockedReviewModelInspection } from './review-input-inspection-scope';

export type ReadInspectorDraft = () => boolean;

export const reviewModelSettingsActionSelector = '[data-review-model-settings-action]';

export function isReviewModelSettingsFocusTarget(target: EventTarget | null): boolean {
  return typeof Element !== 'undefined' && target instanceof Element &&
    target.closest(reviewModelSettingsActionSelector) !== null;
}

type SavedInspectorFields = { title?: string; prompt: string; budget: number };
type InspectorFieldDrafts = { title: string; prompt: string; budget?: string };

export function hasInspectorFieldDraft(saved: SavedInspectorFields, draft: InspectorFieldDrafts): boolean {
  return (saved.title !== undefined && saved.title !== draft.title) || saved.prompt !== draft.prompt ||
    (draft.budget !== undefined && String(saved.budget) !== draft.budget);
}

export function preserveInspectorDraftOnActivation(
  readDraft: ReadInspectorDraft, event: Pick<Event, 'preventDefault'>,
): boolean {
  if (!readDraft()) return false;
  event.preventDefault();
  return true;
}

export function inspectBlockedReviewModelSettings(
  request: BlockedReviewModelInspection, observedGraph: Graph, readDraft: ReadInspectorDraft,
): boolean {
  const { route } = useLayoutStore.getState();
  const state = useGraphStore.getState();
  // A replacement snapshot can carry the same reason and pin, even with the
  // same timestamp. Only the graph currently showing this button owns it.
  if (route.kind !== 'task' || route.taskId !== request.taskId || state.graph !== observedGraph ||
      state.planningPendingTaskId === request.taskId || readDraft()) return false;
  return state.inspectReviewInput(request);
}
