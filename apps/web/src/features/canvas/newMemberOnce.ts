import type { GraphNode, NodeType, ToolNodeKind } from '@orkeva/shared';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { editorCurrent, sameEditorOwner, type EditorOrigin } from './editorOrigin';

type Ticket = {
  finish(node: GraphNode, consume: (id: string) => void): Promise<boolean>;
  cancel(): void;
};

/**
 * Track only the follow-up to one already-admitted create. Its POST is never
 * retried here. HTTP success and a confirmed snapshot may arrive in either order.
 */
export function beginNewMemberOnce(
  origin: EditorOrigin, type: NodeType, toolKind?: ToolNodeKind,
): Ticket | null {
  if (!editorCurrent(origin)) return null;
  const starting = useGraphStore.getState().canvasSync;
  if (!starting) {
    let done = false;
    return {
      cancel: () => { done = true; },
      async finish(node, consume) {
        if (done || !sameEditorOwner(origin)) return false;
        done = true;
        consume(node.id);
        return true;
      },
    };
  }
  if (starting.phase !== 'trusted') return null;

  const { snapshot } = starting;
  const graphId = snapshot.graph?.id;
  let created: GraphNode | undefined;
  let used = false;
  let settled = false;
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let resolve!: (ready: boolean) => void;
  const ready = new Promise<boolean>(r => { resolve = r; });

  const matches = () => {
    const candidate = created;
    if (!candidate || !sameEditorOwner(origin)) return false;
    const current = useGraphStore.getState().canvasSync;
    return current?.phase === 'trusted' &&
      current.snapshot.generation === snapshot.generation &&
      current.snapshot.graph?.id === graphId &&
      current.snapshot.revision > snapshot.revision &&
      current.snapshot.graph?.nodes.some(n => n.id === candidate.id && n.type === type &&
        n.nodeKind === candidate.nodeKind && (!toolKind || n.toolConfig?.toolKind === toolKind)) === true;
  };
  const settle = (value: boolean) => {
    if (settled) return;
    settled = true;
    if (timer !== undefined) clearTimeout(timer);
    offStore();
    offRoute();
    resolve(value);
  };
  const cancel = () => {
    cancelled = true;
    settle(false);
  };
  const update = () => {
    const current = useGraphStore.getState().canvasSync;
    if (!sameEditorOwner(origin) || !current || (current.phase !== 'trusted' &&
        !(current.phase === 'pending' && current.stage === 'snapshot' && current.lastTrusted))) {
      cancel();
    } else if (matches()) {
      settle(true);
    }
  };
  const offStore = useGraphStore.subscribe(update);
  const offRoute = useLayoutStore.subscribe(update);
  return {
    cancel,
    async finish(node, consume) {
      if (used || cancelled) return false;
      used = true;
      if (!node.id || node.type !== type || (toolKind && node.toolConfig?.toolKind !== toolKind) ||
          snapshot.graph?.nodes.some(n => n.id === node.id)) {
        cancel();
        return false;
      }
      created = node;
      timer = setTimeout(cancel, 5_000);
      update();
      if (!(await ready) || cancelled || !matches()) return false;
      // Recheck above in this same turn immediately before the one follow-up.
      consume(node.id);
      return true;
    },
  };
}
