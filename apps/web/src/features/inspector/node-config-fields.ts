import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { NodeSchema, type GraphNode, type NodeConfig } from '@orkeva/shared';
import { createAcknowledgedFieldDraft, integerFieldDraft, type AcknowledgedFieldDraft, type Format } from '../../components/ui/acknowledged-field-draft';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas/canvas-task-visit';

type ConfigKey = 'model' | 'reasoningEffort' | 'budgetTokens' | 'inheritGoal' | 'toolPermissions';
export type ConfigField<K extends ConfigKey> = {
  getDraft(): AcknowledgedFieldDraft | null;
  isPending(): boolean;
  readAuthority(): NodeConfig[K];
  isValid(): boolean;
  change(text: string, badInput?: boolean): void;
  choose(value: NodeConfig[K]): void;
  commit(trigger?: 'blur' | 'explicit'): Promise<void>;
  waitPending(): Promise<void>;
};

const rawString: Format<string> = { parse: text => text, format: text => text };
const permission: Format<NodeConfig['toolPermissions']> = {
  parse: text => text === 'read-only' || text === 'workspace-write' || text === 'full' ? text : undefined,
  format: String,
};
const booleanValue: Format<boolean> = {
  parse: text => text === 'true' ? true : text === 'false' ? false : undefined,
  format: String,
};

function desiredPatch<K extends ConfigKey>(key: K, value: NodeConfig[K]): Partial<NodeConfig> {
  return key === 'model' ? { model: value as string, modelLockedByUser: Boolean(value) } : { [key]: value };
}
function matches(config: NodeConfig, patch: Partial<NodeConfig>): boolean {
  return Object.entries(patch).every(([key, requested]) => Object.is(config[key as keyof NodeConfig], requested));
}
function readReceipt(receipt: unknown, nodeId: string, patch: Partial<NodeConfig>): boolean {
  if (!receipt || typeof receipt !== 'object' || !('node' in receipt)) return false;
  const raw = receipt.node;
  if (!raw || typeof raw !== 'object' || !('config' in raw) || !raw.config || typeof raw.config !== 'object' ||
      !Object.keys(patch).every(key => Object.hasOwn(raw.config as object, key))) return false;
  const parsed = NodeSchema.safeParse(raw);
  return parsed.success && parsed.data.id === nodeId && matches(parsed.data.config, patch) &&
    (!Object.hasOwn(patch, 'model') || parsed.data.config.automaticModelRef === undefined);
}

