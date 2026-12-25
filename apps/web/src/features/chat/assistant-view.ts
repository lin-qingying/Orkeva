import { hasOpenDialogs, hasOpenPopovers } from '../../components/ui/dialog-layer';
import { restoreVisibleFocus } from '../../components/ui/focus-visibility';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';

type AssistantPlacement = { open: boolean; docked: boolean };
export type AssistantFocusSource = 'dock' | 'drawer' | 'open-action' | 'other';
export type AssistantFocusDestination = 'dock' | 'titlebar';

/** Only transitions that remove or disable a focused action need a handoff. */
export function assistantFocusDestination(
  source: AssistantFocusSource, before: AssistantPlacement, after: AssistantPlacement,
): AssistantFocusDestination | undefined {
  if (before.open && !after.open && (source === 'dock' || source === 'drawer')) return 'titlebar';
  if (before.open && after.open && before.docked !== after.docked && source === 'dock') return 'dock';
  if (!before.open && after.open && source === 'open-action') return 'dock';
  return undefined;
}

export type AssistantFocusOwner = { taskId: string; visit: number };
type Handoff = {
  source: HTMLElement;
  owner: AssistantFocusOwner;
  after: AssistantPlacement;
  destination: AssistantFocusDestination;
};

let pending: Handoff | undefined;

function placement(): AssistantPlacement {
  const { assistantOpen, assistantDocked } = useLayoutStore.getState();
  return { open: assistantOpen, docked: assistantDocked };
}

function canvasOwner(): AssistantFocusOwner | undefined {
  const { route } = useLayoutStore.getState();
  const { activeTaskId, graph, forceCanvasTaskId, getTaskVisit } = useGraphStore.getState();
  if (route.kind !== 'task' || activeTaskId !== route.taskId ||
      !(graph?.nodes.length || forceCanvasTaskId === activeTaskId)) return undefined;
  return { taskId: route.taskId, visit: getTaskVisit() };
}

export function assistantHandoffMatches(owner: AssistantFocusOwner, after: AssistantPlacement,
  current: AssistantFocusOwner | undefined, actual: AssistantPlacement): boolean {
  return current?.taskId === owner.taskId && current.visit === owner.visit &&
    actual.open === after.open && actual.docked === after.docked;
}

function foregroundOwnsFocus(doc: Document): boolean {
  const state = useLayoutStore.getState();
  return !doc.hasFocus() || doc.visibilityState === 'hidden' || state.settingsOpen || state.searchEverywhereOpen ||
    state.changesDrawerOpen || Boolean(state.projectSettingsId || state.filePreview) || hasOpenDialogs() || hasOpenPopovers();
}

function sourceKind(source: HTMLElement): AssistantFocusSource {
  if (source.closest('[data-assistant-dock-toggle]')) return 'dock';
  if (source.closest('[data-assistant-drawer]')) return 'drawer';
  if (source.closest('[data-assistant-open-action]')) return 'open-action';
  return 'other';
}

function prepareHandoff(before: AssistantPlacement, after: AssistantPlacement) {
  pending = undefined;
  if (typeof document === 'undefined' || foregroundOwnsFocus(document)) return;
  const source = document.activeElement;
  if (!(source instanceof HTMLElement)) return;
  const owner = canvasOwner();
  const destination = assistantFocusDestination(sourceKind(source), before, after);
  if (owner && destination) pending = { source, owner, after, destination };
}

/** A trusted pointer action may leave focus on body (e.g. touch/browser
 * differences). Give it ownership only when no other control has focus. */
export function claimAssistantActionFocus(source: HTMLElement) {
  const doc = source.ownerDocument;
  if (doc.activeElement === doc.body && !foregroundOwnsFocus(doc)) restoreVisibleFocus(source);
}

export function setAssistantViewOpen(open: boolean) {
  const before = placement();
  if (before.open === open) return;
  prepareHandoff(before, { ...before, open });
  useLayoutStore.getState().setAssistantOpen(open);
}

export function toggleAssistantView(): boolean {
  const before = placement().open;
  setAssistantViewOpen(!before);
  return before;
}

export function setAssistantViewDocked(docked: boolean) {
  const before = placement();
  if (before.docked === docked) return;
  prepareHandoff(before, { ...before, docked });
  useLayoutStore.getState().setAssistantDocked(docked);
}

/** Consume exactly once, after React has committed the new placement, never
 * asynchronously. A later route, modal, window, or explicitly focused control
 * always wins over an obsolete focus owner. */
export function settleAssistantFocus(main: HTMLElement | null) {
  const handoff = pending;
  pending = undefined;
  if (!main || !handoff) return;
  const { source, owner, after, destination } = handoff;
  const doc = main.ownerDocument;
  const current = canvasOwner();
  const actual = placement();
  if (source.ownerDocument !== doc || foregroundOwnsFocus(doc) || !assistantHandoffMatches(owner, after, current, actual)) return;

  const active = doc.activeElement;
  if (active !== doc.body && active !== source) return;
  // A stable and still-usable source never needs forced recovery.
  if (source.isConnected && !source.matches(':disabled,[aria-disabled="true"]') && active === source) return;
  const title = doc.querySelector<HTMLElement>('[data-assistant-titlebar-toggle]');
  if (destination === 'dock') {
    restoreVisibleFocus(main.querySelector<HTMLElement>('[data-assistant-drawer] [data-assistant-dock-toggle]'), title);
  } else {
    restoreVisibleFocus(title, main.querySelector<HTMLElement>('[data-assistant-open-action]'));
  }
}

export function clearAssistantFocusHandoff() { pending = undefined; }
