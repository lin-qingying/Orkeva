/** Identity survives ordinary graph updates, but not navigation/reload or a replaced graph. */
export type CanvasTaskSession = Readonly<{ taskId: string; visit: number }>;
export type CanvasTaskVisit = Readonly<CanvasTaskSession & { graphId: string; graphCreatedAt: number }>;

type CanvasSessionState = {
  activeTaskId: string | null;
  loadingTask: boolean;
  getTaskVisit(): number;
};
type CanvasVisitState = CanvasSessionState & {
  graph: { taskId: string; id: string; createdAt: number } | null;
};

/** A forced empty canvas can have a live task visit before a graph is created. */
export function captureCanvasTaskSession(state: CanvasSessionState): CanvasTaskSession | null {
  return state.activeTaskId && !state.loadingTask ? { taskId: state.activeTaskId, visit: state.getTaskVisit() } : null;
}

export function isCurrentCanvasTaskSession(origin: CanvasTaskSession, state: CanvasSessionState): boolean {
  return !state.loadingTask && state.activeTaskId === origin.taskId && state.getTaskVisit() === origin.visit;
}

export function captureCanvasTaskVisit(state: CanvasVisitState): CanvasTaskVisit | null {
  const session = captureCanvasTaskSession(state);
  const graph = state.graph;
  return session && graph?.taskId === session.taskId
    ? { ...session, graphId: graph.id, graphCreatedAt: graph.createdAt }
    : null;
}

export function isCurrentCanvasTaskVisit(origin: CanvasTaskVisit, state: CanvasVisitState): boolean {
  return isCurrentCanvasTaskSession(origin, state) && state.graph?.taskId === origin.taskId &&
    state.graph.id === origin.graphId && state.graph.createdAt === origin.graphCreatedAt;
}
