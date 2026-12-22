import type { GraphNode } from '@orkeva/shared';
import type { apiClient } from '../../../services/api-client';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas-task-visit';

type PortState = Parameters<typeof captureCanvasTaskVisit>[0] & {
  graph: ({ nodes: readonly GraphNode[] } & NonNullable<Parameters<typeof captureCanvasTaskVisit>[0]['graph']>) | null;
  activeToolWorkbenchNodeId: string | null;
  toolWorkbenchOpening: number;
};
type PortApi = Pick<typeof apiClient, 'appendNode' | 'runToolNode'>;
export type CanvasTerminalPortOpening = Readonly<{
  visit: CanvasTaskVisit;
  nodeId: string;
  sessionId: string | undefined;
  workbenchNodeId: string | null;
  workbenchOpening: number;
  port: number;
}>;
const portUrl = (port: number) => `http://localhost:${port}`;
const terminalNode = (node: GraphNode | undefined): node is GraphNode =>
  node?.type === 'tool' && node.nodeKind === 'tool' && node.toolConfig?.toolKind === 'terminal';

export function captureCanvasTerminalPort(state: PortState, nodeId: string, port: number): CanvasTerminalPortOpening | null {
  const visit = captureCanvasTaskVisit(state);
  const node = state.graph?.nodes.find(candidate => candidate.id === nodeId);
  if (!visit || !terminalNode(node) || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !node.toolSnapshot?.ports?.includes(port)) return null;
  return {
    visit, nodeId, port, sessionId: node.toolSnapshot.sessionId,
    workbenchNodeId: state.activeToolWorkbenchNodeId, workbenchOpening: state.toolWorkbenchOpening,
  };
}

export function canvasTerminalPortKey(opening: CanvasTerminalPortOpening) {
  const { visit, nodeId, sessionId, workbenchNodeId, workbenchOpening, port } = opening;
  return JSON.stringify([visit.taskId, visit.visit, visit.graphId, visit.graphCreatedAt,
    nodeId, sessionId, workbenchNodeId, workbenchOpening, port]);
}

export function isCanvasTerminalPortCurrent(opening: CanvasTerminalPortOpening, state: PortState) {
  if (!isCurrentCanvasTaskVisit(opening.visit, state)) return false;
  const current = captureCanvasTerminalPort(state, opening.nodeId, opening.port);
  return current !== null && canvasTerminalPortKey(current) === canvasTerminalPortKey(opening);
}

function returnedBrowser(node: GraphNode | undefined, opening: CanvasTerminalPortOpening): node is GraphNode {
  return !!(node?.id?.trim() && node.id !== opening.nodeId && node.type === 'tool' && node.nodeKind === 'tool' &&
    node.toolConfig?.toolKind === 'browser' && node.toolConfig.url === portUrl(opening.port));
}

/** A late append acknowledges its original write, but never authorizes the next attempt in a different view. */
export async function openCanvasTerminalPort(opening: CanvasTerminalPortOpening, {
  read, ownsFocus, api, reconcile, show,
}: {
  read: () => PortState;
  ownsFocus: () => boolean;
  api: PortApi;
  reconcile: () => Promise<unknown>;
  show: (nodeId: string) => void;
}): Promise<'opened' | 'failed' | 'obsolete'> {
  const ownsView = () => isCanvasTerminalPortCurrent(opening, read());
  const ownsFollowup = () => ownsView() && ownsFocus();
  if (!ownsFollowup()) return 'obsolete';
  const { port, nodeId, visit: { taskId } } = opening;
  const url = portUrl(port);
  try {
    const { node } = await api.appendNode(taskId, nodeId, {
      title: `Browser :${port}`, prompt: url, type: 'tool', nodeKind: 'tool',
      edgeKind: 'produces', payloadMode: 'summary', placementHint: 'flow',
      toolConfig: { toolKind: 'browser', url, viewport: 'desktop' }, autoRun: false,
    });
    if (!ownsView()) return 'obsolete';
    if (!returnedBrowser(node, opening)) return 'failed';
    if (!ownsFocus()) return 'obsolete';

    const currentBrowser = () => returnedBrowser(read().graph?.nodes.find(candidate => candidate.id === node.id), opening);
    // Confirm the returned browser on the live graph before using it. Append
    // normally streams before HTTP settles; if not, read once, without retrying a mutation.
    if (!currentBrowser()) await reconcile();
    if (!ownsFollowup()) return 'obsolete';
    if (!currentBrowser()) return 'failed';

    const { snapshot } = await api.runToolNode(taskId, node.id);
    if (!ownsView()) return 'obsolete';
    if (snapshot?.status !== 'ok' && snapshot?.status !== 'running') return 'failed';
    if (!ownsFocus()) return 'obsolete';
    if (!currentBrowser()) return 'failed';
    show(node.id);
    return 'opened';
  } catch {
    return ownsView() ? 'failed' : 'obsolete';
  }
}
