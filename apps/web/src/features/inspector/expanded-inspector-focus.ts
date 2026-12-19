import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Graph } from '@orkeva/shared';
import { useGraphStore } from '../../stores/graphStore';
import { hasOpenDialogs, hasOpenPopovers, type DialogLayer } from '../../components/ui/Dialog';

type InspectorIdentity = {
  taskId: string;
  graphId: string;
  graphCreatedAt: number;
  nodeId: string;
};

type InspectorVisit = InspectorIdentity & { visit: number };
type InspectorState = {
  activeTaskId: string | null;
  loadingTask: boolean;
  graph: Pick<Graph, 'id' | 'taskId' | 'createdAt'> & { nodes: ReadonlyArray<{ id: string }> } | null;
  selectedNodeId: string | null;
  getTaskVisit: () => number;
};

export function isExpandedInspectorVisit(origin: InspectorVisit, current: InspectorState): boolean {
  const { graph } = current;
  return !current.loadingTask && origin.visit === current.getTaskVisit() &&
    origin.taskId === current.activeTaskId && origin.taskId === graph?.taskId &&
    origin.graphId === graph.id && origin.graphCreatedAt === graph.createdAt &&
    origin.nodeId === current.selectedNodeId && graph.nodes.some((node) => node.id === origin.nodeId);
}

function keyboardActivation(button: HTMLButtonElement, detail: number): boolean {
  return detail === 0 && button.ownerDocument.activeElement === button;
}

function focusAvailableButton(button: HTMLButtonElement | null, doc: Document) {
  // Only replace focus lost to this layer's unmount; never steal another element's focus.
  if (!button?.isConnected || doc.activeElement !== doc.body || !doc.hasFocus() ||
      doc.visibilityState !== 'visible' || button.disabled ||
      button.closest('[inert], [hidden], [aria-hidden="true"]')) return;
  const view = doc.defaultView;
  if (!view || view.getComputedStyle(button).visibility !== 'visible') return;
  const rect = button.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || rect.right <= 0 || rect.bottom <= 0 ||
      rect.left >= view.innerWidth || rect.top >= view.innerHeight) return;
  button.focus({ preventScroll: true });
}

export function useExpandedInspectorFocus() {
  const [open, setOpen] = useState(false);
  const request = useRef<{
    origin: InspectorVisit;
    keyboard: boolean;
    doc: Document;
    stage: 'enter' | 'open' | 'return';
  } | null>(null);

  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const expandedRegionRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<DialogLayer>(null);

  useLayoutEffect(() => useGraphStore.subscribe((state) => {
    if (request.current && !isExpandedInspectorVisit(request.current.origin, state)) {
      // Observe every store emission, including A→B→A before a React render.
      request.current = null;
      setOpen(false);
    }
  }), []);

  // Child Dialogs have registered/cleaned their layer before this parent effect.
  useEffect(() => {
    const current = request.current;
    if (!current) return;
    if (!isExpandedInspectorVisit(current.origin, useGraphStore.getState())) {
      request.current = null;
      setOpen(false);
      return;
    }
    if (open && current.stage === 'enter') {
      current.stage = 'open';
      if (current.keyboard && layerRef.current?.isTopmost()) focusAvailableButton(closeButtonRef.current, current.doc);
    } else if (!open) {
      request.current = null;
      if (current.stage === 'return' && !hasOpenDialogs() && !hasOpenPopovers()) {
        focusAvailableButton(expandButtonRef.current, current.doc);
      }
    }
  }, [open]);

  function openFrom(button: HTMLButtonElement, detail: number, identity: InspectorIdentity) {
    if (expandButtonRef.current !== button || request.current) return;
    const keyboard = keyboardActivation(button, detail);
    // The underlying inspector is still tabbable when another layer is up.
    // Do not turn a background shortcut into a new topmost Dialog.
    if (keyboard && (hasOpenDialogs() || hasOpenPopovers())) return;
    const state = useGraphStore.getState();
    const origin = { ...identity, visit: state.getTaskVisit() };
    if (!isExpandedInspectorVisit(origin, state)) return;
    request.current = { origin, keyboard, doc: button.ownerDocument, stage: 'enter' };
    setOpen(true);
  }

  function close(keyboardTarget: EventTarget | null = null) {
    const current = request.current;
    if (current?.keyboard && current.stage === 'open' && keyboardTarget === current.doc.activeElement &&
        keyboardTarget instanceof Node && expandedRegionRef.current?.contains(keyboardTarget) &&
        isExpandedInspectorVisit(current.origin, useGraphStore.getState())) {
      current.stage = 'return';
    } else {
      request.current = null;
    }
    setOpen(false);
  }

  function closeFrom(button: HTMLButtonElement, detail: number) {
    const keyboard = keyboardActivation(button, detail);
    // Focus can still reach a lower Dialog through the tab order. Do not close
    // it via the keyboard while a confirmation or popover owns this action.
    if (keyboard && !layerRef.current?.isTopmost()) return;
    close(keyboard ? button : null);
  }

  return { open, openFrom, close, closeFrom, expandButtonRef, closeButtonRef, expandedRegionRef, layerRef };
}
