import { useSyncExternalStore } from 'react';
import type { GraphNode } from '@orkeva/shared';
import { createAcknowledgedFieldDraft, type AcknowledgedFieldDraft } from '../../components/ui/acknowledged-field-draft';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas/canvas-task-visit';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { apiClient } from '../../services/api-client';

const fields = ['title', 'prompt'] as const;
type Field = typeof fields[number];
type TaskRecord = { taskId: string; taskCreatedAt: number; graphId: string; graphCreatedAt: number };
type RecordIdentity = TaskRecord & Pick<GraphNode, 'id' | 'type' | 'nodeKind'>;
type State = ReturnType<typeof useGraphStore.getState>;
function record(state: State): TaskRecord | undefined {
  if (!state.activeTask || !state.graph || state.loadingTask || state.activeTask.id !== state.graph.taskId) return;
  return { taskId: state.activeTask.id, taskCreatedAt: state.activeTask.createdAt,
    graphId: state.graph.id, graphCreatedAt: state.graph.createdAt };
}
const graphKey = (identity: TaskRecord) => JSON.stringify([identity.taskId, identity.taskCreatedAt, identity.graphId, identity.graphCreatedAt]);
const nodeKey = (identity: RecordIdentity) => JSON.stringify([graphKey(identity), identity.id, identity.type, identity.nodeKind]);
function currentNode(identity: RecordIdentity, state = useGraphStore.getState()) {
  const active = record(state);
  if (!active || graphKey(active) !== graphKey(identity)) return undefined;
  return state.graph?.nodes.find(node => node.id === identity.id && node.type === identity.type && node.nodeKind === identity.nodeKind);
}
function routeOwns(visit: CanvasTaskVisit) {
  const route = useLayoutStore.getState().route;
  return route.kind === 'task' && route.taskId === visit.taskId && isCurrentCanvasTaskVisit(visit, useGraphStore.getState());
}

export type NodeConfigurationSnapshot = Readonly<{ drafts: Record<Field, AcknowledgedFieldDraft | null>; busy: boolean }>;
const empty: NodeConfigurationSnapshot = { drafts: { title: null, prompt: null }, busy: false };
const owners = new Map<string, ReturnType<typeof createOwner>>();
const noSubscribe = () => () => {};
const emptySnapshot = () => empty;