export function createNodeConfigFields(origin: CanvasTaskVisit, initial: GraphNode) {
  const nodeId = initial.id;
  let revision = 0;
  let editRevision = 0;
  let selectionEpoch = 0;
  let retired = false;
  let selected = true;
  const listeners = new Set<() => void>();
  const publish = () => { revision++; for (const listener of listeners) listener(); };
  const readNode = (state = useGraphStore.getState()) => {
    const route = useLayoutStore.getState().route;
    return !retired && route.kind === 'task' && route.taskId === origin.taskId && isCurrentCanvasTaskVisit(origin, state)
      ? state.graph?.nodes.find(node => node.id === nodeId && node.type === initial.type && node.nodeKind === initial.nodeKind) : undefined;
  };
  const currentSelection = () => useGraphStore.getState().selectedNodeId === nodeId && Boolean(readNode());
  selected = currentSelection();
  const observe = () => {
    const state = useGraphStore.getState();
    if (!isCurrentCanvasTaskVisit(origin, state) || !state.graph?.nodes.some(node =>
        node.id === nodeId && node.type === initial.type && node.nodeKind === initial.nodeKind)) retired = true;
    const now = currentSelection();
    if (selected !== now) { selected = now; selectionEpoch++; }
  };

  function field<K extends ConfigKey>(key: K, format: Format<NodeConfig[K]>): ConfigField<K> {
    let draft: AcknowledgedFieldDraft | null = null;
    let pending = 0;
    let tail: Promise<unknown> = Promise.resolve();
    const readAuthority = () => readNode()?.config[key] ?? initial.config[key];
    const save = (value: NodeConfig[K]) => {
      if (!currentSelection()) return Promise.resolve(false);
      pending++; publish();
      const patch = desiredPatch(key, value);
      const write = tail.then(async () => {
        const opening = readNode();
        if (!opening) return false; // never issue a queued write in a replaced visit
        if (matches(opening.config, patch)) return true;
        const keys = Object.keys(patch) as Array<keyof NodeConfig>;
        let observed = opening.config;
        let conflict = false;
        const stop = useGraphStore.subscribe(state => {
          observe();
          const live = readNode(state);
          if (!live) { conflict = true; return; }
          // A→B→A authority changes matter even if the final scalar happens
          // to equal the opening value again. The receipt cannot erase them.
          if (keys.some(field => !Object.is(live.config[field], observed[field]) &&
              !Object.is(live.config[field], patch[field]))) conflict = true;
          observed = live.config;
        });
        try {
          const raw = await apiClient.updateNode(origin.taskId, nodeId, patch);
          if (conflict || !readNode() || !readReceipt(raw, nodeId, patch)) return false;
          // The store's narrow acknowledgement boundary also fences an
          // older in-flight task-detail read. Don't install a whole node ACK
          // carrying other fields from a request-opening snapshot.
          return useGraphStore.getState().reconcileCanvasNodeAcknowledgement(origin, nodeId, live => {
            if (keys.some(field => !Object.is(live.config[field], opening.config[field]) &&
                !Object.is(live.config[field], patch[field]))) return null;
            if (matches(live.config, patch) && (key !== 'model' || live.config.automaticModelRef === undefined)) return live;
            return { ...live, config: { ...live.config, ...patch,
              ...(key === 'model' ? { automaticModelRef: undefined } : {}) } };
          });
        } finally { stop(); }
      }).catch(() => false).finally(() => { pending--; publish(); });
      tail = write;
      return write;
    };
    const controller = createAcknowledgedFieldDraft({
      ...format, readAuthority, save,
      onDraft: next => { draft = next; publish(); },
    });
    return {
      getDraft: () => draft, isPending: () => pending !== 0, readAuthority,
      isValid: controller.isValid,
      change: (text, badInput) => { if (currentSelection()) { editRevision++; controller.change(text, badInput); } },
      choose: value => {
        if (!currentSelection() || pending || (Object.is(value, readAuthority()) && !draft)) return;
        editRevision++;
        controller.change(format.format(value));
        void controller.commit('explicit');
      },
      commit: async trigger => { if (currentSelection()) await controller.commit(trigger); },
      waitPending: async () => { await tail; },
    };
  }
  const fields = {
    model: field('model', rawString),
    reasoningEffort: field('reasoningEffort', rawString),
    budgetTokens: field('budgetTokens', integerFieldDraft(2000, 200000)),
    toolPermissions: field('toolPermissions', permission),
    inheritGoal: field('inheritGoal', booleanValue),
  };
  const hasDirtyDraft = () => Object.values(fields).some(field => field.getDraft() != null || field.isPending());
  const isBlockedForRun = () => !fields.budgetTokens.isValid() ||
    Object.values(fields).some(field => field.getDraft()?.phase === 'failed');
  const executionKeys = ['model','modelLockedByUser','automaticModelRef','reasoningEffort','budgetTokens','toolPermissions','inheritGoal'] as const;
  return {
    ...fields,
    observe,
    isRetired: () => retired,
    hasDirtyDraft,
    hasUnconfirmedExecutionConfig: hasDirtyDraft,
    isBlockedForRun,
    // Join normal blur-triggered saves, or flush a valid uncommitted budget
    // from this exact intent. Don't repeat a rejected field implicitly.
    async prepareExecutionConfig(): Promise<(() => boolean) | null> {
      const intent = editRevision, selectedAtIntent = selectionEpoch;
      if (!currentSelection() || isBlockedForRun()) return null;
      if (fields.budgetTokens.getDraft()?.phase === 'editing') await fields.budgetTokens.commit('explicit');
      await Promise.all(Object.values(fields).map(field => field.waitPending()));
      const confirmed = readNode()?.config;
      if (!confirmed || !currentSelection() || editRevision !== intent || selectionEpoch !== selectedAtIntent || hasDirtyDraft()) return null;
      // Recheck this snapshot just before POST: never run information that
      // became stale while the independent title/prompt preparation finished.
      return () => {
        const live = readNode()?.config;
        return Boolean(live && currentSelection() && editRevision === intent && selectionEpoch === selectedAtIntent && !hasDirtyDraft() &&
          executionKeys.every(key => Object.is(live[key], confirmed[key])));
      };
    },
    getSnapshot: () => revision,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}
export type NodeConfigFieldsOwner = ReturnType<typeof createNodeConfigFields>;
const noSubscribe = () => () => {};
const empty = () => 0;

/** Retain separate node/field drafts within the exact canvas visit, including
 * tab/dock/focus-view remounts. Replaced graphs cannot inherit these leases. */
export function useNodeConfigFields(node: GraphNode | null): NodeConfigFieldsOwner | null {
  const visit = captureCanvasTaskVisit(useGraphStore.getState());
  const identity = visit ? JSON.stringify(visit) : '';
  const cache = useRef<{ identity: string; nodes: Map<string, NodeConfigFieldsOwner> }>({ identity, nodes: new Map() });
  if (cache.current.identity !== identity) cache.current = { identity, nodes: new Map() };
  let owner: NodeConfigFieldsOwner | null = null;
  if (visit && node) {
    owner = cache.current.nodes.get(node.id) ?? createNodeConfigFields(visit, node);
    cache.current.nodes.set(node.id, owner);
  }
  useLayoutEffect(() => {
    const check = () => {
      const active = useGraphStore.getState().selectedNodeId;
      for (const [id, entry] of cache.current.nodes) {
        entry.observe();
        if (entry.isRetired() || (id !== active && !entry.hasDirtyDraft())) cache.current.nodes.delete(id);
      }
    };
    const stopGraph = useGraphStore.subscribe(check);
    const stopLayout = useLayoutStore.subscribe(check);
    return () => { stopGraph(); stopLayout(); };
  }, []);
  useSyncExternalStore(owner?.subscribe ?? noSubscribe, owner?.getSnapshot ?? empty, empty);
  return owner;
}
