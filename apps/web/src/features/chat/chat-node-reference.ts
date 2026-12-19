import type { ChatAttachment, Graph } from '@orkeva/shared';

type Scope = { activeTaskId: string | null; graph: Graph | null; loadingTask: boolean; visit: number };
export type ChatNodeReference = {
  taskId: string; graphId: string; graphCreatedAt: number; visit: number; nodeId: string;
};

export function captureChatNode(scope: Scope, nodeId: string | null): ChatNodeReference | null {
  const { activeTaskId, graph, loadingTask, visit } = scope;
  if (loadingTask || !activeTaskId || !graph || graph.taskId !== activeTaskId ||
      !nodeId || !graph.nodes.some(node => node.id === nodeId)) return null;
  return { taskId: activeTaskId, graphId: graph.id, graphCreatedAt: graph.createdAt, visit, nodeId };
}

export function resolveChatNode(scope: Scope, ref: ChatNodeReference | null) {
  const g = scope.graph;
  if (!ref || scope.loadingTask || !g || scope.activeTaskId !== ref.taskId || g.taskId !== ref.taskId ||
      g.id !== ref.graphId || g.createdAt !== ref.graphCreatedAt || scope.visit !== ref.visit) return undefined;
  return g.nodes.find(node => node.id === ref.nodeId);
}

// While a referenced send is pending, the user may queue more attachments or remove earlier ones.
export function remainingDraftAttachments(current: ChatAttachment[], sent: ChatAttachment[]) {
  return current.filter(attachment => !sent.includes(attachment));
}
