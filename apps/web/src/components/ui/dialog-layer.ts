import { createContext, useContext, useLayoutEffect, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

/**
 * Tracks nested open dialogs & popovers so pressing Escape ONLY closes the topmost
 * popover or dialog instead of slamming parent dialogs shut simultaneously.
 */
type DialogEntry = {
  id: string; name?: string; ancestors: readonly string[]; panel: HTMLDivElement;
  baseZ: number; refocus: () => void; refocusVisible: () => boolean;
};
const emptyScope: readonly string[] = [];
export const DialogFocusScope = createContext(emptyScope);
const dialogStack: DialogEntry[] = [];
const popoverStack: { id: string; anchor: HTMLElement }[] = [];
const documents = new WeakMap<Document, {
  previousInert: Map<HTMLElement, boolean>;
  observer: MutationObserver;
}>();
const ownedPortals = new Map<string, Set<HTMLElement>>();

/** Bind a body portal to its React-owned dialog before the portal takes focus. */
export function useDialogOwnedPortal(ref: RefObject<HTMLElement | null>, mounted = true) {
  const owner = useContext(DialogFocusScope).at(-1);
  useLayoutEffect(() => {
    const portal = ref.current;
    if (!portal || !mounted) return;
    portal.dataset.dialogPortal = '';
    const portals = owner ? ownedPortals.get(owner) ?? new Set<HTMLElement>() : undefined;
    if (owner && portals) {
      portals.add(portal);
      ownedPortals.set(owner, portals);
    }
    syncIsolation(portal.ownerDocument);
    return () => {
      if (owner && portals) {
        portals.delete(portal);
        if (!portals.size && ownedPortals.get(owner) === portals) ownedPortals.delete(owner);
      }
      syncIsolation(portal.ownerDocument);
    };
  }, [owner, ref, mounted]);
}

/** Preserve the caller's React modal owner through a DOM body portal. */
export function DialogOwnedPortal({ root, children }: { root: RefObject<HTMLElement | null>; children: ReactNode }) {
  useDialogOwnedPortal(root);
  return typeof document === 'undefined' ? null : createPortal(children, document.body);
}

export function hasOpenDialogs(): boolean {
  return dialogStack.length > 0;
}

export function pushPopoverLayer(id: string, anchor: HTMLElement | null): void {
  if (anchor && !popoverStack.some(layer => layer.id === id)) popoverStack.push({ id, anchor });
}

export function popPopoverLayer(id: string): void {
  const idx = popoverStack.findIndex(layer => layer.id === id);
  if (idx >= 0) popoverStack.splice(idx, 1);
}

function topPopoverLayer() {
  for (let index = popoverStack.length - 1; index >= 0; index--) {
    const layer = popoverStack[index]!;
    if (layer.anchor.isConnected && !layer.anchor.closest('[inert]')) return layer;
  }
  return undefined;
}

export function isTopPopoverLayer(id: string): boolean {
  return topPopoverLayer()?.id === id;
}

export function hasOpenPopovers(): boolean {
  return topPopoverLayer() !== undefined;
}

export type DialogLayer = {
  isTopmost: () => boolean;
  /** Preserve the initiating action's focus if this dialog is replaced in the same commit. */
  handoffReturnFocus: () => void;
};

type DialogOpener = { opener: HTMLElement; awaitOpener: boolean };
type DialogFocusHandoff = DialogOpener & { source: HTMLElement };
const pendingDialogOpeners = new WeakMap<Document, DialogFocusHandoff>();

/** Called on layout cleanup, before a replacing dialog runs its layout effect. */
export function offerDialogFocusHandoff(source: HTMLElement, opener: HTMLElement, awaitOpener: boolean) {
  const doc = source.ownerDocument;
  const active = doc.activeElement;
  if (opener === doc.body || !opener.isConnected || opener.ownerDocument !== doc ||
      (active && active !== doc.body && !source.contains(active))) return;
  const handoff = { source, opener, awaitOpener };
  pendingDialogOpeners.set(doc, handoff);
  queueMicrotask(() => {
    if (pendingDialogOpeners.get(doc) === handoff) pendingDialogOpeners.delete(doc);
  });
}

/** A new layer consumes the handoff once; a new, live focus always takes priority. */
export function takeDialogFocusHandoff(doc: Document, destination?: HTMLElement): DialogOpener | undefined {
  const pending = pendingDialogOpeners.get(doc);
  if (!pending) return;
  pendingDialogOpeners.delete(doc);
  const active = doc.activeElement;
  if (!pending.opener.isConnected || (active && active !== doc.body &&
      !pending.source.contains(active) && !destination?.contains(active))) return;
  return { opener: pending.opener, awaitOpener: pending.awaitOpener };
}

export function isTopDialog(id: string) {
  return dialogStack.at(-1)?.id === id;
}

export function ownsDialogEscape(id: string) {
  return !hasOpenPopovers() && isTopDialog(id);
}

export function ownsDialogFocus(name: string, element: Element | null): boolean {
  const layer = dialogStack.at(-1);
  return Boolean(layer && layer.name === name && element && !hasOpenPopovers() && layer.panel.contains(element));
}

function syncIsolation(doc: Document) {
  const layers = dialogStack.filter(layer => layer.panel.ownerDocument === doc);
  const top = layers.at(-1);
  let state = documents.get(doc);
  if (!top) {
    if (state) {
      state.observer.disconnect();
      for (const [element, inert] of state.previousInert) element.inert = inert;
      documents.delete(doc);
    }
    return;
  }
  if (!state) {
    const observer = new MutationObserver(() => syncIsolation(doc));
    // Menus and other portals can mount after the modal. Only owned
    // portals participate above the backdrop; everything else remains inert.
    observer.observe(doc.body, { childList: true });
    state = { previousInert: new Map(), observer };
    documents.set(doc, state);
  }
  const portals = [...ownedPortals.get(top.id) ?? []];
  const foreground = (element: HTMLElement) => element.contains(top.panel) ||
    portals.some(portal => element.contains(portal));
  for (const [element, inert] of state.previousInert) {
    if (element.parentElement !== doc.body || foreground(element)) {
      element.inert = inert;
      state.previousInert.delete(element);
    }
  }
  for (const element of doc.body.children) {
    if (!(element instanceof HTMLElement) || foreground(element) || state.previousInert.has(element)) continue;
    state.previousInert.set(element, element.inert);
    element.inert = true;
  }
  // DOM insertion order can differ from React ownership when a parent and
  // child mount in the same commit. Visual order must match focus and Escape.
  let z = 0;
  for (const layer of layers) {
    z = Math.max(z + 1, layer.baseZ);
    if (layer.panel.parentElement) layer.panel.parentElement.style.zIndex = String(z);
  }
}

export function isOwnedDialogPortal(id: string, target: Node): boolean {
  return [...ownedPortals.get(id) ?? []].some(portal => portal.contains(target));
}

export function topDialogFor(doc: Document) {
  for (let index = dialogStack.length - 1; index >= 0; index--) {
    const layer = dialogStack[index]!;
    if (layer.panel.ownerDocument === doc) return layer;
  }
  return undefined;
}

/** Only the foreground dialog that owns the clipped popover may choose a recovery target. */
export function restoreOwningDialogVisibleFocus(surface: HTMLElement | null): boolean {
  if (!surface) return false;
  const owner = topDialogFor(surface.ownerDocument);
  return Boolean(owner && (owner.panel.contains(surface) || isOwnedDialogPortal(owner.id, surface)) &&
    owner.refocusVisible());
}

export function registerDialogLayer(layer: DialogEntry) {
  // Layout effects run from children to parents on a simultaneous mount.
  // Keep the owned child ahead of the parent for both focus and Escape.
  const firstChild = dialogStack.findIndex(candidate => candidate.ancestors.includes(layer.id));
  if (firstChild < 0) dialogStack.push(layer);
  else dialogStack.splice(firstChild, 0, layer);
  const doc = layer.panel.ownerDocument;
  syncIsolation(doc);
  return () => {
    const index = dialogStack.indexOf(layer);
    if (index >= 0) dialogStack.splice(index, 1);
    syncIsolation(doc);
  };
}
