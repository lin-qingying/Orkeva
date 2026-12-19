import type { Graph, Position } from '@orkeva/shared';
import { hasLocalSession } from '../../services/local-session';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { resolveLocale, translate } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

interface PositionNoticeState {
  activeTaskId: string | null;
  graph: Graph | null;
  layoutPositions: Record<string, Position>;
  getTaskVisit: () => number;
}

type Move = Position & { nodeId: string };
const samePosition = (a: Position, b: Position) => a.x === b.x && a.y === b.y;

export function createDragPositionNotice<State extends PositionNoticeState>(
  get: () => State,
  subscribe: (listener: (state: State, previous: State) => void) => () => void,
) {
  const pending = new Map<string, symbol>();

  return (taskId: string, moves: readonly Move[]) => {
    if (!moves.length) return () => {};
    const start = get();
    const graph = start.graph;
    const visit = start.getTaskVisit();
    const onTaskRoute = () => {
      const { route } = useLayoutStore.getState();
      return route.kind === 'task' && route.taskId === taskId;
    };
    if (start.activeTaskId !== taskId || graph?.taskId !== taskId || !onTaskRoute()) return () => {};

    const token = Symbol();
    const watched = new Map<string, { visible: Position; stored: Position; positioned?: boolean }>();
    for (const move of moves) {
      const node = graph.nodes.find((item) => item.id === move.nodeId);
      if (!node) continue;
      const visible = start.layoutPositions[move.nodeId] ?? node.position;
      if (!samePosition(visible, move)) continue;
      watched.set(move.nodeId, { visible: { ...visible }, stored: { ...node.position }, positioned: node.userPositioned });
      pending.set(move.nodeId, token);
    }
    if (!watched.size) return () => {};

    let stopGraph: (() => void) | undefined;
    let stopRoute: (() => void) | undefined;
    const detach = () => {
      stopGraph?.();
      stopRoute?.();
      stopGraph = undefined;
      stopRoute = undefined;
    };
    const prune = () => {
      const state = get();
      const current = state.graph;
      const sameScope = state.getTaskVisit() === visit && state.activeTaskId === taskId &&
        current?.taskId === taskId && current.id === graph.id && current.createdAt === graph.createdAt && onTaskRoute();
      for (const [id, prior] of watched) {
        const node = sameScope ? current.nodes.find((item) => item.id === id) : undefined;
        if (!node || pending.get(id) !== token ||
            !samePosition(state.layoutPositions[id] ?? node.position, prior.visible) ||
            !samePosition(node.position, prior.stored) || node.userPositioned !== prior.positioned) {
          watched.delete(id);
          if (pending.get(id) === token) pending.delete(id);
        }
      }
      if (!watched.size) detach();
    };
    stopGraph = subscribe((state, previous) => {
      if (state.activeTaskId !== previous.activeTaskId || state.graph !== previous.graph ||
          state.layoutPositions !== previous.layoutPositions) prune();
    });
    stopRoute = useLayoutStore.subscribe((state, previous) => {
      if (state.route !== previous.route) prune();
    });

    return (failed: boolean, error?: unknown) => {
      prune();
      const unconfirmed = watched.size > 0;
      for (const id of watched.keys()) if (pending.get(id) === token) pending.delete(id);
      detach();
      // Do not re-send or roll back. This API may have saved before a dropped
      // reply, and its response is not a committed position/readback token.
      if (failed && unconfirmed && hasLocalSession() && !(error instanceof Error && error.name === 'AbortError')) {
        const locale = resolveLocale(useSettingsStore.getState().settings?.locale);
        useNotificationStore.getState().notify(translate(locale, 'canvas.dragPositionUnconfirmed'), { kind: 'error', announce: true });
      }
    };
  };
}
