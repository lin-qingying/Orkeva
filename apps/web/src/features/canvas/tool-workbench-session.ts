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
export function workbenchLeaseKey(opening: ToolWorkbenchOpening, kind: 'fix' | 'stdin', sessionId?: string): string {
  return JSON.stringify([opening.visit.taskId, opening.visit.graphId, opening.visit.graphCreatedAt, opening.nodeId, kind, sessionId]);
}

/** Only lease identifiers are shared; authored input stays local to its opening. */
export function createWorkbenchLeases() {
  const inFlight = new Map<string, symbol>();
  const listeners = new Set<() => void>();
  const publish = () => { for (const listener of [...listeners]) listener(); };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    busy(key: string) {
      return inFlight.has(key);
    },
    begin(key: string): (() => void) | null {
      if (inFlight.has(key)) return null;
      const token = Symbol();
      inFlight.set(key, token);
      publish();
      return () => {
        if (inFlight.get(key) !== token) return;
        inFlight.delete(key);
        publish();
      };
    },
  };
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
