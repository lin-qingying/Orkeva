import { useCallback, useSyncExternalStore } from 'react';
import type { DecisionState, GraphNode, ToolNodeSnapshot } from '@orkeva/shared';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas-task-visit';
import { namedCanvasAction } from '../node-action-target';
import {
  canChooseDecision, matchingDecisionAcknowledgement, reconcileDecisionAcknowledgement, sameDecisionRevision,
  type CanvasDecisionChoice,
} from './canvas-decision-choice';

type Action = 'fork' | 'stop' | 'run' | 'decision';
type ActionChoice<A extends Action> = A extends 'decision' ? [choice: CanvasDecisionChoice] : [];
type ActionNode = Pick<GraphNode, 'id' | 'type' | 'nodeKind' | 'toolConfig' | 'toolSnapshot' | 'decisionState'>;
type CanvasActionState = Parameters<typeof captureCanvasTaskVisit>[0] & {
  graph: ({ nodes: readonly ActionNode[] } &
    NonNullable<Parameters<typeof captureCanvasTaskVisit>[0]['graph']>) | null;
};
type Request = Readonly<{ visit: CanvasTaskVisit; nodeId: string }>;
type ActionApi = Pick<typeof apiClient, 'forkNode' | 'stopToolNode' | 'runToolNode' | 'resolveDecision'>;
type Acknowledgement =
  | { kind: 'decision'; opening: DecisionState; accepted: DecisionState; choice: CanvasDecisionChoice }
  | { kind: 'run'; opening: ActionNode; accepted: ToolNodeSnapshot };
type RecordAcknowledgement = (origin: Request, acknowledgement: Acknowledgement) => void;

export function canRunCanvasTool(node: Pick<ActionNode, 'type' | 'nodeKind' | 'toolConfig' | 'toolSnapshot'>): boolean {
  const config = node.toolConfig;
  return node.type === 'tool' && node.nodeKind === 'tool' && !!config && node.toolSnapshot?.status !== 'running' &&
    ((config.toolKind !== 'browser' && config.toolKind !== 'http_client') || !!config.url?.trim());
}

function canStartAction(node: ActionNode, action: Action, choice?: CanvasDecisionChoice): boolean {
  if (action === 'run') return canRunCanvasTool(node);
  if (action === 'stop') return node.toolSnapshot?.status === 'running';
  if (action === 'decision') return !!choice && canChooseDecision(node.decisionState, choice);
  return true;
}

function currentNode(request: Request, state: CanvasActionState) {
  if (isCurrentCanvasTaskVisit(request.visit, state)) {
    return state.graph?.nodes.find(node => node.id === request.nodeId);
  }
}

export function captureCanvasNodeAction(
  state: CanvasActionState, nodeId: string, action: Action, choice?: CanvasDecisionChoice,
): Request | null {
  const visit = captureCanvasTaskVisit(state);
  const node = state.graph?.nodes.find(item => item.id === nodeId);
  if (!visit || !node || !canStartAction(node, action, choice)) return null;
  return { visit, nodeId };
}

/** The HTTP response is the acknowledgement, not the optimistic visual state or websocket order. */
export async function settleCanvasNodeAction(
  request: Request, action: Action, read: () => CanvasActionState, api: ActionApi = apiClient,
  choice?: CanvasDecisionChoice, record?: RecordAcknowledgement,
): Promise<'accepted' | 'rejected' | 'obsolete'> {
  const node = currentNode(request, read());
  if (!node || !canStartAction(node, action, choice)) return 'obsolete';
  const { nodeId, visit: { taskId } } = request;
  let accepted = false;
  const openingDecision = node.decisionState;
  let decision: DecisionState | undefined;
  let run: ToolNodeSnapshot | undefined;
  try {
    if (action === 'fork') {
      const result = await api.forkNode(taskId, nodeId);
      const forkId = result?.node?.id;
      accepted = typeof forkId === 'string' && forkId.trim().length > 0 && forkId !== nodeId;
    } else if (action === 'stop') {
      const result = await api.stopToolNode(taskId, nodeId);
      accepted = result?.ok === true;
    } else if (action === 'run') {
      const result = await api.runToolNode(taskId, nodeId);
      if (result?.snapshot?.status === 'running' || result?.snapshot?.status === 'ok') {
        run = result.snapshot;
        accepted = true;
      }
    } else if (choice) {
      const result = await api.resolveDecision(taskId, nodeId, choice);
      decision = matchingDecisionAcknowledgement(result?.node, nodeId, choice);
      accepted = decision !== undefined;
    }
  } catch {
    // Transport and HTTP errors may include workspace paths or tool details. Do not echo them.
  }
  const latest = currentNode(request, read());
  if (!latest || latest.type !== node.type || latest.nodeKind !== node.nodeKind) return 'obsolete';
  if (action === 'decision' && choice && openingDecision) {
    if (decision) {
      const reconciliation = reconcileDecisionAcknowledgement(latest.decisionState, openingDecision, decision, choice);
      if (!reconciliation.current) return 'obsolete';
      if (reconciliation.patch) record?.(request, { kind: 'decision', opening: openingDecision, accepted: decision, choice });
    } else if (!sameDecisionRevision(latest.decisionState, openingDecision)) {
      return 'obsolete';
    }
  }
  if (run && latest.toolConfig === node.toolConfig && latest.toolSnapshot === node.toolSnapshot) {
    record?.(request, { kind: 'run', opening: node, accepted: run });
  }
  return accepted ? 'accepted' : 'rejected';
}