function createOwner(identity: RecordIdentity, opening: GraphNode) {
  const key = nodeKey(identity);
  let snapshot: NodeConfigurationSnapshot = empty;
  const listeners = new Set<() => void>();
  const change = (next: NodeConfigurationSnapshot) => { snapshot = next; listeners.forEach(listener => listener()); };
  const editRevisions = { title: 0, prompt: 0 };
  const authorityRevisions = { title: 0, prompt: 0 };
  const last = { title: opening.title, prompt: opening.prompt };
  const tails: Partial<Record<Field, Promise<boolean>>> = {};
  let invalidated = false;
  let selectionEpoch = 0;
  let selected = useGraphStore.getState().selectedNodeId === opening.id;
  const controllers = {} as Record<Field, ReturnType<typeof createAcknowledgedFieldDraft<string>>>;
  const read = () => invalidated ? undefined : currentNode(identity);
  function observe(state: State) {
    const active = record(state), node = read();
    // A replacement graph/task incarnation or an observed node removal
    // retires the old record even if IDs are later reused.
    if (active && active.taskId === identity.taskId &&
        (graphKey(active) !== graphKey(identity) || !node)) {
      invalidated = true;
      owners.delete(key);
      selectionEpoch++;
      return;
    }
    const route = useLayoutStore.getState().route;
    const nowSelected = !!node && state.selectedNodeId === identity.id && route.kind === 'task' && route.taskId === identity.taskId;
    if (selected !== nowSelected) { selected = nowSelected; selectionEpoch++; }
    // Clean views need no persistent draft workspace. This also bounds the
    // registry across a long task-list browsing session.
    if (!selected && !snapshot.busy && fields.every(field => !snapshot.drafts[field])) {
      invalidated = true;
      owners.delete(key);
      return;
    }
    if (node) for (const field of fields) if (last[field] !== node[field]) {
      last[field] = node[field]; authorityRevisions[field]++;
    }
  }

  for (const field of fields) {
    controllers[field] = createAcknowledgedFieldDraft({
      readAuthority: () => read()?.[field] ?? last[field],
      // Save normalized text but keep the user's exact draft until confirmation.
      parse: text => field === 'title' && !text.trim() ? undefined : text,
      format: text => text,
      onDraft: draft => change({ ...snapshot, drafts: { ...snapshot.drafts, [field]: draft } }),
      save: raw => {
        const intentVisit = captureCanvasTaskVisit(useGraphStore.getState());
        const value = raw.trim();
        if (!intentVisit || !read()) return Promise.resolve(false);
        const work = async () => {
          const node = read();
          // A queued obsolete write never starts on a replacement task or after
          // the user authored different text without submitting it.
          if (!node || !routeOwns(intentVisit) || snapshot.drafts[field]?.phase !== 'saving' ||
              snapshot.drafts[field]?.text !== raw) return false;
          if (node[field] === value) return true;
          const revision = authorityRevisions[field];
          try {
            const receipt = await apiClient.updateNode(identity.taskId, identity.id, { [field]: value });
            if (!routeOwns(intentVisit) || !read() || receipt?.node?.id !== identity.id ||
                receipt.node.type !== identity.type || receipt.node.nodeKind !== identity.nodeKind || receipt.node[field] !== value) return false;
            // The exact requested field, not an old full-node response, may
            // advance the graph. Never undo intervening authority in that field.
            return useGraphStore.getState().reconcileCanvasNodeAcknowledgement(intentVisit, identity.id, current => {
              if (!read()) return null;
              if (current[field] === value) return current;
              if (authorityRevisions[field] !== revision) return null;
              return { ...current, [field]: value };
            });
          } catch { return false; }
        };
        const previous = tails[field];
        const pending = previous ? previous.then(work, work) : work();
        tails[field] = pending;
        return pending.finally(() => { if (tails[field] === pending) delete tails[field]; });
      },
    });
  }
  const setField = (field: Field, text: string) => {
    editRevisions[field]++;
    controllers[field].change(text);
  };
  async function run(launch: (visit: CanvasTaskVisit, owns: () => boolean) => Promise<boolean>,
    prepareExecutionConfig: () => Promise<(() => boolean) | null>) {
    const node = read(), visit = captureCanvasTaskVisit(useGraphStore.getState());
    if (!node || !visit || !routeOwns(visit) || !selected || snapshot.busy ||
      fields.some(field => snapshot.drafts[field]?.phase === 'failed')) return;
    const epoch = selectionEpoch;
    const revisions = { ...editRevisions };
    const expected = { title: snapshot.drafts.title ? snapshot.drafts.title.text.trim() : node.title,
      prompt: snapshot.drafts.prompt ? snapshot.drafts.prompt.text.trim() : node.prompt };
    change({ ...snapshot, busy: true });
    try {
      // Joining the already-started blur receipt is essential: no duplicate
      // PATCH and no execution until both exact values are acknowledged.
      // The execution-settings owner participates in this same start lease.
      // Prepare both independent domains concurrently, then recheck both
      // exact snapshots immediately before sending the sole rerun request.
      const [accepted, executionGuard] = await Promise.all([
        Promise.all(fields.map(field => controllers[field].commitAndWait('explicit'))),
        prepareExecutionConfig().catch(() => null),
      ]);
      const current = read();
      if (!accepted.every(Boolean) || !executionGuard?.() || !current || !routeOwns(visit) || !selected || selectionEpoch !== epoch ||
        fields.some(field => revisions[field] !== editRevisions[field] || !!snapshot.drafts[field] ||
          current[field] !== expected[field])) return;
      await launch(visit, () => selected && selectionEpoch === epoch && routeOwns(visit) && !!read());
    } finally { change({ ...snapshot, busy: false }); }
  }
  return { observe, run, setField, controllers, getSnapshot: () => snapshot,
    subscribe: (callback: () => void) => { listeners.add(callback); return () => { listeners.delete(callback); }; } };
}

useGraphStore.subscribe(state => owners.forEach(owner => owner.observe(state)));
useLayoutStore.subscribe(() => owners.forEach(owner => owner.observe(useGraphStore.getState())));

/** Persist inspector drafts across node selection, panel docking and task revisits.
 * Identity is the confirmed graph/task incarnation, never title, position or index. */
export function nodeConfigOwnerFor(node: GraphNode | null) {
  const active = record(useGraphStore.getState());
  if (!active || !node) return;
  const identity = { ...active, id: node.id, type: node.type, nodeKind: node.nodeKind };
  const key = nodeKey(identity);
  let owner = owners.get(key);
  if (!owner) { owner = createOwner(identity, node); owners.set(key, owner); }
  return owner;
}

export function useNodeConfigDrafts(node: GraphNode | null) {
  const owner = nodeConfigOwnerFor(node);
  const snapshot = useSyncExternalStore(owner?.subscribe ?? noSubscribe, owner?.getSnapshot ?? emptySnapshot, owner?.getSnapshot ?? emptySnapshot);
  return { owner, snapshot };
}
