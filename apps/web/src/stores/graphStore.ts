import { create } from 'zustand';
import type {
  ChatMessage,
  ChatToolStep,
  EdgePayloadMode,
  Graph,
  NodeType,
  Position,
  Project,
  Run,
  TaskSummary,
  WsServerEvent,
} from '@orkeva/shared';
import { canvasLayoutInput, computeElkLayout } from '../features/canvas/layout';
import { apiClient } from '../services/api-client';
import { wsClient } from '../services/ws-client';
import type { GraphBootstrapState } from './graphBootstrap';
import { projectCanvas } from './canvasProjection';
import { useSettingsStore } from './settingsStore';

export type InspectorTab = 'context' | 'stream' | 'artifact';

export interface EdgePulseVisual {
  pulseId: number;
  mode: EdgePayloadMode;
  tokens: number;
  startedAt: number;
}

export interface CanvasUndoEntry {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

interface PendingStreamDelta {
  nodeId: string;
  runId?: string;
  kind: 'thinking' | 'text';
  delta: string;
  timestamp: number;
  observed: number;
  canvasLease?: CanvasLease | null;
}

export type NodeComposerRequest =
  | {
      mode: 'append';
      parentNodeId: string;
      defaultType: NodeType;
      defaultPayloadMode: EdgePayloadMode;
    }
  | {
      mode: 'standalone';
      position: Position;
      defaultType: NodeType;
    };

export interface StreamingChatDraft {
  text: string;
  thinking: string;
  thinkingStartedAt?: number;
  toolSteps: ChatToolStep[];
}

export interface CanvasLease {
  readonly taskId: string;
  readonly visit: number;
  readonly generation: number;
}

export interface CanvasOwner { openTask(taskId: string | null): void; retry(): boolean }

interface GraphWorkspaceState {
  canvasSync: GraphBootstrapState | null;
  canvasLease: CanvasLease | null;
  durableCanvasGraph: Graph | null;
  /** Read-only rendering during a warm snapshot refresh, never command or plan input. */
  canvasPresentation: Graph | null;
  invalidateCanvasLayout: () => void;
  bindCanvas: (owner: CanvasOwner) => () => void;
  acceptCanvas: (owner: CanvasOwner, update: GraphBootstrapState) => void;
  retryCanvas: () => void;
  activeTaskId: string | null;
  activeTask: TaskSummary | null;
  activeProject: Project | null;
  messages: ChatMessage[];
  chatRevision: number;
  /** Live streaming assistant replies (text + thinking + inline toolSteps) keyed by messageId */
  streamingMessages: Record<string, StreamingChatDraft>;
  /** Allows user to open visual canvas manually even before any nodes exist */
  forceCanvasTaskId: string | null;
  graph: Graph | null;
  runs: Record<string, Run>;
  wsConnected: boolean;
  loadingTask: boolean;
  sendingMessage: boolean;
  planningPendingTaskId: string | null;

  // Selection & Inspector
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  inspectorTab: InspectorTab;

  // Layout & Camera
  layoutPositions: Record<string, Position>;
  userPositions: Record<string, Position>;
  followActive: boolean;
  lastActiveNodeId: string | null;

  // Undo / Redo history for interactive canvas mutations
  undoStack: CanvasUndoEntry[];
  redoStack: CanvasUndoEntry[];
  nodeComposerRequest: NodeComposerRequest | null;
  activeToolWorkbenchNodeId: string | null;

  // Ephemeral visual animations
  pulsingEdges: Record<string, EdgePulseVisual>;
  staleEdges: Record<string, number>;
  shakingNodes: Record<string, number>;