const feedback = {
  decision: {
    accepted: ['Decision recorded', '已记录决定'],
    rejected: ['Could not record decision', '无法记录决定'],
  },
  run: {
    accepted: ['Tool run accepted', '已接受运行'],
    rejected: ['Could not run tool', '无法运行工具'],
  },
  fork: {
    accepted: ['Fork created', '已创建分叉'],
    rejected: ['Could not fork node', '无法分叉节点'],
  },
  stop: {
    // The endpoint may accept a request without a terminal snapshot.
    accepted: ['Stop requested', '已请求停止'],
    rejected: ['Could not stop tool', '无法停止工具'],
  },
} as const;

function actionKey(visit: CanvasTaskVisit, nodeId: string, action: Action) {
  return JSON.stringify([visit.taskId, visit.visit, visit.graphId, visit.graphCreatedAt, nodeId, action]);
}

type Publish = (message: string, options: { kind: 'success' | 'error'; announce: true }) => void;

export function createCanvasNodeActions(
  read: () => CanvasActionState, publish: Publish, api: ActionApi = apiClient, record?: RecordAcknowledgement,
) {
  const pending = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  const changed = (key: string) => listeners.get(key)?.forEach(callback => callback());

  function subscribe(key: string, callback: () => void) {
    if (!key) return () => {};
    let callbacks = listeners.get(key);
    if (!callbacks) {
      callbacks = new Set();
      listeners.set(key, callbacks);
    }
    callbacks.add(callback);
    return () => {
      callbacks.delete(callback);
      if (!callbacks.size) listeners.delete(key);
    };
  }

  async function run(nodeId: string, action: Action, target: string, isZh: boolean, expectedKey?: string,
    choice?: CanvasDecisionChoice, ownsFeedback?: () => boolean, publishFeedback: Publish = publish) {
    const origin = captureCanvasNodeAction(read(), nodeId, action, choice);
    if (!origin) return;
    const key = actionKey(origin.visit, nodeId, action);
    if ((expectedKey !== undefined && key !== expectedKey) || pending.has(key)) return;

    pending.add(key);
    try {
      changed(key);
      const result = await settleCanvasNodeAction(origin, action, read, api, choice, record);
      if (result === 'obsolete' || !currentNode(origin, read()) || (ownsFeedback && !ownsFeedback())) return;
      publishFeedback(namedCanvasAction(feedback[action][result][isZh ? 1 : 0], target, isZh),
        { kind: result === 'accepted' ? 'success' : 'error', announce: true });
    } finally {
      pending.delete(key);
      changed(key);
    }
  }

  return { subscribe, run, isPending: (key: string) => pending.has(key) };
}

const actions = createCanvasNodeActions(
  () => useGraphStore.getState(),
  (message, options) => useNotificationStore.getState().notify(message, options),
  apiClient,
  (origin, result) => useGraphStore.getState().reconcileCanvasNodeAcknowledgement(origin.visit, origin.nodeId, node => {
    if (result.kind === 'run') {
      return node.toolConfig === result.opening.toolConfig && node.toolSnapshot === result.opening.toolSnapshot
        ? { ...node, toolSnapshot: result.accepted } : null;
    }
    // The server broadcasts the full node and downstream edges. This only
    // makes a confirmed answer current if HTTP outruns that broadcast.
    const { patch } = reconcileDecisionAcknowledgement(node.decisionState, result.opening, result.accepted, result.choice);
    return patch ? { ...node, decisionState: patch } : null;
  }),
);

export function useCanvasNodeAction<A extends Action>(
  nodeId: string | undefined, action: A, isZh: boolean, ownsFeedback?: () => boolean,
  publishFeedback?: Publish,
) {
  const key = useGraphStore(state => {
    const visit = captureCanvasTaskVisit(state);
    return visit && nodeId ? actionKey(visit, nodeId, action) : '';
  });
  const subscribe = useCallback((callback: () => void) => actions.subscribe(key, callback), [key]);
  const getPending = useCallback(() => actions.isPending(key), [key]);
  const pending = useSyncExternalStore(subscribe, getPending, () => false);
  const run = useCallback((target: string, ...[choice]: ActionChoice<A>) => {
    if (nodeId && key) void actions.run(nodeId, action, target, isZh, key, choice, ownsFeedback, publishFeedback);
  }, [nodeId, key, action, isZh, ownsFeedback, publishFeedback]);
  return { pending, run };
}
