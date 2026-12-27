import type { Graph, GraphEdge } from '@orkeva/shared';
import type { MainRoute } from '../../stores/layoutStore';

/** Persisted shortcut ID predates support for nodes. Don't invalidate existing keymaps. */
export const DELETE_SELECTION_COMMAND_ID = 'deleteEdge';

export type NodeDeleteRequest = { kind: 'node'; taskId: string; nodeId: string };
type GraphVisit = { taskId: string; graphId: string; graphCreatedAt: number; visit: number; taskCreatedAt?: number };
export type PendingNodeDelete = Readonly<NodeDeleteRequest & GraphVisit & { title: string }>;
type SelectedEdgeDelete = GraphVisit & { kind: 'edge'; edge: GraphEdge };

type DeleteWorkspaceState = {
  activeTaskId: string | null;
  activeTask?: { id: string; createdAt: number } | null;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  graph: Pick<Graph, 'id' | 'createdAt' | 'taskId' | 'edges'> &
    { nodes: readonly Pick<Graph['nodes'][number], 'type' | 'id' | 'title'>[] } | null;
  loadingTask: boolean;
  getTaskVisit: () => number;
};

function liveGraph(route: MainRoute, state: DeleteWorkspaceState) {
  if (route.kind !== 'task' || state.loadingTask || route.taskId !== state.activeTaskId ||
      state.graph?.taskId !== route.taskId) return null;
  return state.graph;
}

function explicitNode(args: unknown): NodeDeleteRequest | null {
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      Object.keys(args).length !== 3 || !['kind', 'taskId', 'nodeId'].every(key => Object.hasOwn(args, key))) return null;
  const { kind, taskId, nodeId } = args as Partial<NodeDeleteRequest>;
  return kind === 'node' && typeof taskId === 'string' && taskId.trim() &&
    typeof nodeId === 'string' && nodeId.trim() ? { kind, taskId, nodeId } : null;
}

/** Resolve current keyboard selection, or validate the exact node requested by inspector UI.
 * Explicit arguments never fall through to another selection or to the selected-edge path. */
export function resolveDeleteSelection(route: MainRoute, state: DeleteWorkspaceState, args?: unknown):
  PendingNodeDelete | SelectedEdgeDelete | null {
  const graph = liveGraph(route, state);
  if (!graph) return null;
  const identity = { taskId: graph.taskId, graphId: graph.id, graphCreatedAt: graph.createdAt, visit: state.getTaskVisit(),
    ...(state.activeTask?.id === graph.taskId ? { taskCreatedAt: state.activeTask.createdAt } : {}) };
  if (args !== undefined) {
    const request = explicitNode(args);
    if (!request || request.taskId !== graph.taskId || request.nodeId !== state.selectedNodeId || state.selectedEdgeId) return null;
  } else if (state.selectedEdgeId) {
    const edge = graph.edges.find(candidate => candidate.id === state.selectedEdgeId);
    return edge ? { kind: 'edge', ...identity, edge } : null;
  }
  const node = graph.nodes.find(candidate => candidate.id === state.selectedNodeId && candidate.type !== 'goal');
  return node ? { kind: 'node', ...identity, nodeId: node.id, title: node.title } : null;
}

export function isCurrentDeleteVisit(route: MainRoute, state: DeleteWorkspaceState, target: GraphVisit): boolean {
  const graph = liveGraph(route, state);
  return Boolean(graph && graph.taskId === target.taskId && graph.id === target.graphId &&
    graph.createdAt === target.graphCreatedAt && state.getTaskVisit() === target.visit &&
    (target.taskCreatedAt === undefined || state.activeTask?.id === target.taskId && state.activeTask.createdAt === target.taskCreatedAt));
}

export function canConfirmNodeDelete(route: MainRoute, state: DeleteWorkspaceState, target: PendingNodeDelete): boolean {
  return isCurrentDeleteVisit(route, state, target) &&
    Boolean(state.graph?.nodes.some(node => node.id === target.nodeId && node.type !== 'goal'));
}

/** A late API success must not dismiss another inspector or another canvas visit. */
export function shouldClearDeletedNodeSelection(route: MainRoute, state: DeleteWorkspaceState, target: PendingNodeDelete): boolean {
  return isCurrentDeleteVisit(route, state, target) && state.selectedNodeId === target.nodeId;
}
