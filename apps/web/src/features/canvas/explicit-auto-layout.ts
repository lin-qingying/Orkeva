import type { Graph, Position } from '@orkeva/shared';
import { isCurrentCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';

export type LayoutPositions = Record<string, Position>;
export type AutoLayoutOperation = {
  origin: CanvasTaskVisit;
  id: number;
  phase: 'arranging' | 'saving' | 'arrange-error' | 'save-error';
  positions?: LayoutPositions;
  retrying?: boolean;
  fitAllowed: boolean;
};
export type AutoLayoutFit = { origin: CanvasTaskVisit; positions: LayoutPositions };

type LayoutState = {
  activeTaskId: string | null;
  loadingTask: boolean;
  graph: Graph | null;
  getTaskVisit(): number;
  layoutPositions: LayoutPositions;
  userPositions: LayoutPositions;
  explicitAutoLayout: AutoLayoutOperation | null;
  explicitAutoLayoutFit: AutoLayoutFit | null;
};

export function sameLayoutPosition(a: Position | undefined, b: Position | undefined) {
  return !!a && !!b && a.x === b.x && a.y === b.y;
}

/** A receipt or retry owns precisely the arrangement still visible in this visit. */
export function currentLayoutPositions(origin: CanvasTaskVisit, positions: LayoutPositions, state: LayoutState) {
  if (!isCurrentCanvasTaskVisit(origin, state)) return false;
  const nodes = state.graph!.nodes;
  return nodes.length === Object.keys(positions).length && nodes.every(node =>
    !state.userPositions[node.id] && sameLayoutPosition(state.layoutPositions[node.id], positions[node.id]));
}

/** Newer drags own their nodes; retry can still save unaffected arranged
 * positions without resetting or resending a newer user's position. */
export function remainingLayoutPositions(origin: CanvasTaskVisit, positions: LayoutPositions, state: LayoutState): LayoutPositions {
  if (!isCurrentCanvasTaskVisit(origin, state)) return {};
  return Object.fromEntries(state.graph!.nodes.flatMap(node => {
    const intended = positions[node.id];
    return intended && !state.userPositions[node.id] && sameLayoutPosition(state.layoutPositions[node.id], intended)
      ? [[node.id, intended]] : [];
  }));
}

export function currentExplicitAutoLayout(state: LayoutState) {
  const operation = state.explicitAutoLayout;
  if (!operation || !isCurrentCanvasTaskVisit(operation.origin, state)) return null;
  if (operation.phase === 'save-error' && (!operation.positions ||
      !Object.keys(remainingLayoutPositions(operation.origin, operation.positions, state)).length)) return null;
  return operation;
}

export function explicitAutoLayoutBusy(operation: AutoLayoutOperation | null) {
  return operation?.phase === 'arranging' || operation?.phase === 'saving';
}

export function currentExplicitAutoLayoutFit(state: LayoutState) {
  const fit = state.explicitAutoLayoutFit;
  return fit && currentLayoutPositions(fit.origin, fit.positions, state) ? fit : null;
}

/** Preserve legacy overlapping ordinary writes, but order an explicit reset
 * against both older and subsequent position writes to this exact graph. */
export function createLayoutPositionWrites<T>() {
  type Group = { pending: Set<Promise<T | undefined>>; barrier?: Promise<T | undefined> };
  const groups = new Map<string, Group>();
  return (key: string, explicit: boolean, write: () => Promise<T | undefined>): Promise<T | undefined> => {
    let group = groups.get(key);
    if (!group) { group = { pending: new Set() }; groups.set(key, group); }
    const previous = explicit ? [...group.pending] : group.barrier ? [group.barrier] : [];
    const request = previous.length ? Promise.allSettled(previous).then(write) : write();
    group.pending.add(request);
    if (explicit) group.barrier = request;
    const owned = group;
    const cleanup = () => {
      owned.pending.delete(request);
      if (owned.barrier === request) owned.barrier = undefined;
      if (!owned.pending.size && groups.get(key) === owned) groups.delete(key);
    };
    void request.then(cleanup, cleanup);
    return request;
  };
}
