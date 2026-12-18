export type InspectorPlacement = 'anchored' | 'docked';

export function inspectorPlacementScope(
  taskId: string | null,
  graph: { id: string; createdAt: number } | null,
  selectedNodeId: string | null,
  loadingTask: boolean,
): string | null {
  return taskId && graph && selectedNodeId && !loadingTask
    ? JSON.stringify([taskId, graph.id, graph.createdAt, selectedNodeId]) : null;
}

type SelectedInspector = {
  activeTaskId: string | null;
  graph: { id: string; createdAt: number } | null;
  selectedNodeId: string | null;
  loadingTask: boolean;
};

/** Use store emissions rather than rendered effects so an A→closed→A visit
 * cannot silently keep the old dock when React batches those updates. */
export function didInspectorVisitChange(state: SelectedInspector, previous: SelectedInspector) {
  return state.loadingTask || state.activeTaskId !== previous.activeTaskId
    || state.selectedNodeId !== previous.selectedNodeId || state.graph?.id !== previous.graph?.id
    || state.graph?.createdAt !== previous.graph?.createdAt;
}

export function followInspectorFileDrop(placement: InspectorPlacement, carriesFile: boolean) {
  if (placement === 'anchored') return 'canvas';
  return carriesFile ? 'block-file' : 'native';
}

/** Moving the inspector is not an instruction to blur and save a local editor. */
export function keepInspectorEditorFocus(
  active: HTMLElement | null, inspector: HTMLElement | null, button: HTMLElement,
) {
  return active !== null && inspector?.contains(active) === true && active !== button
    && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable === true);
}
