import { useCallback, useSyncExternalStore } from 'react';
import type { GraphNode } from '@orkeva/shared';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas-task-visit';
import { namedCanvasAction } from '../node-action-target';

type Action = 'fork' | 'stop';
type CanvasActionState = Parameters<typeof captureCanvasTaskVisit>[0] & {
  graph: ({ nodes: readonly Pick<GraphNode, 'id' | 'toolSnapshot'>[] } &
    NonNullable<Parameters<typeof captureCanvasTaskVisit>[0]['graph']>) | null;
};
type Request = Readonly<{ visit: CanvasTaskVisit; nodeId: string }>;
type ActionApi = Pick<typeof apiClient, 'forkNode' | 'stopToolNode'>;

function currentNode(request: Request, state: CanvasActionState) {
  if (isCurrentCanvasTaskVisit(request.visit, state)) {
    return state.graph?.nodes.find(node => node.id === request.nodeId);
  }
}

export function captureCanvasNodeAction(state: CanvasActionState, nodeId: string, action: Action): Request | null {
  const visit = captureCanvasTaskVisit(state);
  const node = state.graph?.nodes.find(item => item.id === nodeId);
  if (!visit || !node || (action === 'stop' && node.toolSnapshot?.status !== 'running')) return null;
  return { visit, nodeId };
}

/** The HTTP response is the acknowledgement, not the optimistic visual state or websocket order. */
export async function settleCanvasNodeAction(
  request: Request, action: Action, read: () => CanvasActionState, api: ActionApi = apiClient,
): Promise<'accepted' | 'rejected' | 'obsolete'> {
  const node = currentNode(request, read());
  if (!node || (action === 'stop' && node.toolSnapshot?.status !== 'running')) return 'obsolete';
  const { nodeId, visit: { taskId } } = request;
  let accepted = false;
  try {
    if (action === 'fork') {
      const result = await api.forkNode(taskId, nodeId);
      const forkId = result?.node?.id;
      accepted = typeof forkId === 'string' && forkId.trim().length > 0 && forkId !== nodeId;
    } else {
      const result = await api.stopToolNode(taskId, nodeId);
      accepted = result?.ok === true;
    }
  } catch {
    // Transport and HTTP errors may include workspace paths or tool details. Do not echo them.
  }
  if (!currentNode(request, read())) return 'obsolete';
  return accepted ? 'accepted' : 'rejected';
}

const feedback = {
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

export function createCanvasNodeActions(read: () => CanvasActionState, publish: Publish, api: ActionApi = apiClient) {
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

  async function run(nodeId: string, action: Action, target: string, isZh: boolean, expectedKey?: string) {
    const origin = captureCanvasNodeAction(read(), nodeId, action);
    if (!origin) return;
    const key = actionKey(origin.visit, nodeId, action);
    if ((expectedKey !== undefined && key !== expectedKey) || pending.has(key)) return;

    pending.add(key);
    try {
      changed(key);
      const result = await settleCanvasNodeAction(origin, action, read, api);
      if (result === 'obsolete' || !currentNode(origin, read())) return;
      publish(namedCanvasAction(feedback[action][result][isZh ? 1 : 0], target, isZh),
        { kind: result === 'accepted' ? 'success' : 'error', announce: true });
    } finally {
      pending.delete(key);
      changed(key);
    }
  }

  return { subscribe, run, isPending: (key: string) => pending.has(key) };
}

const actions = createCanvasNodeActions(useGraphStore.getState, (message, options) =>
  useNotificationStore.getState().notify(message, options));

export function useCanvasNodeAction(nodeId: string | undefined, action: Action, isZh: boolean) {
  const key = useGraphStore(state => {
    const visit = captureCanvasTaskVisit(state);
    return visit && nodeId ? actionKey(visit, nodeId, action) : '';
  });
  const subscribe = useCallback((callback: () => void) => actions.subscribe(key, callback), [key]);
  const getPending = useCallback(() => actions.isPending(key), [key]);
  const pending = useSyncExternalStore(subscribe, getPending, () => false);
  const run = useCallback((target: string) => {
    if (nodeId && key) void actions.run(nodeId, action, target, isZh, key);
  }, [nodeId, key, action, isZh]);
  return { pending, run };
}