  // Actions
  setWsConnected: (connected: boolean) => void;
  openTask: (taskId: string) => Promise<void>;
  syncActiveTaskSilently: () => Promise<void>;
  clearActiveTask: () => void;
  applyEvent: (event: WsServerEvent) => void;
  selectNode: (nodeId: string | null) => void;
  selectEdge: (edgeId: string | null) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setFollowActive: (enabled: boolean) => void;
  setNodeUserPosition: (nodeId: string, pos: Position) => void;
  flushPersistedPositions: () => void;
  runAutoLayout: (resetUserPositions?: boolean) => Promise<void>;
  setSendingMessage: (sending: boolean) => void;
  setPlanningPending: (taskId: string | null) => void;
  replaceMessages: (messages: ChatMessage[], revision?: number) => void;
  syncChatHistory: () => Promise<void>;
  setForceCanvasTask: (taskId: string | null) => void;
  pushUndoEntry: (entry: CanvasUndoEntry) => void;
  undoCanvas: () => Promise<string | null>;
  redoCanvas: () => Promise<string | null>;
  openNodeComposer: (req: NodeComposerRequest) => void;
  closeNodeComposer: () => void;
  openToolWorkbench: (nodeId: string) => void;
  closeToolWorkbench: () => void;
}

let pulseSeq = 1;
let layoutSeq = 1;
let persistPosTimer: ReturnType<typeof setTimeout> | null = null;
let dirtyNodePosIds = new Set<string>();

// Frame-batched node.stream buffer so high-speed LLM streams never thrash React Flow
let pendingStreamDeltas: PendingStreamDelta[] = [];
let streamRafId: number | null = null;

export const useGraphStore = create<GraphWorkspaceState>((set, get) => {
  let canvasOwner: CanvasOwner | null = null;
  let priorDisplay: Graph | null = null;
  const discardPreview = () => {
    if (persistPosTimer) clearTimeout(persistPosTimer);
    persistPosTimer = null;
    dirtyNodePosIds.clear();
  };
  const freshCanvas = {
    graph: null, durableCanvasGraph: null, canvasPresentation: null, canvasLease: null,
    selectedNodeId: null, selectedEdgeId: null, layoutPositions: {}, userPositions: {},
    undoStack: [], redoStack: [], lastActiveNodeId: null, nodeComposerRequest: null,
    activeToolWorkbenchNodeId: null, pulsingEdges: {}, shakingNodes: {}, staleEdges: {},
  };
  let taskVisit = 0;
  let loadedVisit = -1;
  let detailOrder = 0;
  // Local ordering for an already loaded workspace, not service timestamps.
  const latest = { graph: 0, runs: 0, drafts: 0 };
  const observeNodeChange = (nodeId: string, runId?: string, run?: Run) => {
    const { graph, runs } = get();
    if (!graph && !canvasOwner) return;
    if (graph?.nodes.some(node => node.id === nodeId)) latest.graph = ++detailOrder;
    if (run || (runId && runs[runId])) latest.runs = ++detailOrder;
  };

  const displayFor = (event: { nodeId: string; graphId?: string }) => {
    const { graph, canvasSync } = get();
    if (!canvasOwner) return graph;
    return canvasSync?.phase === 'trusted' && graph && (!event.graphId || graph.id === event.graphId) &&
      graph.nodes.some(n => n.id === event.nodeId) ? graph : null;
  };

  const flushStreamDeltas = () => {
    streamRafId = null;
    if (pendingStreamDeltas.length === 0) return;
    const batch = pendingStreamDeltas;
    pendingStreamDeltas = [];

    set((state) => {
      if (!state.graph && !canvasOwner) return state;
      const nodeMap = new Map((state.graph?.nodes ?? []).map((n) => [n.id, n]));
      const runs = { ...state.runs };
      let changed = false;

      for (const item of batch) {
        const prevNode = (!canvasOwner || (item.canvasLease && item.canvasLease === state.canvasLease)) ? nodeMap.get(item.nodeId) : undefined;
        if (prevNode) {
          latest.graph = Math.max(latest.graph, item.observed);
          const prev = prevNode.streamKind === item.kind ? (prevNode.streamPreview ?? '') : '';
          nodeMap.set(item.nodeId, {
            ...prevNode,
            streamKind: item.kind,
            streamPreview: (prev + item.delta).slice(-280),
          });
          changed = true;
        }
        if (item.runId && runs[item.runId]) {
          latest.runs = Math.max(latest.runs, item.observed);
          const run = runs[item.runId]!;
          const steps = [...run.steps];
          const last = steps[steps.length - 1];
          if (last && last.kind === item.kind) {
            steps[steps.length - 1] = { ...last, content: last.content + item.delta };
          } else {
            steps.push({
              id: `step_${item.kind}_${item.timestamp}`,
              kind: item.kind,
              content: item.delta,
              timestamp: item.timestamp,
            });
          }
          runs[item.runId] = { ...run, steps };
          changed = true;
        }
      }

      if (!changed) return state;
      return {
        ...(state.graph ? { graph: { ...state.graph, nodes: Array.from(nodeMap.values()) } } : {}),
        runs,
      };
    });
  };

  const schedulePositionPersist = (nodeId: string) => {
    dirtyNodePosIds.add(nodeId);
    if (persistPosTimer) clearTimeout(persistPosTimer);
    persistPosTimer = setTimeout(() => {
      get().flushPersistedPositions();
    }, 450);
  };

  return {
    canvasSync: null, canvasLease: null, durableCanvasGraph: null, canvasPresentation: null,
    invalidateCanvasLayout: () => { if (canvasOwner) layoutSeq++; },
    bindCanvas: owner => {
      canvasOwner = owner;
      priorDisplay = null;
      set({ ...freshCanvas, canvasSync: { phase: 'idle' } });
      if (get().activeTaskId) owner.openTask(get().activeTaskId);
      return () => {
        if (canvasOwner !== owner) return;
        canvasOwner = null;
        priorDisplay = null;
        discardPreview();
        set({ ...freshCanvas, canvasSync: null });
      };
    },
    acceptCanvas: (owner, update) => {
      if (owner !== canvasOwner || (update.phase !== 'idle' && update.taskId !== get().activeTaskId)) return;
      const state = get();
      discardPreview();
      if (update.phase !== 'trusted') {
        const ordinary = update.phase === 'pending' && update.stage === 'snapshot' &&
          !!update.lastTrusted && state.canvasLease?.visit === update.visit;
        if (ordinary) {
          priorDisplay = state.graph ?? priorDisplay;
          set({ canvasSync: update, graph: null, canvasPresentation: priorDisplay });
        } else {
          priorDisplay = null;
          set({ ...freshCanvas, canvasSync: update });
        }
        return;
      }
      const { graph, generation } = update.snapshot;
      const same = state.canvasLease?.visit === update.visit && state.canvasLease.generation === generation &&
        state.durableCanvasGraph?.id === graph?.id;
      const display = projectCanvas(graph, same ? state.durableCanvasGraph : null, same ? state.graph ?? priorDisplay : null);
      priorDisplay = null;
      const pins: Record<string, Position> = {}, coordinates: Record<string, Position> = {};
      for (const node of graph?.nodes ?? []) {
        coordinates[node.id] = node.position;
        if (node.userPositioned) pins[node.id] = node.position;
      }
      const member = (id: string | null) => graph?.nodes.some(n => n.id === id) ? id : null;
      set({
        ...(!same ? freshCanvas : {}),
        canvasSync: update, durableCanvasGraph: graph, graph: display, canvasPresentation: null,
        canvasLease: same ? state.canvasLease : { taskId: update.taskId, visit: update.visit, generation },
        layoutPositions: coordinates, userPositions: pins,
        selectedNodeId: same ? member(state.selectedNodeId) : null,
        activeToolWorkbenchNodeId: same && graph?.nodes.some(n => n.id === state.activeToolWorkbenchNodeId &&
          (n.type === 'tool' || n.nodeKind === 'tool' || n.toolConfig)) ? state.activeToolWorkbenchNodeId : null,
        selectedEdgeId: same && graph?.edges.some(e => e.id === state.selectedEdgeId) ? state.selectedEdgeId : null,
        ...(graph?.status !== 'planning' && state.planningPendingTaskId === update.taskId ? { planningPendingTaskId: null } : {}),
      });
    },
    retryCanvas: () => { canvasOwner?.retry(); },
    activeTaskId: null,
    activeTask: null,
    activeProject: null,
    messages: [],
    chatRevision: -1,
    streamingMessages: {},
    forceCanvasTaskId: null,
    graph: null,
    runs: {},
    wsConnected: false,
    loadingTask: false,
    sendingMessage: false,
    planningPendingTaskId: null,

    selectedNodeId: null,
    selectedEdgeId: null,
    inspectorTab: 'context',

    layoutPositions: {},
    userPositions: {},
    followActive: true,
    lastActiveNodeId: null,

    undoStack: [],
    redoStack: [],
    nodeComposerRequest: null,
    activeToolWorkbenchNodeId: null,

    pulsingEdges: {},
    staleEdges: {},
    shakingNodes: {},

    setWsConnected: (wsConnected) => set({ wsConnected }),
    setSendingMessage: (sendingMessage) => set({ sendingMessage }),
    setPlanningPending: (planningPendingTaskId) => set({ planningPendingTaskId }),
    replaceMessages: (messages, revision) => set((state) =>
      (revision ?? -1) >= state.chatRevision ? { messages, chatRevision: revision ?? -1 } : state,
    ),
    syncChatHistory: async () => {
      const taskId = get().activeTaskId;
      if (!taskId) return;
      try {
        const { messages, revision } = await apiClient.getChatHistory(taskId);
        if (get().activeTaskId === taskId) get().replaceMessages(messages, revision);
      } catch {
        // The next event or task details reload after reconnect can catch up.
      }
    },
    setForceCanvasTask: (forceCanvasTaskId) => set({ forceCanvasTaskId }),
    openNodeComposer: (nodeComposerRequest) => set({ nodeComposerRequest }),
    closeNodeComposer: () => set({ nodeComposerRequest: null }),
    openToolWorkbench: (activeToolWorkbenchNodeId) => set({ activeToolWorkbenchNodeId }),
    closeToolWorkbench: () => set({ activeToolWorkbenchNodeId: null }),

    pushUndoEntry: (entry) =>
      set((s) => ({
        undoStack: [...s.undoStack.slice(-29), entry],
        redoStack: [],
      })),

    undoCanvas: async () => {
      const owner = canvasOwner;
      const { undoStack, canvasLease } = get();
      if (canvasOwner && get().canvasSync?.phase !== 'trusted') return null;
      if (undoStack.length === 0) return null;
      const entry = undoStack[undoStack.length - 1]!;
      await entry.undo();
      if (owner !== canvasOwner || (canvasOwner && get().canvasLease !== canvasLease)) return null;
      set((s) => ({
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack.slice(-29), entry],
      }));
      return entry.label;
    },

    redoCanvas: async () => {
      const owner = canvasOwner;
      const { redoStack, canvasLease } = get();
      if (canvasOwner && get().canvasSync?.phase !== 'trusted') return null;
      if (redoStack.length === 0) return null;
      const entry = redoStack[redoStack.length - 1]!;
      await entry.redo();
      if (owner !== canvasOwner || (canvasOwner && get().canvasLease !== canvasLease)) return null;
      set((s) => ({
        redoStack: s.redoStack.slice(0, -1),
        undoStack: [...s.undoStack.slice(-29), entry],
      }));
      return entry.label;
    },

    clearActiveTask: () => {
      taskVisit++;
      // Persist any pending dragged node positions before leaving the task
      if (canvasOwner) discardPreview();
      else get().flushPersistedPositions();
      if (streamRafId !== null) {
        cancelAnimationFrame(streamRafId);
        streamRafId = null;
      }
      layoutSeq++;
      if (canvasOwner) canvasOwner.openTask(null);
      else wsClient.subscribeTask(null);
      pendingStreamDeltas = [];
      dirtyNodePosIds.clear();
      set({
        activeTaskId: null,
        activeTask: null,
        activeProject: null,
        messages: [],
        chatRevision: -1,
        streamingMessages: {},
        sendingMessage: false,
        graph: null,
        runs: {},
        selectedNodeId: null,
        selectedEdgeId: null,
        layoutPositions: {},
        userPositions: {},
        lastActiveNodeId: null,
        nodeComposerRequest: null,
        activeToolWorkbenchNodeId: null,
        pulsingEdges: {},
        staleEdges: {},
        shakingNodes: {},
        undoStack: [],
        redoStack: [],
      });
    },

    openTask: async (taskId) => {
      const visit = ++taskVisit;
      // Flush dragged node positions for the previous task before switching
      if (canvasOwner) discardPreview();
      else if (get().activeTaskId && get().activeTaskId !== taskId) {
        get().flushPersistedPositions();
      }
      if (streamRafId !== null) {
        cancelAnimationFrame(streamRafId);
        streamRafId = null;
      }
      layoutSeq++;
      if (!canvasOwner) wsClient.subscribeTask(taskId);
      const initialOwner = canvasOwner;
      pendingStreamDeltas = [];
      dirtyNodePosIds.clear();
      set({
        ...(canvasOwner ? { ...freshCanvas, canvasSync: { phase: 'idle' as const } } : {}),
        activeTaskId: taskId,
        activeTask: null,
        activeProject: null,
        messages: [],
        chatRevision: -1,
        graph: null,
        runs: {},
        loadingTask: true,
        sendingMessage: false,
        selectedNodeId: null,
        selectedEdgeId: null,
        streamingMessages: {},
        layoutPositions: {},
        userPositions: {},
        lastActiveNodeId: null,
        nodeComposerRequest: null,
        activeToolWorkbenchNodeId: null,
        pulsingEdges: {},
        staleEdges: {},
        shakingNodes: {},
        undoStack: [],
        redoStack: [],
      });

      initialOwner?.openTask(taskId);
      try {
        const detail = await apiClient.getTaskDetail(taskId);
        if (get().activeTaskId !== taskId || initialOwner !== canvasOwner || (canvasOwner && taskVisit !== visit)) return;

        // Restore persisted user-dragged node positions from SQLite!
        const restoredUserPositions: Record<string, Position> = {};
        if (!canvasOwner && detail.graph) {
          for (const n of detail.graph.nodes) {
            if (n.userPositioned) {
              restoredUserPositions[n.id] = n.position;
            }
          }
        }

        if (taskVisit === visit) loadedVisit = visit;
        set({
          activeTask: detail.task,
          activeProject: detail.project,
          ...((detail.chatRevision ?? -1) >= get().chatRevision
            ? { messages: detail.messages, chatRevision: detail.chatRevision ?? -1 }
            : {}),
          ...(!canvasOwner ? { graph: detail.graph, userPositions: restoredUserPositions } : {}),
          runs: detail.runs,
          loadingTask: false,
        });

        if (!canvasOwner && detail.graph && detail.graph.nodes.length > 0) {
          const allHaveSavedPos = detail.graph.nodes.every((n) => n.userPositioned);
          if (allHaveSavedPos) {
            const directPos: Record<string, Position> = {};
            for (const n of detail.graph.nodes) directPos[n.id] = n.position;
            set({ layoutPositions: directPos, userPositions: directPos });
          } else {
            const hasSavedPositions = Object.keys(restoredUserPositions).length > 0;
            void get().runAutoLayout(!hasSavedPositions);
          }
        }
      } catch {
        if (get().activeTaskId === taskId && initialOwner === canvasOwner && (!canvasOwner || taskVisit === visit)) {
          set({ loadingTask: false });
        }
      }
    },

    syncActiveTaskSilently: async () => {
      const { activeTaskId: taskId, activeTask, loadingTask } = get();
      if (!taskId) return;
      // A cold open may only contain fragments. Leave its hydration and layout
      // behavior alone; domain-level preservation assumes a loaded workspace.
      const visit = taskVisit;
      const initialOwner = canvasOwner;
      const loaded = loadedVisit === visit && !loadingTask && activeTask?.id === taskId;
      const request = loaded ? ++detailOrder : 0;
      try {
        const detail = await apiClient.getTaskDetail(taskId);
        const state = get();
        if (state.activeTaskId !== taskId || initialOwner !== canvasOwner || ((loaded || canvasOwner) && taskVisit !== visit)) return;

        // Deltas already observed but not yet rendered also belong to the live state.
        const queued = loaded ? pendingStreamDeltas.filter(item => item.observed > request) : [];
        const liveNodes = queued.length ? new Set(state.graph?.nodes.map(node => node.id)) : null;
        const hasQueuedGraph = queued.some(item => liveNodes?.has(item.nodeId));
        const hasQueuedRun = queued.some(item => item.runId && state.runs[item.runId]);
        const take = (domain: keyof typeof latest) => {
          if (!loaded) return true;
          if (latest[domain] > request) return false;
          latest[domain] = request;
          return true;
        };
        const takeGraph = !canvasOwner && !hasQueuedGraph && take('graph');
        const topologyChanged = takeGraph && (
          (state.graph?.nodes.length ?? 0) !== (detail.graph?.nodes.length ?? 0) ||
          (state.graph?.edges.length ?? 0) !== (detail.graph?.edges.length ?? 0)
        );

        set({
          activeTask: detail.task,
          activeProject: detail.project,
          ...((detail.chatRevision ?? -1) >= state.chatRevision
            ? { messages: detail.messages, chatRevision: detail.chatRevision ?? -1 }
            : {}),
          ...(takeGraph ? { graph: detail.graph } : {}),
          ...(!hasQueuedRun && take('runs') ? { runs: detail.runs } : {}),
          ...(take('drafts') ? { streamingMessages: {} } : {}),
        });

        if (taskVisit === visit && !state.loadingTask) loadedVisit = visit;
        if (topologyChanged && detail.graph && detail.graph.nodes.length > 0) {
          void get().runAutoLayout(false);
        }
      } catch {
        // silent reconnect sync
      }
    },

    selectNode: (nodeId) =>
      set((s) => ({
        selectedNodeId: nodeId,
        selectedEdgeId: nodeId ? null : s.selectedEdgeId,
      })),

    selectEdge: (edgeId) =>
      set((s) => ({
        selectedEdgeId: edgeId,
        selectedNodeId: edgeId ? null : s.selectedNodeId,
      })),

    setInspectorTab: (inspectorTab) => set({ inspectorTab }),
    setFollowActive: (followActive) => set({ followActive }),

    setNodeUserPosition: (nodeId, pos) => {
      if (canvasOwner && (get().canvasSync?.phase !== 'trusted' || !get().graph?.nodes.some(n => n.id === nodeId))) return;
      if (canvasOwner) layoutSeq++; // a newer gesture takes precedence
      set((s) => ({
        userPositions: { ...s.userPositions, [nodeId]: pos },
        layoutPositions: { ...s.layoutPositions, [nodeId]: pos },
      }));
      if (canvasOwner) dirtyNodePosIds.add(nodeId); // preview until the originating gesture admits its final batch
      else schedulePositionPersist(nodeId);
    },

    flushPersistedPositions: () => {
      if (persistPosTimer) {
        clearTimeout(persistPosTimer);
        persistPosTimer = null;
      }
      if (canvasOwner && get().canvasSync?.phase !== 'trusted') { discardPreview(); return; }
      const { activeTaskId, userPositions } = get();
      if (!activeTaskId || dirtyNodePosIds.size === 0) return;
      const batch: Array<{ nodeId: string; x: number; y: number; userPositioned: boolean }> = [];
      for (const nodeId of dirtyNodePosIds) {
        const pos = userPositions[nodeId];
        if (pos) {
          batch.push({ nodeId, x: pos.x, y: pos.y, userPositioned: true });
        }
      }
      dirtyNodePosIds.clear();
      if (batch.length > 0) {
        void apiClient.updateNodePositions(activeTaskId, batch).catch(() => {});
      }
    },

    runAutoLayout: async (resetUserPositions = false) => {
      const state = get();
      const owner = canvasOwner;
      const inputs = owner ? state.durableCanvasGraph : state.graph;
      if (!inputs || inputs.nodes.length === 0 || (canvasOwner && state.canvasSync?.phase !== 'trusted')) return;
      const targetTaskId = state.activeTaskId;
      const mySeq = ++layoutSeq;
      const spacing = useSettingsStore.getState().settings?.canvas.layoutSpacing ?? 'normal';
      const nextUserPositions = resetUserPositions ? {} : state.userPositions;
      const layoutKey = owner && resetUserPositions ? canvasLayoutInput(inputs.nodes, inputs.edges) : null;
      const positions = await computeElkLayout(
        inputs.nodes,
        inputs.edges,
        nextUserPositions,
        !resetUserPositions,
        spacing,
      );
      // Abort stale layout results if user switched tasks or triggered a newer layout
      // A human-invoked layout may finish during an ordinary read. Do not
      // waste that edit for an unrelated status change, or blindly replay it
      // on different geometry. Retry/disconnect/navigation never resume it.
      const waiting = () => {
        const s = get();
        return owner && owner === canvasOwner && layoutKey !== null && layoutSeq === mySeq &&
          s.canvasLease === state.canvasLease && s.canvasSync?.phase === 'pending' &&
          s.canvasSync.stage === 'snapshot' && s.canvasSync.lastTrusted !== null;
      };
      if (waiting()) await new Promise<void>(done => {
        const off = useGraphStore.subscribe(() => { if (!waiting()) { off(); done(); } });
      });
      const latest = get();
      if (latest.activeTaskId !== targetTaskId || layoutSeq !== mySeq || owner !== canvasOwner ||
          (owner && (latest.canvasSync?.phase !== 'trusted' || latest.canvasLease !== state.canvasLease ||
            !latest.durableCanvasGraph || (layoutKey === null ? latest.durableCanvasGraph !== inputs :
              canvasLayoutInput(latest.durableCanvasGraph.nodes, latest.durableCanvasGraph.edges) !== layoutKey) ||
            (useSettingsStore.getState().settings?.canvas.layoutSpacing ?? 'normal') !== spacing))) return;
      const mergedUserPos = resetUserPositions ? {} : latest.userPositions;
      const mergedLayout = resetUserPositions
        ? positions
        : { ...positions, ...mergedUserPos };
      set({ layoutPositions: mergedLayout, userPositions: mergedUserPos });

      // Persist clean reset positions when user explicitly invokes Auto Layout
      if (resetUserPositions && targetTaskId) {
        const batch = Object.entries(positions).map(([nodeId, pos]) => ({
          nodeId,
          x: pos.x,
          y: pos.y,
          userPositioned: false,
        }));
        if (batch.length > 0) {
          void apiClient.updateNodePositions(targetTaskId, batch).catch(() => {});
        }
      }
    },

    applyEvent: (event) => {
      const now = Date.now();
      if (event.type === 'task.updated') {
        if (get().activeTaskId === event.task.id) {
          set({ activeTask: event.task });
        }
        return;
      }

      if (event.taskId !== get().activeTaskId) return;

      switch (event.type) {
        case 'chat.delta': {
          if (!event.done || get().streamingMessages[event.messageId]) latest.drafts = ++detailOrder;
          set((s) => {
            if (event.done) {
              const next = { ...s.streamingMessages };
              delete next[event.messageId];
              return { streamingMessages: next };
            }
            const prev: StreamingChatDraft = s.streamingMessages[event.messageId] ?? {
              text: '',
              thinking: '',
              toolSteps: [],
            };
            const nextDraft: StreamingChatDraft = {
              text: event.kind === 'thinking' ? prev.text : prev.text + event.delta,
              thinking: event.kind === 'thinking' ? prev.thinking + event.delta : prev.thinking,
              thinkingStartedAt:
                event.kind === 'thinking'
                  ? (prev.thinkingStartedAt ?? event.timestamp)
                  : prev.thinkingStartedAt,
              toolSteps: event.toolStep
                ? prev.toolSteps.some((t) => t.callId === event.toolStep!.callId)
                  ? prev.toolSteps.map((t) =>
                      t.callId === event.toolStep!.callId ? event.toolStep! : t,
                    )
                  : [...prev.toolSteps, event.toolStep]
                : prev.toolSteps,
            };
            return {
              streamingMessages: {
                ...s.streamingMessages,
                [event.messageId]: nextDraft,
              },
            };
          });
          break;
        }

        case 'chat.history.changed': {
          if (event.revision > get().chatRevision) void get().syncChatHistory();
          break;
        }

        case 'chat.message': {
          if (get().streamingMessages[event.message.id]) latest.drafts = ++detailOrder;
          const revision = event.revision;
          const current = get().chatRevision;
          if (revision !== undefined && revision > current + 1) {
            // Another tab may have switched the active history before this append.
            void get().syncChatHistory();
          }
          set((s) => {
            const nextStreaming = { ...s.streamingMessages };
            delete nextStreaming[event.message.id];
            if ((revision !== undefined && revision !== current + 1) ||
                s.messages.some((m) => m.id === event.message.id)) {
              return { streamingMessages: nextStreaming };
            }
            return {
              messages: [...s.messages, event.message],
              chatRevision: revision ?? s.chatRevision,
              streamingMessages: nextStreaming,
            };
          });
          break;
        }

        case 'graph.patched': {
          if (canvasOwner) {
            // Legacy task events still own run history, never durable graph fields.
            // Stale-edge pulses decorate only previously accepted members.
            const state = get();
            if (state.canvasSync?.phase === 'trusted' && state.graph?.id === event.graphId && event.staleEdgeIds?.length) {
              const members = new Set(state.graph.edges.map(e => e.id));
              const ids = event.staleEdgeIds.filter(id => members.has(id));
              if (ids.length) {
                const lease = state.canvasLease;
                set({ staleEdges: { ...state.staleEdges, ...Object.fromEntries(ids.map(id => [id, now])) } });
                setTimeout(() => set(s => {
                  if (s.canvasLease !== lease) return s;
                  const next = { ...s.staleEdges };
                  for (const id of ids) if (next[id] === now) delete next[id];
                  return { staleEdges: next };
                }), 1300);
              }
            }
            if (event.reset || event.upsertRuns?.length) {
              latest.runs = ++detailOrder;
              set(s => {
                const runs = event.reset ? {} : { ...s.runs };
                for (const r of event.upsertRuns ?? []) runs[r.id] = r;
                return { runs };
              });
            }
            break;
          }
          if (event.reset || !get().graph || event.graphMeta || event.upsertNodes?.length ||
              event.removeNodeIds?.length || event.upsertEdges?.length || event.removeEdgeIds?.length) {
            latest.graph = ++detailOrder;
          }
          if (event.reset || event.upsertRuns?.length) latest.runs = ++detailOrder;
          let topologyChanged = false;
          let newestNodeId: string | null = null;

          set((state) => {
            const baseGraph: Graph =
              event.reset || !state.graph
                ? {
                    id: event.graphId,
                    taskId: event.taskId,
                    title: event.graphMeta?.title ?? state.activeTask?.title ?? 'Task Graph',
                    repoPath: event.graphMeta?.repoPath ?? state.activeProject?.repoPath ?? '',
                    rootGoal: event.graphMeta?.rootGoal ?? '',
                    status: event.graphMeta?.status ?? 'running',
                    planningError: event.graphMeta?.planningError ?? undefined,
                    planningErrorCode: event.graphMeta?.planningErrorCode ?? undefined,
                    nodes: [],
                    edges: [],
                    createdAt: now,
                    updatedAt: now,
                  }
                : {
                    ...state.graph,
                    title: event.graphMeta?.title ?? state.graph.title,
                    repoPath: event.graphMeta?.repoPath ?? state.graph.repoPath,
                    rootGoal: event.graphMeta?.rootGoal ?? state.graph.rootGoal,
                    status: event.graphMeta?.status ?? state.graph.status,
                    planningError:
                      event.graphMeta && 'planningError' in event.graphMeta
                        ? (event.graphMeta.planningError ?? undefined)
                        : state.graph.planningError,
                    planningErrorCode:
                      event.graphMeta && 'planningErrorCode' in event.graphMeta
                        ? (event.graphMeta.planningErrorCode ?? undefined)
                        : state.graph.planningErrorCode,
                    updatedAt: now,
                    nodes: [...state.graph.nodes],
                    edges: [...state.graph.edges],
                  };

            const existingEdgeIds = new Set(baseGraph.edges.map((e) => e.id));
            const nextUserPositions = event.reset ? {} : { ...state.userPositions };

            let nextNeedsAutoLayout = false;
            if (event.upsertNodes) {
              for (const incoming of event.upsertNodes) {
                const idx = baseGraph.nodes.findIndex((n) => n.id === incoming.id);
                if (idx >= 0) baseGraph.nodes[idx] = incoming;
                else {
                  baseGraph.nodes.push(incoming);
                  topologyChanged = true;
                  newestNodeId = incoming.id;
                  if (incoming.userPositioned) {
                    nextUserPositions[incoming.id] = incoming.position;
                  } else {
                    nextNeedsAutoLayout = true;
                  }
                }
              }
            }

            let nextSelectedNode = event.reset ? null : state.selectedNodeId;
            if (event.removeNodeIds?.length) {
              const setIds = new Set(event.removeNodeIds);
              baseGraph.nodes = baseGraph.nodes.filter((n) => !setIds.has(n.id));
              for (const id of setIds) delete nextUserPositions[id];
              if (nextSelectedNode && setIds.has(nextSelectedNode)) nextSelectedNode = null;
              topologyChanged = true;
            }

            if (event.upsertEdges) {
              for (const incoming of event.upsertEdges) {
                const idx = baseGraph.edges.findIndex((e) => e.id === incoming.id);
                if (idx >= 0) baseGraph.edges[idx] = incoming;
                else {
                  baseGraph.edges.push(incoming);
                  if (!existingEdgeIds.has(incoming.id)) topologyChanged = true;
                }
              }
            }

            let nextSelectedEdge = event.reset ? null : state.selectedEdgeId;
            if (event.removeEdgeIds?.length) {
              const setIds = new Set(event.removeEdgeIds);
              baseGraph.edges = baseGraph.edges.filter((e) => !setIds.has(e.id));
              if (nextSelectedEdge && setIds.has(nextSelectedEdge)) nextSelectedEdge = null;
              topologyChanged = true;
            }

            const nextRuns = event.reset ? {} : { ...state.runs };
            if (event.upsertRuns) {
              for (const r of event.upsertRuns) nextRuns[r.id] = r;
            }

            const nextStaleEdges = { ...state.staleEdges };
            if (event.staleEdgeIds) {
              for (const id of event.staleEdgeIds) nextStaleEdges[id] = now;
            }

            const nextPlanningPending =
              baseGraph.status !== 'planning' && state.planningPendingTaskId === event.taskId
                ? null
                : state.planningPendingTaskId;

            const nextLayoutPositions = event.reset ? {} : { ...state.layoutPositions };
            if (event.upsertNodes) {
              for (const incoming of event.upsertNodes) {
                if (incoming.userPositioned || !nextLayoutPositions[incoming.id]) {
                  nextLayoutPositions[incoming.id] = incoming.position;
                }
              }
            }

            if (nextNeedsAutoLayout) topologyChanged = true;

            return {
              graph: baseGraph,
              runs: nextRuns,
              staleEdges: nextStaleEdges,
              layoutPositions: nextLayoutPositions,
              userPositions: nextUserPositions,
              selectedNodeId: nextSelectedNode,
              selectedEdgeId: nextSelectedEdge,
              lastActiveNodeId: newestNodeId ?? state.lastActiveNodeId,
              planningPendingTaskId: nextPlanningPending,
            };
          });

          // Never destructively re-layout user-positioned or collision-free locally placed nodes!
          if (event.reset && (get().graph?.nodes.some((n) => !n.userPositioned) ?? false)) {
            void get().runAutoLayout(true);
          } else if (topologyChanged && (get().graph?.nodes.some((n) => !n.userPositioned) ?? false)) {
            void get().runAutoLayout(false);
          }

          if (event.staleEdgeIds?.length) {
            const ids = event.staleEdgeIds;
            setTimeout(() => {
              set((s) => {
                const next = { ...s.staleEdges };
                for (const id of ids) if (next[id] === now) delete next[id];
                return { staleEdges: next };
              });
            }, 1300);
          }
          break;
        }

        case 'node.state': {
          observeNodeChange(event.nodeId, event.runId, event.run);
          set((state) => {
            const graph = displayFor(event);
            if (!graph && !canvasOwner) return state;
            const nodes = (graph?.nodes ?? []).map((n) =>
              n.id === event.nodeId
                ? {
                    ...n,
                    status: event.status,
                    latestRunId: event.runId ?? n.latestRunId,
                    durationMs: event.durationMs ?? n.durationMs,
                    tokensUsed: event.tokensUsed ?? n.tokensUsed,
                    costUsd: event.costUsd ?? n.costUsd,
                    activeTools: event.status === 'running' ? n.activeTools : [],
                  }
                : n,
            );
            const runs = { ...state.runs };
            if (event.run) runs[event.run.id] = event.run;
            else if (event.runId && runs[event.runId]) {
              runs[event.runId] = { ...runs[event.runId]!, status: event.status };
            }

            const shakingNodes =
              event.status === 'failed'
                ? { ...state.shakingNodes, [event.nodeId]: now }
                : state.shakingNodes;

            return {
              ...(graph ? { graph: { ...graph, nodes, updatedAt: now }, shakingNodes } : {}),
              runs,
              lastActiveNodeId:
                graph && (event.status === 'running' || event.status === 'failed')
                  ? event.nodeId
                  : state.lastActiveNodeId,
            };
          });

          if (event.status === 'failed') {
            setTimeout(() => {
              set((s) => {
                const next = { ...s.shakingNodes };
                if (next[event.nodeId] === now) delete next[event.nodeId];
                return { shakingNodes: next };
              });
            }, 550);
          }
          break;
        }

        case 'edge.pulse': {
          if (canvasOwner && (get().graph?.id !== event.graphId || !get().graph?.edges.some(e => e.id === event.edgeId))) break;
          const pulseId = ++pulseSeq;
          set((s) => ({
            pulsingEdges: {
              ...s.pulsingEdges,
              [event.edgeId]: { pulseId, mode: event.mode, tokens: event.tokens, startedAt: now },
            },
          }));
          setTimeout(() => {
            set((s) => {
              if (s.pulsingEdges[event.edgeId]?.pulseId !== pulseId) return s;
              const next = { ...s.pulsingEdges };
              delete next[event.edgeId];
              return { pulsingEdges: next };
            });
          }, 1200);
          break;
        }

        case 'node.stream': {
          pendingStreamDeltas.push({
            observed: ++detailOrder,
            canvasLease: canvasOwner && displayFor(event) ? get().canvasLease : null,
            nodeId: event.nodeId,
            runId: event.runId,
            kind: event.kind,
            delta: event.delta,
            timestamp: now,
          });
          if (streamRafId === null) {
            streamRafId = requestAnimationFrame(flushStreamDeltas);
          }
          break;
        }

        case 'tool.call': {
          observeNodeChange(event.nodeId, event.runId);
          set((state) => {
            const graph = displayFor(event);
            if (!graph && !canvasOwner) return state;
            const nodes = (graph?.nodes ?? []).map((n) =>
              n.id === event.nodeId
                ? {
                    ...n,
                    activeTools: [
                      ...n.activeTools.filter((t) => t.callId !== event.callId),
                      {
                        callId: event.callId,
                        tool: event.tool,
                        argsSummary: event.argsSummary,
                        startedAt: event.timestamp,
                      },
                    ],
                  }
                : n,
            );
            const runs = { ...state.runs };
            if (event.runId && runs[event.runId]) {
              const run = runs[event.runId]!;
              if (!run.steps.some((s) => s.kind === 'tool' && s.callId === event.callId)) {
                runs[event.runId] = {
                  ...run,
                  steps: [
                    ...run.steps,
                    {
                      id: `step_${event.callId}`,
                      kind: 'tool',
                      callId: event.callId,
                      tool: event.tool,
                      argsSummary: event.argsSummary,
                      status: 'running',
                      timestamp: event.timestamp,
                    },
                  ],
                };
              }
            }
            return { ...(graph ? { graph: { ...graph, nodes } } : {}), runs };
          });
          break;
        }

        case 'tool.result': {
          observeNodeChange(event.nodeId, event.runId);
          set((state) => {
            const graph = displayFor(event);
            if (!graph && !canvasOwner) return state;
            const nodes = (graph?.nodes ?? []).map((n) => {
              if (n.id !== event.nodeId) return n;
              const active = n.activeTools.find((t) => t.callId === event.callId);
              return {
                ...n,
                activeTools: n.activeTools.filter((t) => t.callId !== event.callId),
                completedTools: [
                  ...n.completedTools,
                  {
                    callId: event.callId,
                    tool: active?.tool ?? 'tool',
                    argsSummary: active?.argsSummary ?? '',
                    ok: event.ok,
                    durationMs: event.durationMs,
                    preview: event.preview,
                  },
                ],
              };
            });
            const runs = { ...state.runs };
            if (event.runId && runs[event.runId]) {
              const run = runs[event.runId]!;
              runs[event.runId] = {
                ...run,
                steps: run.steps.map((s) =>
                  s.kind === 'tool' && s.callId === event.callId
                    ? { ...s, status: event.ok ? 'ok' : 'error', durationMs: event.durationMs, preview: event.preview }
                    : s,
                ),
              };
            }
            return { ...(graph ? { graph: { ...graph, nodes } } : {}), runs };
          });
          break;
        }

        case 'artifact.ready': {
          observeNodeChange(event.nodeId, event.runId);
          set((state) => {
            const graph = displayFor(event);
            if (!graph && !canvasOwner) return state;
            const nodes = (graph?.nodes ?? []).map((n) =>
              n.id === event.nodeId ? { ...n, artifact: event.artifact } : n,
            );
            const runs = { ...state.runs };
            if (event.runId && runs[event.runId]) {
              runs[event.runId] = { ...runs[event.runId]!, artifact: event.artifact, output: event.summary };
            }
            return { ...(graph ? { graph: { ...graph, nodes, updatedAt: now } } : {}), runs };
          });
          break;
        }

        case 'terminal.output': {
          if (canvasOwner && !displayFor(event)) break;
          observeNodeChange(event.nodeId);
          set((state) => {
            if (!state.graph) return state;
            const nodes = state.graph.nodes.map((n) => {
              if (n.id !== event.nodeId) return n;
              const prev = n.toolSnapshot ?? {
                status: 'running' as const,
                ports: [],
                logTail: [],
                consoleErrors: [],
                networkErrors: [],
              };
              const appended = event.chunk
                .replace(/\r\n/g, '\n')
                .split('\n')
                .filter((l) => l.length > 0);
              const nextTail = [...prev.logTail, ...appended].slice(-80);
              return {
                ...n,
                status:
                  event.status === 'error'
                    ? ('failed' as const)
                    : event.status === 'running'
                      ? ('running' as const)
                      : event.status === 'ok'
                        ? ('completed' as const)
                        : n.status,
                toolSnapshot: {
                  ...prev,
                  sessionId: event.sessionId,
                  status: event.status ?? prev.status,
                  exitCode: event.exitCode ?? prev.exitCode,
                  ports: event.ports ?? prev.ports,
                  logTail: nextTail,
                  updatedAt: event.timestamp,
                },
              };
            });
            return { graph: { ...state.graph, nodes } };
          });
          break;
        }

        case 'guard.ask': {
          if (canvasOwner && !displayFor(event)) break;
          observeNodeChange(event.nodeId);
          set((state) => {
            if (!state.graph) return state;
            const nodes = state.graph.nodes.map((n) =>
              n.id === event.nodeId
                ? {
                    ...n,
                    status: 'waiting_guard' as const,
                    guardRequest: {
                      requestId: event.requestId, action: event.action, reason: event.reason, requestedAt: event.timestamp,
                    },
                  }
                : n,
            );
            return { graph: { ...state.graph, nodes, updatedAt: now }, lastActiveNodeId: event.nodeId };
          });
          break;
        }
      }
    },
  };
});
