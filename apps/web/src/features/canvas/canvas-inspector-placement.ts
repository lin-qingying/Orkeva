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

export type InspectorSize = { width: number; height: number };

const INSPECTOR_MARGIN = 12;
const TOOLBAR_RESERVE = 62;

/** A panel only anchors when the canvas has enough usable room for content and
 * its controls. A cramped canvas (including a floating assistant) can still
 * inspect via the viewport without changing the user's sidebar selection. */
export function fitAnchoredInspector(canvas: InspectorSize, preferred: InspectorSize, rightReserved = 0) {
  const width = canvas.width - rightReserved - 2 * INSPECTOR_MARGIN;
  const height = canvas.height - INSPECTOR_MARGIN - TOOLBAR_RESERVE;
  return width < 320 || height < 220
    ? { mode: 'viewport' as const, ...preferred }
    : { mode: 'anchored' as const, width: Math.min(width, preferred.width), height: Math.min(height, preferred.height) };
}

export function needsViewportInspectorDock(workspace: InspectorSize) {
  return workspace.width < 320 || workspace.height < (workspace.width <= 760 ? 326 : 220);
}

/** Shared viewport fallback for both inspector types. The same DOM stays
 * mounted, with an anchored panel centred and a constrained dock at the bottom.
 * Using dynamic viewport units keeps both edges within the visible viewport. */
export function viewportInspectorStyle(preferred: InspectorSize, docked = false, canvasTop = 0) {
  const width = `min(${preferred.width}px, calc(100dvw - 24px))`;
  // Reserve the real titlebar height and a bottom navigation strip. On an
  // exceptionally short window, reduce those reserves rather than losing
  // the inspector itself (header and scrolling body).
  const top = `clamp(12px, calc(100dvh - 282px), ${Math.max(12, Math.ceil(canvasTop) + 12)}px)`;
  const bottom = 'clamp(12px, calc(100dvh - 232px), 62px)';
  const maxHeight = `min(${preferred.height}px, calc(100dvh - (${top}) - (${bottom})))`;
  return {
    left: '50%',
    translate: '-50% 0',
    ...(docked
      ? { bottom, maxHeight: `min(${maxHeight}, max(300px, 60dvh))` }
      : { top: `calc(${top} + max(0px, (100dvh - ${top} - ${bottom} - ${preferred.height}px) / 2))`, maxHeight }),
    width,
  };
}
