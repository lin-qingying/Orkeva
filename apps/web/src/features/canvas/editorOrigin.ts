import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';

const legacy = Symbol('legacy canvas');
type Workspace = ReturnType<typeof useGraphStore.getState>;
export type EditorOrigin = Workspace['canvasLease'] | typeof legacy;

function originOf(s: Workspace): EditorOrigin {
  return s.canvasSync === null ? legacy : s.canvasLease;
}

/** Capture in the render that offered the command, never after its confirmation or await. */
export const useEditorOrigin = () => useGraphStore(originOf);
export const getEditorOrigin = () => originOf(useGraphStore.getState());

export function sameEditorOwner(origin: EditorOrigin) {
  const s = useGraphStore.getState();
  if (origin === legacy) return s.canvasSync === null;
  const route = useLayoutStore.getState().route;
  return !!origin && s.canvasSync !== null && s.canvasLease === origin &&
    route.kind === 'task' && s.activeTaskId === route.taskId;
}

type Target = { node: string } | { edge: string };
export function editorCurrent(origin: EditorOrigin, target?: Target) {
  if (!sameEditorOwner(origin)) return false;
  if (origin === legacy) return true;
  const s = useGraphStore.getState();
  if (s.canvasSync?.phase !== 'trusted') return false;
  if (!target) return true;
  const graph = s.durableCanvasGraph;
  return ('node' in target ? graph?.nodes : graph?.edges)?.some(item =>
    item.id === ('node' in target ? target.node : target.edge)) ?? false;
}

export function requireEditor(origin: EditorOrigin, ...targets: Target[]) {
  if (!editorCurrent(origin) || !targets.every(target => editorCurrent(origin, target))) {
    throw new Error('The canvas changed. Please request the action again.');
  }
}

/** An already requested multi-step gesture may cross its own graph change notice.
 * Continue only on a fresh confirmed read with the same owner and live target.
 * Never reconnect, retry, resubmit, or enqueue an operation for another visit. */
export function afterEditorRead(origin: EditorOrigin, target?: Target): Promise<boolean> {
  const check = () => {
    if (!sameEditorOwner(origin)) return false;
    if (origin === legacy) return true;
    const state = useGraphStore.getState().canvasSync;
    if (state?.phase === 'pending' && state.stage === 'snapshot' && state.lastTrusted) return undefined;
    return editorCurrent(origin, target);
  };
  const initial = check();
  if (initial !== undefined) return Promise.resolve(initial);
  return new Promise(resolve => {
    const updated = () => {
      const admitted = check();
      if (admitted === undefined) return;
      offGraph();
      offRoute();
      resolve(admitted);
    };
    const offGraph = useGraphStore.subscribe(updated);
    const offRoute = useLayoutStore.subscribe(updated);
    updated();
  });
}
