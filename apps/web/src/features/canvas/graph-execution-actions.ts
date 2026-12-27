import { useSyncExternalStore } from 'react';
import { graphPlanInput, isWorkflowProcess, type Graph, type TaskSummary } from '@orkeva/shared';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore, type MainRoute } from '../../stores/layoutStore';
import { apiClient } from '../../services/api-client';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { refreshWorkbenchCommandContext } from '../../subsystems/keybindings/runtime';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';
import { captureReviewStartAttempt, reportReviewDocumentStartError } from '../inspector/review-document-start-notice';

export type GraphExecutionAction = 'run' | 'pause' | 'resume' | 'stop';
type State = Parameters<typeof captureCanvasTaskVisit>[0] & { activeTask: TaskSummary | null; graph: Graph | null };
type Origin = CanvasTaskVisit & { taskCreatedAt: number; graph: Graph; lease: string; visitKey: string };
type Read = () => { state: State; route: MainRoute };
const read: Read = () => ({ state: useGraphStore.getState(), route: useLayoutStore.getState().route });
function capture({ state, route }: ReturnType<Read>): Origin | null {
  const visit = captureCanvasTaskVisit(state), task = state.activeTask, graph = state.graph;
  if (!visit || !task || !graph || route.kind !== 'task' || route.taskId !== visit.taskId || task.id !== visit.taskId) return null;
  const lease = JSON.stringify([task.id, task.createdAt, visit.graphId, visit.graphCreatedAt]);
  return { ...visit, taskCreatedAt: task.createdAt, graph, lease, visitKey: JSON.stringify([lease, visit.visit]) };
}
function current(origin: Origin, { state, route }: ReturnType<Read>) {
  return route.kind === 'task' && route.taskId === origin.taskId && state.activeTask?.createdAt === origin.taskCreatedAt &&
    isCurrentCanvasTaskVisit(origin, state);
}
function allowed(graph: Graph, action: GraphExecutionAction) {
  if (action === 'pause') return graph.status === 'running';
  if (action === 'resume') return graph.status === 'paused';
  if (action === 'stop') return ['running', 'paused', 'planning'].includes(graph.status);
  return !['running', 'paused', 'planning'].includes(graph.status) &&
    graph.nodes.some(node => isWorkflowProcess(node) && ['pending', 'stale'].includes(node.status));
}
type Send = (action: GraphExecutionAction, origin: Origin, owns: () => boolean) => Promise<boolean>;
type Report = (action: GraphExecutionAction, origin: Origin, error: unknown) => void;
export function createGraphExecutionActions(read: Read, send: Send, report: Report) {
  const pending = new Map<string, GraphExecutionAction>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(fn => fn());
  const canRun = (action: GraphExecutionAction, expected?: string) => {
    const origin = capture(read());
    return !!origin && (!expected || origin.visitKey === expected) && !pending.has(origin.lease) && allowed(origin.graph, action);
  };
  async function run(action: GraphExecutionAction, expected?: string, reportFailure: Report = report) {
    const origin = capture(read());
    if (!origin || (expected && origin.visitKey !== expected) || pending.has(origin.lease) || !allowed(origin.graph, action)) return;
    pending.set(origin.lease, action);
    changed();
    const owns = () => current(origin, read());
    // A prepared review hash must never authorize another visit or an action
    // no longer available due to a graph status change before submission.
    const stillAllowed = () => owns() && !!read().state.graph && allowed(read().state.graph!, action);
    try {
      if (!(await send(action, origin, stillAllowed)) && owns()) reportFailure(action, origin, undefined);
    } catch (error) {
      if (owns()) reportFailure(action, origin, error);
    } finally {
      pending.delete(origin.lease);
      changed();
    }
  }
  return { canRun, run, pendingFor: (lease: string) => pending.get(lease),
    subscribe(callback: () => void) { listeners.add(callback); return () => { listeners.delete(callback); }; } };
}

const failure = {
  run: ['Could not run graph', '无法运行画布'], pause: ['Could not pause graph', '无法暂停画布'],
  resume: ['Could not resume graph', '无法继续画布'], stop: ['Could not stop graph', '无法停止画布'],
} as const;
const reviewAttempts = new WeakMap<Origin, ReturnType<typeof captureReviewStartAttempt>>();
export const graphExecutionActions = createGraphExecutionActions(read, async (action, origin, owns) => {
  if (action === 'pause') return (await apiClient.pauseGraph(origin.taskId))?.ok === true;
  if (action === 'stop') return (await apiClient.stopGraph(origin.taskId))?.ok === true;
  reviewAttempts.set(origin, captureReviewStartAttempt(origin.taskId, origin.graph));
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(graphPlanInput(origin.graph)));
  if (!owns()) return true; // Nothing was submitted; no failure for an obsolete action.
  const revision = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return (await (action === 'run' ? apiClient.runGraph : apiClient.resumeGraph)(origin.taskId, revision))?.ok === true;
}, () => {});
graphExecutionActions.subscribe(refreshWorkbenchCommandContext);
export function runGraphExecution(action: GraphExecutionAction, isZh: boolean, expected?: string) {
  return graphExecutionActions.run(action, expected, (action, origin, error) => {
    if (!reportReviewDocumentStartError(error, reviewAttempts.get(origin), isZh)) {
      useNotificationStore.getState().notify(failure[action][isZh ? 1 : 0], { kind: 'error', announce: true });
    }
  });
}
export function useGraphExecutionControls() {
  const route = useLayoutStore(s => s.route);
  const lease = useGraphStore(s => capture({ state: s, route })?.lease ?? '');
  const visitKey = useGraphStore(s => capture({ state: s, route })?.visitKey ?? '');
  const pending = useSyncExternalStore(graphExecutionActions.subscribe,
    () => graphExecutionActions.pendingFor(lease), () => undefined);
  return { pending, visitKey };
}
