import type { GraphNode, ToolNodeConfig } from '@orkeva/shared';
import { isCurrentCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';

export type ToolWorkbenchOpening = Readonly<{
  visit: CanvasTaskVisit;
  nodeId: string;
  generation: number;
  toolKind: ToolNodeConfig['toolKind'];
}>;

type VisitState = Parameters<typeof isCurrentCanvasTaskVisit>[1];
type WorkbenchState = Omit<VisitState, 'graph'> & {
  graph: (NonNullable<VisitState['graph']> & { nodes: readonly GraphNode[] }) | null;
  activeToolWorkbenchNodeId: string | null;
  toolWorkbenchOpening: number;
};

// A tool editor and the inspector/edge selection are independent surfaces.
type ToolReturnSurface = {
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  boxMoveSelection: unknown;
  reviewInputInspection: unknown;
  inspectorTab: unknown;
  activeToolWorkbenchNodeId: string | null;
  toolWorkbenchOpening: number;
};

export function sameToolReturnSurface(opening: ToolReturnSurface, current: ToolReturnSurface): boolean {
  return opening.selectedNodeId === current.selectedNodeId && opening.selectedEdgeId === current.selectedEdgeId &&
    opening.boxMoveSelection === current.boxMoveSelection && opening.reviewInputInspection === current.reviewInputInspection &&
    opening.inspectorTab === current.inspectorTab && opening.activeToolWorkbenchNodeId === current.activeToolWorkbenchNodeId &&
    opening.toolWorkbenchOpening === current.toolWorkbenchOpening;
}

export function currentToolWorkbenchNode(opening: ToolWorkbenchOpening, state: WorkbenchState): GraphNode | undefined {
  if (!isCurrentCanvasTaskVisit(opening.visit, state) || state.activeToolWorkbenchNodeId !== opening.nodeId ||
      state.toolWorkbenchOpening !== opening.generation) return;
  const node = state.graph?.nodes.find(item => item.id === opening.nodeId);
  if (node?.toolConfig?.toolKind === opening.toolKind) return node;
}

export function runningTerminalSession(node: GraphNode | undefined): string | undefined {
  const snapshot = node?.toolSnapshot;
  if (node?.toolConfig?.toolKind === 'terminal' && snapshot?.status === 'running' && snapshot.sessionId?.trim()) {
    return snapshot.sessionId;
  }
}

export function sameWorkbenchRuntime(
  opening: ToolWorkbenchOpening, node: GraphNode | undefined, terminalSessionId: string | undefined,
): boolean {
  return !!node && (opening.toolKind !== 'terminal' || node.toolSnapshot?.sessionId === terminalSessionId);
}

/** Exclude the dialog/task visit generation: reopening the same real target cannot bypass an in-flight request. */
export function workbenchLeaseKey(opening: ToolWorkbenchOpening, kind: 'fix' | 'stdin' | 'run' | 'port', sessionId?: string, port?: number): string {
  return JSON.stringify([opening.visit.taskId, opening.visit.graphId, opening.visit.graphCreatedAt, opening.nodeId, kind, sessionId, ...(port === undefined ? [] : [port])]);
}

export function acceptedTerminalInput(response: unknown): boolean {
  return !!response && typeof response === 'object' && 'ok' in response && response.ok === true;
}

export function confirmedFixNode(response: unknown, parentId: string, title: string, prompt: string): boolean {
  if (!response || typeof response !== 'object' || !('node' in response)) return false;
  const node = response.node;
  return !!node && typeof node === 'object' && 'id' in node && typeof node.id === 'string' &&
    !!node.id.trim() && node.id !== parentId && 'type' in node && node.type === 'fix' &&
    'title' in node && node.title === title && 'prompt' in node && node.prompt === prompt;
}

export type TerminalInputDraft = Readonly<{ text: string }>;

export function settleTerminalInputDraft(
  current: TerminalInputDraft, submitted: TerminalInputDraft, accepted: boolean,
): TerminalInputDraft {
  return accepted && current === submitted ? { text: '' } : current;
}

/** Quote a displayed SQLite table name as an ordinary identifier, preserving its literal characters. */
export function tablePreviewQuery(tableName: string) {
  return `SELECT * FROM "${tableName.replaceAll('"', '""')}" LIMIT 50;`;
}
