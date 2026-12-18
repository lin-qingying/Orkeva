import type { GraphBootstrapState } from '../../stores/graphBootstrap';
import type { NodeComposerRequest } from '../../stores/graphStore';

export interface DraftText { readonly title: string; readonly prompt: string }

// Private, in-memory display data. Scope values are only used to *reject*
// detached text. No request, callback, placement, or execution state is kept.
export interface DetachedNodeDraft extends DraftText {
  readonly taskId: string;
  readonly visit: number;
  readonly generation: number;
  readonly graphId: string | null;
  readonly parent: { readonly id: string; readonly type: string } | null;
}

export function detachNodeDraft(
  update: GraphBootstrapState, request: NodeComposerRequest, text: DraftText,
): DetachedNodeDraft | null {
  if (update.phase !== 'pending' || update.stage !== 'connection' || !update.lastTrusted ||
      (!text.title.trim() && !text.prompt.trim())) return null;
  const { graph, generation } = update.lastTrusted;
  const member = request.mode === 'append' ? graph?.nodes.find(n => n.id === request.parentNodeId) : undefined;
  if (request.mode === 'append' && !member) return null;
  return {
    title: text.title, prompt: text.prompt, taskId: update.taskId, visit: update.visit,
    generation, graphId: graph?.id ?? null, parent: member ? { id: member.id, type: member.type } : null,
  };
}

export function retainDetachedDraft(draft: DetachedNodeDraft | null, update: GraphBootstrapState): DetachedNodeDraft | null {
  if (!draft || update.phase === 'idle' || draft.taskId !== update.taskId || draft.visit !== update.visit) return null;
  const fresh = update.phase === 'trusted' ? update.snapshot : update.lastTrusted;
  if (!fresh || fresh.generation !== draft.generation || (fresh.graph?.id ?? null) !== draft.graphId) return null;
  const parent = draft.parent;
  return !parent || fresh.graph?.nodes.some(n => n.id === parent.id && n.type === parent.type) ? draft : null;
}
