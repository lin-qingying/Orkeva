import { create } from 'zustand';
import { ChatActivitySchema, equalChatAttachments } from '@orkeva/shared';
import type {
  ChatActivity,
  ChatMessage,
  ChatToolStep,
  EdgePayloadMode,
  Graph,
  GraphEdge,
  GraphNode,
  NodeType,
  Position,
  Project,
  Run,
  TaskSummary,
  WsServerEvent,
} from '@orkeva/shared';
import { retainedBoxMoveSelection, type BoxMoveSelection } from '../features/canvas/box-move-selection';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../features/canvas/canvas-task-visit';
import { createDragPositionNotice } from '../features/canvas/drag-position-notice';
import { computeElkLayout } from '../features/canvas/layout';
import {
  createLayoutPositionWrites, currentExplicitAutoLayout, currentExplicitAutoLayoutFit,
  explicitAutoLayoutBusy, remainingLayoutPositions, sameLayoutPosition,
  type AutoLayoutOperation, type AutoLayoutFit, type LayoutPositions,
} from '../features/canvas/explicit-auto-layout';
import { reconcileArtifactGraphNode } from '../features/canvas/nodes/artifact-save-acknowledgement';
import { reconcileDecisionGraphNode } from '../features/canvas/nodes/canvas-decision-choice';
import { exactReviewForInspection, type ReviewInputInspection } from '../features/inspector/review-input-inspection-scope';
import { apiClient, ApiRequestError, CanvasEdgeGraphChanged, LockedReviewEdgeConflict } from '../services/api-client';
import { wsClient } from '../services/ws-client';
import { useTaskStore } from './taskStore';
import { useProjectStore } from './projectStore';
import { sameProjectRecord } from './project-update-acknowledgement';
import { currentTaskMetadata, projectReceiptFor, projectRecordKey, type ActiveProjectReadStatus } from './active-task-project';
import { useSettingsStore } from './settingsStore';
import { sameTaskRecord, type TaskIdentity } from './task-update-acknowledgement';
import { useLayoutStore, type MainRoute } from './layoutStore';
import { isChatTaskInstanceConflicted } from '../features/chat/chat-task-instance-conflict';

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
  edgeHistoryMode?: 'fixed-review' | 'unlocked-only';
}

interface PendingStreamDelta {
  nodeId: string;
  runId?: string;
  kind: 'thinking' | 'text';
  delta: string;
  timestamp: number;
  observed: number;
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
  chatTurnId?: string;
}

interface GraphWorkspaceState {
  activeTaskId: string | null;
  activeTask: TaskSummary | null;
  activeProject: Project | null;
  activeProjectReadStatus: ActiveProjectReadStatus;
  activeProjectVersion: number;
  retryActiveProject: () => void;
  messages: ChatMessage[];
  chatRevision: number;
  /** Live streaming assistant replies (text + thinking + inline toolSteps) keyed by messageId */
  streamingMessages: Record<string, StreamingChatDraft>;
  chatActivity: ChatActivity | null;
  chatActivityStatus: 'unknown' | 'loading' | 'ready' | 'error';
  syncChatActivity: () => Promise<void>;
  /** Allows user to open visual canvas manually even before any nodes exist */
  forceCanvasTaskId: string | null;
  graph: Graph | null;
  runs: Record<string, Run>;
  wsConnected: boolean;
  loadingTask: boolean;
  taskReadStatus: 'idle' | 'loading' | 'ready' | 'error';
  taskRefreshStatus: 'idle' | 'loading' | 'retrying' | 'error';
  sendingMessage: boolean;
  planningPendingTaskId: string | null;

  // Selection & Inspector
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  boxMoveSelection: BoxMoveSelection | null;
  inspectorTab: InspectorTab;
  reviewInputInspection: ReviewInputInspection | null;

  // Layout & Camera
  layoutPositions: Record<string, Position>;
  userPositions: Record<string, Position>;
  explicitAutoLayout: AutoLayoutOperation | null;
  explicitAutoLayoutFit: AutoLayoutFit | null;
  followActive: boolean;
  lastActiveNodeId: string | null;

  // Undo / Redo history for interactive canvas mutations
  undoStack: CanvasUndoEntry[];
  redoStack: CanvasUndoEntry[];
  nodeComposerRequest: NodeComposerRequest | null;
  activeToolWorkbenchNodeId: string | null;
  toolWorkbenchOpening: number;

  // Ephemeral visual animations
  pulsingEdges: Record<string, EdgePulseVisual>;
  staleEdges: Record<string, number>;
  shakingNodes: Record<string, number>;

  // Actions
  setWsConnected: (connected: boolean) => void;
  openTask: (taskId: string, createdAt?: TaskSummary['createdAt']) => Promise<void>;
  /** Selection is idempotent for this exact task visit; openTask explicitly reloads. */
  activateTask: (task: TaskIdentity) => Promise<void>;
  /** Automatic startup is authorized for one exact saved record, never its replacement. */
  resumeTask: (task: TaskSummary) => Promise<void>;
  syncActiveTaskSilently: () => Promise<Graph | null | undefined>;
  retryTaskRead: (taskId: string, visit: number) => void;
  clearActiveTask: () => void;
  applyEvent: (event: WsServerEvent) => void;
  /** Publish confirmed, narrowly reconciled node fields without reopening the graph or resurrecting a node. */
  reconcileCanvasNodeAcknowledgement: (
    origin: CanvasTaskVisit, nodeId: string, reconcile: (node: GraphNode) => GraphNode | null,
  ) => boolean;
  reconcileCanvasEdgeAcknowledgement: (origin: CanvasTaskVisit, edgeId: string, reconcile: (edge: GraphEdge) => GraphEdge | null) => boolean;
  selectNode: (nodeId: string | null) => void;
  selectEdge: (edgeId: string | null) => void;
  beginBoxMoveSelection: () => BoxMoveSelection | null;
  finishBoxMoveSelection: (opening: BoxMoveSelection, nodeIds: readonly string[]) => void;
  clearBoxMoveSelection: () => void;
  setInspectorTab: (tab: InspectorTab) => void;
  getTaskVisit: () => number;
  inspectReviewInput: (request: ReviewInputInspection) => boolean;
  consumeReviewInputInspection: (request: ReviewInputInspection) => void;
  setFollowActive: (enabled: boolean) => void;
  setNodeUserPosition: (nodeId: string, pos: Position, dragging?: boolean) => void;
  flushPersistedPositions: () => void;
  runAutoLayout: (resetUserPositions?: boolean) => Promise<void>;
  canRunExplicitAutoLayout: () => boolean;
  runExplicitAutoLayout: () => Promise<void>;
  retryExplicitAutoLayoutSave: () => Promise<void>;
  consumeExplicitAutoLayoutFit: (fit: AutoLayoutFit) => boolean;
  cancelExplicitAutoLayoutFit: () => void;
  setSendingMessage: (sending: boolean) => void;
  setPlanningPending: (taskId: string | null) => void;
  replaceMessages: (messages: ChatMessage[], revision?: number) => void;
  syncChatHistory: () => Promise<void>;
  setForceCanvasTask: (taskId: string | null) => void;
  /** Async producers supply the visit captured before their request. */
  pushUndoEntry: (entry: CanvasUndoEntry, origin?: CanvasTaskVisit) => void;
  canMoveCanvasHistory: (action: 'undo' | 'redo') => boolean;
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

export const useGraphStore = create<GraphWorkspaceState>((set, get, store) => {
  const watchDragSave = createDragPositionNotice(get, store.subscribe);
  type DragScope = { graphId: string; graphCreatedAt: number; visit: number };
  const movingNodes = new Map<string, DragScope | undefined>();
  const dirtyDragScopes = new Map<string, DragScope>();
  let taskVisit = 0;
  let loadedVisit = -1;
  let coldDetailVisit = -1;
  let refreshRead = 0;
  let openingCreatedAt: TaskSummary['createdAt'] | undefined;
  let openingSummary: TaskSummary | null = null;
  let metadataRevision = 0;
  let projectEpoch = 0;
  let projectFlight: object | null = null;
  const retiredProjects = new Set<string>();
  const findTaskSummary = (taskId: string) => {
    const state = useTaskStore.getState();
    return state.tasks.find(task => task.id === taskId) ?? state.archivedTasks.find(task => task.id === taskId);
  };
  const resetProjectBinding = () => {
    projectEpoch++;
    projectFlight = null;
    return { activeProject: null, activeProjectReadStatus: 'idle' as const, activeProjectVersion: projectEpoch };
  };
  function taskProjectState(task: TaskSummary, receipt?: Project | null, openingProjects?: readonly Project[]) {
    const state = get();
    const bindingChanged = !state.activeTask || !sameTaskRecord(state.activeTask, task) ||
      state.activeTask.projectId !== task.projectId;
    if (bindingChanged) { projectEpoch++; projectFlight = null; }
    if (!task.projectId) return { activeProject: null, activeProjectReadStatus: 'idle' as const, activeProjectVersion: projectEpoch };
    const projects = useProjectStore.getState();
    const cached = projects.projects.find(project => project.id === task.projectId);
    const opening = openingProjects?.find(project => project.id === task.projectId);
    const detail = projectReceiptFor(task, receipt);
    let project = cached;
    // Prefer the current registered record. A task detail can establish a
    // previously unknown record (or update an unchanged known record), but
    // cannot revive a removed project or outrank a replacement incarnation.
    if (detail && !retiredProjects.has(projectRecordKey(detail)) &&
        (!cached && !opening || cached && cached === opening && (detail.createdAt > cached.createdAt ||
          sameProjectRecord(cached, detail) && detail.updatedAt > cached.updatedAt))) {
      project = projects.acceptProjectRead(detail, opening) ?? cached;
    }
    if (project) {
      const previous = get().activeProject;
      if (!bindingChanged && previous && !sameProjectRecord(previous, project)) { projectEpoch++; projectFlight = null; }
      return { activeProject: project, activeProjectReadStatus: 'ready' as const, activeProjectVersion: projectEpoch };
    }
    const previousStatus = state.activeProjectReadStatus;
    return { activeProject: null,
      activeProjectReadStatus: bindingChanged || previousStatus === 'idle' || previousStatus === 'ready'
        ? 'loading' as const : previousStatus, activeProjectVersion: projectEpoch };
  }
  function ensureActiveProject(retry = false) {
    const state = get(), task = state.activeTask;
    if (!task?.projectId || state.activeTaskId !== task.id || state.loadingTask || projectFlight ||
      (retry ? !['error', 'missing'].includes(state.activeProjectReadStatus) : state.activeProjectReadStatus !== 'loading')) return;
    const projectId = task.projectId, visit = taskVisit, epoch = projectEpoch;
    const route = useLayoutStore.getState().route;
    if (route.kind !== 'task' || route.taskId !== task.id) return;
    const flight = {};
    projectFlight = flight;
    if (retry) set({ activeProject: null, activeProjectReadStatus: 'loading' });
    const owns = () => {
      const current = get(), liveRoute = useLayoutStore.getState().route;
      return projectFlight === flight && projectEpoch === epoch && taskVisit === visit &&
        liveRoute.kind === 'task' && liveRoute.taskId === task.id && !!current.activeTask &&
        sameTaskRecord(current.activeTask, task) && current.activeTask.projectId === projectId;
    };
    void apiClient.getProject(projectId).then(result => {
      if (!owns()) return;
      const project = projectReceiptFor(task, result?.project);
      if (!project) throw new Error('Project identity was not confirmed');
      // An exact, fresh narrow GET can establish a record after an absent row.
      retiredProjects.delete(projectRecordKey(project));
      const accepted = useProjectStore.getState().acceptProjectRead(project, undefined);
      // Inserting a confirmed project synchronously notifies the collection
      // subscriber below, which may already retire this read and publish it.
      if (!owns() || !accepted) return;
      set({ activeProject: accepted, activeProjectReadStatus: 'ready' });
    }).catch(error => {
      if (owns()) {
        projectFlight = null;
        set({ activeProject: null,
          activeProjectReadStatus: error instanceof ApiRequestError && error.status === 404 ? 'missing' : 'error' });
      }
    }).finally(() => { if (projectFlight === flight) projectFlight = null; });
  }
  useProjectStore.subscribe((state, previous) => {
    if (state.projects === previous.projects) return;
    const byId = new Map(state.projects.map(project => [project.id, project]));
    for (const old of previous.projects) {
      const replacement = byId.get(old.id);
      if (!replacement || !sameProjectRecord(old, replacement)) retiredProjects.add(projectRecordKey(old));
    }
    const current = get(), task = current.activeTask;
    if (!task?.projectId) return;
    const project = byId.get(task.projectId);
    if (project) {
      // A collection/detail acknowledgement is an independent proof. An
      // older narrow GET (even a later failure) no longer owns this binding.
      if (projectFlight || current.activeProject && !sameProjectRecord(current.activeProject, project)) {
        projectEpoch++; projectFlight = null;
      }
      set({ activeProject: project, activeProjectReadStatus: 'ready', activeProjectVersion: projectEpoch });
    } else if (previous.projects.some(item => item.id === task.projectId)) {
      // A confirmed collection removal retires the old settings/path target.
      projectEpoch++; projectFlight = null;
      set({ activeProject: null, activeProjectReadStatus: 'missing', activeProjectVersion: projectEpoch });
    }
  });

  let resumeOwner: { route: Extract<MainRoute, { kind: 'task' }>; task: TaskIdentity } | null = null;
  // Unlike deliberate navigation, an automatic open cannot adopt a replacement
  // between the list and detail reads, including a WS or reconnect receipt.
  const rejectChangedResume = (record: TaskSummary) => {
    const owner = resumeOwner;
    if (!owner) return false;
    if (!record.archived && sameTaskRecord(owner.task, record) &&
        useTaskStore.getState().tasks.some(task => !task.archived && sameTaskRecord(task, owner.task))) return false;
    get().clearActiveTask();
    useLayoutStore.getState().setRoute({ kind: 'new_task', projectId: null });
    return true;
  };
  // The same API ID may be observed with a later creation identity. Once
  // superseded, pre-incarnation socket payloads are never new-task events.
  const replacementFloors = new Map<string, number>();
  let replacementLoadingVisit: number | undefined;
  let replacementNeedsRefresh = false;
  let detailOrder = 0;
  let activityObservation = 0;
  const retiredActivityEpochs = new Set<string>();
  const checkedUnscopedStreams = new Set<string>();
  let activityRead: { visit: number; promise: Promise<void> } | null = null;
  const resetChatActivity = () => {
    activityObservation++;
    retiredActivityEpochs.clear(); checkedUnscopedStreams.clear();
    activityRead = null;
    return { chatActivity: null, chatActivityStatus: 'unknown' as const };
  };
  const acceptChatActivity = (raw: unknown, observedAtRead?: number): boolean => {
    const parsed = ChatActivitySchema.safeParse(raw);
    if (!parsed.success) return false;
    const next = parsed.data, state = get(), previous = state.chatActivity;
    const createdAt = state.activeTask?.createdAt ?? openingCreatedAt;
    if (next.taskId !== state.activeTaskId || createdAt === undefined || next.taskCreatedAt !== createdAt ||
        retiredActivityEpochs.has(next.epoch)) return false;
    if (previous) {
      if (previous.epoch === next.epoch) {
        if (previous.revision > next.revision) return false;
        if (previous.revision === next.revision) {
          if (previous.turn?.chatTurnId !== next.turn?.chatTurnId || previous.turn?.phase !== next.turn?.phase ||
              previous.endedTurnId !== next.endedTurnId) return false;
          if (next.turn === null && Object.keys(state.streamingMessages).length) set({ chatActivityStatus: 'ready', streamingMessages: {} });
          else if (state.chatActivityStatus !== 'ready') set({ chatActivityStatus: 'ready' });
          return true;
        }
      } else {
        if (observedAtRead !== undefined && activityObservation !== observedAtRead) return false;
        retiredActivityEpochs.add(previous.epoch);
      }
    }
    activityObservation++;
    const drafts = next.turn === null ? {} : Object.fromEntries(Object.entries(state.streamingMessages).filter(([, draft]) =>
      !draft.chatTurnId || draft.chatTurnId === next.turn?.chatTurnId));
    set({ chatActivity: next, chatActivityStatus: 'ready', streamingMessages: drafts });
    return true;
  };

  const historyOrigins = new WeakMap<CanvasUndoEntry, CanvasTaskVisit>();
  let pendingHistory: { origin: CanvasTaskVisit } | null = null;
  const historyEntryIsCurrent = (entry: CanvasUndoEntry, state: GraphWorkspaceState) => {
    const origin = historyOrigins.get(entry);
    return origin !== undefined && isCurrentCanvasTaskVisit(origin, state);
  };
  const historyIsPending = (state: GraphWorkspaceState) =>
    pendingHistory !== null && isCurrentCanvasTaskVisit(pendingHistory.origin, state);
  const moveCanvasHistory = async (action: 'undo' | 'redo') => {
    const current = get();
    const origin = captureCanvasTaskVisit(current);
    if (!origin || historyIsPending(current)) return null;
    const from = action === 'undo' ? 'undoStack' : 'redoStack';
    const to = action === 'undo' ? 'redoStack' : 'undoStack';
    const currentEntries = (entries: CanvasUndoEntry[]) => entries.filter(entry => historyEntryIsCurrent(entry, current));
    const undoStack = currentEntries(current.undoStack);
    const redoStack = currentEntries(current.redoStack);
    if (undoStack.length !== current.undoStack.length || redoStack.length !== current.redoStack.length) {
      set({ undoStack, redoStack });
    }
    const entry = (action === 'undo' ? undoStack : redoStack).at(-1);
    const before = get();
    if (!entry || !isCurrentCanvasTaskVisit(origin, before) || before[from].at(-1) !== entry ||
        historyIsPending(before)) return null;

    // While a mutation runs, don't start another Undo/Redo from the same stack.
    // A different live visit is not blocked by an old unresolved promise.
    const running = { origin };
    pendingHistory = running;
    const discard = () => set(state =>
      isCurrentCanvasTaskVisit(origin, state) && state[from].includes(entry)
        ? { [from]: state[from].filter(item => item !== entry) }
        : state
    );
    try {
      await entry[action]();
      let committed = false;
      set(state => {
        if (!isCurrentCanvasTaskVisit(origin, state)) return state;
        if (state[from].at(-1) !== entry) {
          // A newer mutation started a new branch. Retire only the old result
          // from its original side, without disturbing the newer history.
          return state[from].includes(entry) ? { [from]: state[from].filter(item => item !== entry) } : state;
        }
        committed = true;
        return { [from]: state[from].slice(0, -1), [to]: [...state[to].slice(-29), entry] };
      });
      return committed && isCurrentCanvasTaskVisit(origin, get()) ? entry.label : null;
    } catch (error) {
      if (entry.edgeHistoryMode && (error instanceof LockedReviewEdgeConflict || error instanceof CanvasEdgeGraphChanged)) discard();
      if (!isCurrentCanvasTaskVisit(origin, get())) return null;
      throw error;
    } finally {
      if (pendingHistory === running) pendingHistory = null;
    }
  };
  // Local ordering for an already loaded workspace, not service timestamps.
  const latest = { graph: 0, runs: 0, drafts: 0 };
  const observeNodeChange = (nodeId: string, runId?: string, run?: Run) => {
    const { graph, runs } = get();
    if (!graph) return;
    if (graph.nodes.some(node => node.id === nodeId)) latest.graph = ++detailOrder;
    if (run || (runId && runs[runId])) latest.runs = ++detailOrder;
  };

  const flushStreamDeltas = () => {
    streamRafId = null;
    if (pendingStreamDeltas.length === 0) return;
    const batch = pendingStreamDeltas;
    pendingStreamDeltas = [];

    set((state) => {
      if (!state.graph) return state;
      const nodeMap = new Map(state.graph.nodes.map((n) => [n.id, n]));
      const runs = { ...state.runs };
      let changed = false;

      for (const item of batch) {
        const prevNode = nodeMap.get(item.nodeId);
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
        graph: { ...state.graph, nodes: Array.from(nodeMap.values()) },
        runs,
      };
    });
  };

  const positionWrites = createLayoutPositionWrites<{ ok: boolean }>();
  const graphWriteKey = (taskId: string, graph: Graph | null) => JSON.stringify([taskId, graph?.id, graph?.createdAt]);
  const onTaskRoute = (taskId: string) => {
    const route = useLayoutStore.getState().route;
    return route.kind === 'task' && route.taskId === taskId;
  };
  const ownsExplicit = (operation: AutoLayoutOperation) => {
    const state = get();
    return state.explicitAutoLayout?.id === operation.id && isCurrentCanvasTaskVisit(operation.origin, state) &&
      onTaskRoute(operation.origin.taskId);
  };
  const batchFor = (positions: LayoutPositions) => Object.entries(positions).map(([nodeId, pos]) => ({
    nodeId, x: pos.x, y: pos.y, userPositioned: false,
  }));
  const sameLayoutBasis = (before: GraphWorkspaceState, after: GraphWorkspaceState) => {
    const original = before.graph, current = after.graph;
    if (!original || !current || original.nodes.length !== current.nodes.length || original.edges.length !== current.edges.length) return false;
    const nodes = new Map(current.nodes.map(node => [node.id, node]));
    const edges = new Map(current.edges.map(edge => [edge.id, edge]));
    return original.nodes.every(node => {
      const next = nodes.get(node.id);
      return next?.type === node.type &&
        sameLayoutPosition(before.layoutPositions[node.id] ?? node.position, after.layoutPositions[node.id] ?? next.position);
    }) && original.edges.every(edge => {
      const next = edges.get(edge.id);
      return next?.source === edge.source && next.target === edge.target;
    });
  };
  const calculateLayout = async (resetUserPositions: boolean, sequence: number) => {
    const start = get();
    if (!start.graph || !start.graph.nodes.length) return;
    const origin = captureCanvasTaskVisit(start);
    const positions = await computeElkLayout(start.graph.nodes, start.graph.edges,
      resetUserPositions ? {} : start.userPositions, !resetUserPositions,
      useSettingsStore.getState().settings?.canvas.layoutSpacing ?? 'normal');
    const latest = get();
    if (layoutSeq !== sequence || !origin || !isCurrentCanvasTaskVisit(origin, latest)) return;
    const userPositions = resetUserPositions ? {} : latest.userPositions;
    return { origin, positions, userPositions, layoutPositions: resetUserPositions ? positions : { ...positions, ...userPositions } };
  };
  const persistExplicit = async (operation: AutoLayoutOperation) => {
    if (!operation.positions || !ownsExplicit(operation)) return;
    const origin = operation.origin;
    try {
      const receipt = await positionWrites(graphWriteKey(origin.taskId, get().graph), true, async () => {
        // A queued reset can only save still-owned positions. A subsequent
        // drag supersedes its own nodes and writes after this barrier.
        if (!ownsExplicit(operation)) return;
        const batch = batchFor(remainingLayoutPositions(origin, operation.positions!, get()));
        if (!batch.length) return { ok: true };
        return apiClient.updateNodePositions(origin.taskId, batch);
      });
      if (!ownsExplicit(operation)) return;
      if (receipt?.ok === true) set({ explicitAutoLayout: null });
      else set({ explicitAutoLayout: { ...operation, phase: 'save-error', retrying: false } });
    } catch {
      if (ownsExplicit(operation)) set({ explicitAutoLayout: { ...operation, phase: 'save-error', retrying: false } });
    }
  };

  // A route can leave and return before an async layout settles without
  // changing the store's loaded graph. Retire this user operation on the
  // actual departure; selecting the same current task is not a departure.
  useLayoutStore.subscribe((state, previous) => {
    if (state.route === previous.route) return;
    if (state.route !== resumeOwner?.route) resumeOwner = null;
    const operation = get().explicitAutoLayout;
    const fit = get().explicitAutoLayoutFit;
    const origin = operation?.origin ?? fit?.origin;
    if (!origin || state.route.kind === 'task' && state.route.taskId === origin.taskId) return;
    if (operation?.phase === 'arranging') layoutSeq++;
    set({ explicitAutoLayout: null, explicitAutoLayoutFit: null });
  });

  const schedulePositionPersist = (nodeId: string) => {
    dirtyNodePosIds.add(nodeId);
    if (persistPosTimer) clearTimeout(persistPosTimer);
    persistPosTimer = setTimeout(() => {
      get().flushPersistedPositions();
    }, 450);
  };

  return {
    activeTaskId: null,
    activeTask: null,
    activeProject: null,
    activeProjectReadStatus: 'idle',
    activeProjectVersion: 0,
    retryActiveProject: () => ensureActiveProject(true),
    messages: [],
    chatRevision: -1,
    streamingMessages: {},
    chatActivity: null,
    chatActivityStatus: 'unknown',
    forceCanvasTaskId: null,
    graph: null,
    runs: {},
    wsConnected: false,
    loadingTask: false,
    taskReadStatus: 'idle',
    taskRefreshStatus: 'idle',
    sendingMessage: false,
    planningPendingTaskId: null,

    selectedNodeId: null,
    selectedEdgeId: null,
    boxMoveSelection: null,
    inspectorTab: 'context',
    reviewInputInspection: null,

    layoutPositions: {},
    userPositions: {},
    explicitAutoLayout: null,
    explicitAutoLayoutFit: null,
    followActive: true,
    lastActiveNodeId: null,

    undoStack: [],
    redoStack: [],
    nodeComposerRequest: null,
    activeToolWorkbenchNodeId: null,
    toolWorkbenchOpening: 0,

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
      const { activeTaskId: taskId, activeTask, loadingTask } = get();
      const visit = taskVisit;
      if (!taskId || loadingTask || isChatTaskInstanceConflicted(activeTask)) return;
      try {
        const { messages, revision } = await apiClient.getChatHistory(taskId);
        const current = get();
        if (current.activeTaskId === taskId && current.activeTask?.createdAt === activeTask?.createdAt &&
            taskVisit === visit && !current.loadingTask && !isChatTaskInstanceConflicted(current.activeTask)) current.replaceMessages(messages, revision);
      } catch {
        // The next event or task details reload after reconnect can catch up.
      }
    },
    syncChatActivity: () => {
      const { activeTaskId: taskId, activeTask, loadingTask } = get();
      const visit = taskVisit;
      if (!taskId || !activeTask || loadingTask || isChatTaskInstanceConflicted(activeTask)) return Promise.resolve();
      if (activityRead?.visit === visit) return activityRead.promise;
      const observed = activityObservation;
      set({ chatActivityStatus: 'loading' });
      const owns = () => taskVisit === visit && get().activeTaskId === taskId &&
        get().activeTask?.createdAt === activeTask.createdAt && !get().loadingTask && !isChatTaskInstanceConflicted(get().activeTask);
      let promise!: Promise<void>;
      promise = (async () => {
        try {
          const response = await apiClient.getChatActivity(taskId) as { chatActivity?: unknown } | null;
          if (owns() && !acceptChatActivity(response?.chatActivity, observed) && activityObservation === observed) {
            set({ chatActivityStatus: 'error' });
          }
        } catch {
          if (owns() && activityObservation === observed) set({ chatActivityStatus: 'error' });
        } finally { if (activityRead?.promise === promise) activityRead = null; }
      })();
      activityRead = { visit, promise };
      return promise;
    },
    setForceCanvasTask: (forceCanvasTaskId) => set({ forceCanvasTaskId }),
    openNodeComposer: (nodeComposerRequest) => set({ nodeComposerRequest }),
    closeNodeComposer: () => set({ nodeComposerRequest: null }),
    openToolWorkbench: (activeToolWorkbenchNodeId) => set(state =>
      state.activeToolWorkbenchNodeId === activeToolWorkbenchNodeId ? state : {
        activeToolWorkbenchNodeId, toolWorkbenchOpening: state.toolWorkbenchOpening + 1,
      }),
    closeToolWorkbench: () => set({ activeToolWorkbenchNodeId: null }),

    pushUndoEntry: (entry, expectedOrigin) => {
      const origin = expectedOrigin ?? captureCanvasTaskVisit(get());
      if (!origin) return;
      // Each placement is a distinct stack slot, even if a caller reuses a definition.
      const stamped = { ...entry };
      set(state => {
        if (!isCurrentCanvasTaskVisit(origin, state)) return state;
        historyOrigins.set(stamped, { ...origin });
        return { undoStack: [...state.undoStack.slice(-29), stamped], redoStack: [] };
      });
    },

    canMoveCanvasHistory: (action) => {
      const state = get();
      return !historyIsPending(state) &&
        state[action === 'undo' ? 'undoStack' : 'redoStack'].some(entry => historyEntryIsCurrent(entry, state));
    },
    undoCanvas: () => moveCanvasHistory('undo'),
    redoCanvas: () => moveCanvasHistory('redo'),

    clearActiveTask: () => {
      resumeOwner = null;
      taskVisit++;
      openingCreatedAt = undefined;
      replacementLoadingVisit = undefined;
      replacementNeedsRefresh = false;
      replacementFloors.clear();
      // Persist any pending dragged node positions before leaving the task
      get().flushPersistedPositions();
      if (streamRafId !== null) {
        cancelAnimationFrame(streamRafId);
        streamRafId = null;
      }
      layoutSeq++;
      wsClient.subscribeTask(null);
      pendingStreamDeltas = [];
      dirtyNodePosIds.clear();
      movingNodes.clear();
      dirtyDragScopes.clear();
      set({
        activeTaskId: null,
        activeTask: null,
        ...resetProjectBinding(),
        messages: [],
        chatRevision: -1,
        streamingMessages: {},
        ...resetChatActivity(),
        loadingTask: false,
        taskReadStatus: 'idle',
        taskRefreshStatus: 'idle',
        sendingMessage: false,
        graph: null,
        runs: {},
        selectedNodeId: null,
        selectedEdgeId: null,
        boxMoveSelection: null,
        reviewInputInspection: null,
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

    resumeTask: async (task) => {
      if (task.archived || useLayoutStore.getState().route.kind !== 'new_task') return;
      const route = { kind: 'task', taskId: task.id } as const;
      resumeOwner = { route, task };
      useLayoutStore.getState().setRoute(route);
      if (useLayoutStore.getState().route === route) await get().openTask(task.id, task.createdAt);
    },

    activateTask: async (task) => {
      const state = get();
      if (state.activeTaskId === task.id &&
          ((state.loadingTask && openingCreatedAt === task.createdAt) ||
           (!state.loadingTask && loadedVisit === taskVisit && state.activeTask?.createdAt === task.createdAt))) return;
      await state.openTask(task.id, task.createdAt);
    },

    openTask: async (taskId, createdAt) => {
      const before = get();
      const priorIdentity = before.activeTaskId === taskId ? before.activeTask?.createdAt ?? openingCreatedAt : undefined;
      const replaced = priorIdentity !== undefined && createdAt !== undefined && createdAt > priorIdentity;
      if (replaced) replacementFloors.set(taskId, createdAt!);
      openingCreatedAt = createdAt ?? priorIdentity;
      openingSummary = findTaskSummary(taskId) ?? null;
      const metadataAtRead = metadataRevision;
      const projectsAtRead = useProjectStore.getState().projects;
      const visit = ++taskVisit;
      replacementLoadingVisit = replaced || replacementFloors.has(taskId) ? visit : undefined;
      replacementNeedsRefresh = false;
      // Flush dragged node positions for the previous task before switching
      if (get().activeTaskId && get().activeTaskId !== taskId) {
        get().flushPersistedPositions();
      }
      if (streamRafId !== null) {
        cancelAnimationFrame(streamRafId);
        streamRafId = null;
      }
      layoutSeq++;
      wsClient.subscribeTask(taskId);
      pendingStreamDeltas = [];
      dirtyNodePosIds.clear();
      movingNodes.clear();
      dirtyDragScopes.clear();
      set({
        activeTaskId: taskId,
        activeTask: null,
        ...resetProjectBinding(),
        messages: [],
        chatRevision: -1,
        graph: null,
        runs: {},
        loadingTask: true,
        taskReadStatus: 'loading',
        taskRefreshStatus: 'idle',
        sendingMessage: false,
        ...(replaced ? { forceCanvasTaskId: null, planningPendingTaskId: null } : {}),
        selectedNodeId: null,
        selectedEdgeId: null,
        boxMoveSelection: null,
        reviewInputInspection: null,
        streamingMessages: {},
        ...resetChatActivity(),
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

      const observedActivity = activityObservation;
      try {
        const detail = await apiClient.getTaskDetail(taskId);
        // A task ID can be selected again before its old request settles.
        if (taskVisit !== visit || get().activeTaskId !== taskId) return;
        if (rejectChangedResume(detail.task)) return;
        const knownSummary = findTaskSummary(taskId);
        if (detail.task.id === taskId && knownSummary && knownSummary.createdAt > detail.task.createdAt) {
          void get().activateTask(knownSummary);
          return;
        }
        if (detail.task.id !== taskId || (detail.graph !== null && detail.graph.taskId !== taskId) ||
            (openingCreatedAt !== undefined && detail.task.createdAt < openingCreatedAt) ||
            (replacementFloors.get(taskId) ?? -Infinity) > detail.task.createdAt) {
          throw new Error('Task identity was not confirmed');
        }
        const receiptReplaced = openingCreatedAt !== undefined && detail.task.createdAt > openingCreatedAt;
        if (receiptReplaced) replacementFloors.set(taskId, detail.task.createdAt);
        openingCreatedAt = detail.task.createdAt;

        // Restore persisted user-dragged node positions from SQLite!
        const restoredUserPositions: Record<string, Position> = {};
        if (detail.graph) {
          for (const n of detail.graph.nodes) {
            if (n.userPositioned) {
              restoredUserPositions[n.id] = n.position;
            }
          }
        }

        const task = currentTaskMetadata(detail.task, [findTaskSummary(taskId), openingSummary, get().activeTask], metadataAtRead !== metadataRevision);
        loadedVisit = visit;
        resumeOwner = null;
        set({
          activeTask: task,
          ...taskProjectState(task, detail.project, projectsAtRead),
          ...(receiptReplaced ? { forceCanvasTaskId: null, planningPendingTaskId: null } : {}),
          ...((detail.chatRevision ?? -1) >= get().chatRevision
            ? { messages: detail.messages, chatRevision: detail.chatRevision ?? -1 }
            : {}),
          graph: detail.graph,
          runs: detail.runs,
          userPositions: restoredUserPositions,
          loadingTask: false,
          taskReadStatus: 'ready',
          taskRefreshStatus: 'idle',
        });
        acceptChatActivity(detail.chatActivity, observedActivity);
        ensureActiveProject();

        if (detail.graph && detail.graph.nodes.length > 0) {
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
        if (replacementLoadingVisit === visit) {
          replacementLoadingVisit = undefined;
          if (replacementNeedsRefresh) void get().syncActiveTaskSilently();
          replacementNeedsRefresh = false;
        }
      } catch {
        if (taskVisit === visit && get().activeTaskId === taskId) {
          replacementLoadingVisit = undefined;
          replacementNeedsRefresh = false;
          // A real, current reconnect receipt may have already hydrated the
          // cold visit. Otherwise a failed read is not an empty workspace.
          const confirmed = coldDetailVisit === visit && get().activeTask !== null;
          if (confirmed) { loadedVisit = visit; resumeOwner = null; }
          set({ loadingTask: false, taskReadStatus: confirmed ? 'ready' : 'error' });
          if (confirmed) ensureActiveProject();
        }
      }
    },

    retryTaskRead: (taskId, visit) => {
      const state = get();
      const route = useLayoutStore.getState().route;
      if (route.kind !== 'task' || route.taskId !== taskId || state.activeTaskId !== taskId || taskVisit !== visit) return;
      if (state.taskReadStatus === 'error' && !state.loadingTask) {
        void state.openTask(taskId, openingCreatedAt);
      } else if (state.taskReadStatus === 'ready' && state.taskRefreshStatus === 'error') {
        void state.syncActiveTaskSilently();
      }
    },

    syncActiveTaskSilently: async () => {
      const { activeTaskId: taskId, activeTask, loadingTask } = get();
      if (!taskId) return;
      // A reconnect after a failed cold read needs complete foreground
      // hydration (including the saved canvas layout), not partial patches.
      if (!loadingTask && get().taskReadStatus === 'error') {
        const openingVisit = taskVisit + 1;
        await get().openTask(taskId, openingCreatedAt);
        return taskVisit === openingVisit && get().activeTaskId === taskId && get().taskReadStatus === 'ready' ? get().graph : undefined;
      }
      // A cold open may only contain fragments. Leave its hydration and layout
      // behavior alone; domain-level preservation assumes a loaded workspace.
      const visit = taskVisit;
      const loaded = loadedVisit === visit && !loadingTask && activeTask?.id === taskId;
      const request = loaded ? ++detailOrder : 0;
      const refresh = ++refreshRead;
      const metadataAtRead = metadataRevision;
      const projectsAtRead = useProjectStore.getState().projects;
      const observedActivity = activityObservation;
      if (loaded) set({ taskRefreshStatus: get().taskRefreshStatus === 'error' || get().taskRefreshStatus === 'retrying'
        ? 'retrying' : 'loading' });
      try {
        const detail = await apiClient.getTaskDetail(taskId);
        const state = get();
        if (taskVisit !== visit || state.activeTaskId !== taskId) return;
        if (rejectChangedResume(detail.task)) return;
        if (detail.task.id !== taskId) throw new Error('Task identity was not confirmed');
        const knownSummary = findTaskSummary(taskId);
        if (knownSummary && knownSummary.createdAt > detail.task.createdAt) { void state.activateTask(knownSummary); return; }
        const known = state.activeTask?.createdAt ?? openingCreatedAt;
        if (known !== undefined && detail.task.createdAt !== known) {
          if (detail.task.createdAt > known) { void state.activateTask(detail.task); return; }
          throw new Error('Task identity was not confirmed');
        }
        if (replacementLoadingVisit === visit) return;
        if ((replacementFloors.get(taskId) ?? -Infinity) > detail.task.createdAt) throw new Error('Task identity was not confirmed');
        if (detail.graph !== null && detail.graph.taskId !== taskId) throw new Error('Task identity was not confirmed');
        if (!loaded) {
          coldDetailVisit = visit;
          openingCreatedAt ??= detail.task.createdAt;
        }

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
        const takeGraph = !hasQueuedGraph && take('graph');
        const topologyChanged = takeGraph && (
          (state.graph?.nodes.length ?? 0) !== (detail.graph?.nodes.length ?? 0) ||
          (state.graph?.edges.length ?? 0) !== (detail.graph?.edges.length ?? 0)
        );

        const task = currentTaskMetadata(detail.task, [findTaskSummary(taskId), openingSummary, state.activeTask], metadataAtRead !== metadataRevision);
        set({
          activeTask: task,
          ...taskProjectState(task, detail.project, projectsAtRead),
          ...((detail.chatRevision ?? -1) >= state.chatRevision
            ? { messages: detail.messages, chatRevision: detail.chatRevision ?? -1 }
            : {}),
          ...(takeGraph ? {
            graph: detail.graph,
            boxMoveSelection: retainedBoxMoveSelection(state.boxMoveSelection, taskId, detail.graph, visit),
          } : {}),
          ...(!hasQueuedRun && take('runs') ? { runs: detail.runs } : {}),
          ...(take('drafts') ? { streamingMessages: {} } : {}),
          ...(!state.loadingTask ? { taskReadStatus: 'ready' as const } : {}),
          ...(refresh === refreshRead ? { taskRefreshStatus: 'idle' as const } : {}),
        });

        acceptChatActivity(detail.chatActivity, observedActivity);
        ensureActiveProject();
        if (taskVisit !== visit || get().activeTaskId !== taskId) return;
        if (!get().loadingTask) loadedVisit = visit;
        if (topologyChanged && detail.graph && detail.graph.nodes.length > 0) {
          void get().runAutoLayout(false);
        }
        return detail.graph;
      } catch {
        const current = get();
        if (taskVisit !== visit || current.activeTaskId !== taskId || refresh !== refreshRead) return;
        if (current.taskReadStatus === 'ready') set({ taskRefreshStatus: 'error' });
        else if (!current.loadingTask) set({ taskReadStatus: 'error' });
      }
    },

    reconcileCanvasNodeAcknowledgement: (origin, nodeId, reconcile) => {
      let accepted = false;
      set(state => {
        if (!state.graph || !isCurrentCanvasTaskVisit(origin, state)) return state;
        const index = state.graph.nodes.findIndex(node => node.id === nodeId);
        const current = state.graph.nodes[index];
        if (!current) return state;
        const next = reconcile(current);
        if (!next || next.id !== nodeId) return state;
        accepted = true;
        if (next === current) return state;
        latest.graph = ++detailOrder;
        const nodes = state.graph.nodes.slice();
        nodes[index] = next;
        return { graph: { ...state.graph, nodes } };
      });
      return accepted;
    },

    reconcileCanvasEdgeAcknowledgement: (origin, edgeId, reconcile) => {
      let accepted = false;
      set(state => {
        if (!state.graph || !isCurrentCanvasTaskVisit(origin, state)) return state;
        const index = state.graph.edges.findIndex(edge => edge.id === edgeId);
        const current = state.graph.edges[index];
        if (!current) return state;
        const next = reconcile(current);
        if (!next || next.id !== edgeId) return state;
        accepted = true;
        if (next === current) return state;
        latest.graph = ++detailOrder;
        const edges = state.graph.edges.slice();
        edges[index] = next;
        return { graph: { ...state.graph, edges } };
      });
      return accepted;
    },

    selectNode: (nodeId) =>
      set((s) => ({
        selectedNodeId: nodeId,
        selectedEdgeId: nodeId ? null : s.selectedEdgeId,
        boxMoveSelection: null,
      })),

    selectEdge: (edgeId) =>
      set((s) => ({
        selectedEdgeId: edgeId,
        selectedNodeId: edgeId ? null : s.selectedNodeId,
        boxMoveSelection: edgeId ? null : s.boxMoveSelection,
      })),

    beginBoxMoveSelection: () => {
      const { activeTaskId, graph, loadingTask } = get();
      if (!activeTaskId || graph?.taskId !== activeTaskId || loadingTask) return null;
      const opening: BoxMoveSelection = {
        taskId: activeTaskId, graphId: graph.id, graphCreatedAt: graph.createdAt, visit: taskVisit, nodeIds: [],
      };
      set({ boxMoveSelection: opening, selectedNodeId: null, selectedEdgeId: null, reviewInputInspection: null });
      return opening;
    },
    finishBoxMoveSelection: (opening, nodeIds) => set((state) => {
      if (state.boxMoveSelection !== opening || state.loadingTask) return state;
      const ids = [...new Set(nodeIds)];
      return { boxMoveSelection: ids.length
        ? retainedBoxMoveSelection({ ...opening, nodeIds: ids }, state.activeTaskId, state.graph, taskVisit)
        : null };
    }),
    clearBoxMoveSelection: () => set((state) => state.boxMoveSelection ? { boxMoveSelection: null } : state),

    setInspectorTab: (inspectorTab) => set({ inspectorTab }),
    getTaskVisit: () => taskVisit,
    inspectReviewInput: (request) => {
      const state = get();
      if (state.loadingTask || !exactReviewForInspection(request, state.graph, state.activeTaskId, taskVisit)) return false;
      set({ selectedNodeId: request.nodeId, selectedEdgeId: null, boxMoveSelection: null, reviewInputInspection: request });
      return true;
    },
    consumeReviewInputInspection: (request) =>
      set((s) => s.reviewInputInspection === request ? { reviewInputInspection: null } : s),
    setFollowActive: (followActive) => set({ followActive }),

    setNodeUserPosition: (nodeId, pos, dragging) => {
      // An actual newer position change owns the canvas over an earlier
      // explicit reset, including its computation, retry and pending fit.
      const before = get();
      const operation = currentExplicitAutoLayout(before);
      const prior = before.layoutPositions[nodeId] ?? before.graph?.nodes.find(n => n.id === nodeId)?.position;
      if (!sameLayoutPosition(prior, pos) && (operation || currentExplicitAutoLayoutFit(before))) {
        if (operation?.phase === 'arranging') {
          layoutSeq++;
          set({ explicitAutoLayout: null, explicitAutoLayoutFit: null });
        } else {
          set({ explicitAutoLayoutFit: null });
        }
      }
      // React Flow also sends position changes for resize handles. Only track
      // the pointer-drag movement and its final position for this feedback.
      if (dragging === true || (dragging === false && movingNodes.has(nodeId))) {
        const state = get();
        const prior = state.layoutPositions[nodeId] ?? state.graph?.nodes.find((n) => n.id === nodeId)?.position;
        const moved = prior && state.graph && (prior.x !== pos.x || prior.y !== pos.y)
          ? { graphId: state.graph.id, graphCreatedAt: state.graph.createdAt, visit: taskVisit }
          : movingNodes.get(nodeId);
        // A paused gesture can flush before release. Its existing final write
        // still owns feedback for the movement, even at the same coordinates.
        if (moved) dirtyDragScopes.set(nodeId, moved);
        if (dragging === true) movingNodes.set(nodeId, moved);
        else movingNodes.delete(nodeId);
      } else dirtyDragScopes.delete(nodeId);
      set((s) => ({
        userPositions: { ...s.userPositions, [nodeId]: pos },
        layoutPositions: { ...s.layoutPositions, [nodeId]: pos },
      }));
      schedulePositionPersist(nodeId);
    },

    flushPersistedPositions: () => {
      if (persistPosTimer) {
        clearTimeout(persistPosTimer);
        persistPosTimer = null;
      }
      const { activeTaskId, userPositions, graph } = get();
      if (!activeTaskId || dirtyNodePosIds.size === 0) return;
      const batch: Array<{ nodeId: string; x: number; y: number; userPositioned: boolean }> = [];
      for (const nodeId of dirtyNodePosIds) {
        const pos = userPositions[nodeId];
        if (pos) {
          batch.push({ nodeId, x: pos.x, y: pos.y, userPositioned: true });
        }
      }
      const dragged = batch.filter(({ nodeId }) => {
        const scope = dirtyDragScopes.get(nodeId);
        // The existing debounce may write while a gesture is held. Its
        // existing final write owns feedback; never notify twice for one drag.
        return graph && scope?.visit === taskVisit && scope.graphId === graph.id &&
          scope.graphCreatedAt === graph.createdAt && movingNodes.get(nodeId) !== scope;
      });
      dirtyNodePosIds.clear();
      dirtyDragScopes.clear();
      if (batch.length > 0) {
        const finish = watchDragSave(activeTaskId, dragged);
        void positionWrites(graphWriteKey(activeTaskId, graph), false, () => {
          const latest = get();
          // A delayed ordinary write may not target a known replacement
          // graph that reused the same task ID.
          if (latest.activeTaskId === activeTaskId && latest.graph && graph &&
              (latest.graph.id !== graph.id || latest.graph.createdAt !== graph.createdAt)) return Promise.resolve(undefined);
          return apiClient.updateNodePositions(activeTaskId, batch);
        }).then(() => finish(false), (error) => finish(true, error));
      }
    },

    runAutoLayout: async (resetUserPositions = false) => {
      // Startup, topology and spacing layouts keep their legacy semantics:
      // no user transaction, progress, retry or camera movement.
      const state = get();
      if (!state.graph?.nodes.length) return;
      const explicit = currentExplicitAutoLayout(state);
      if (explicit?.phase === 'arranging') set({ explicitAutoLayout: null, explicitAutoLayoutFit: null });
      const result = await calculateLayout(resetUserPositions, ++layoutSeq);
      if (!result) return;
      set({ layoutPositions: result.layoutPositions, userPositions: result.userPositions });
      if (resetUserPositions) {
        const batch = batchFor(result.positions);
        const current = get();
        if (batch.length) void positionWrites(graphWriteKey(result.origin.taskId, current.graph), false, () =>
          isCurrentCanvasTaskVisit(result.origin, get())
            ? apiClient.updateNodePositions(result.origin.taskId, batch) : Promise.resolve(undefined)).catch(() => {});
      }
    },

    canRunExplicitAutoLayout: () => {
      const state = get();
      const origin = captureCanvasTaskVisit(state);
      return Boolean(origin && onTaskRoute(origin.taskId) && state.graph?.nodes.length &&
        !explicitAutoLayoutBusy(currentExplicitAutoLayout(state)));
    },
    runExplicitAutoLayout: async () => {
      if (!get().canRunExplicitAutoLayout()) return;
      const start = get();
      const origin = captureCanvasTaskVisit(start)!;
      const operation: AutoLayoutOperation = { origin, id: ++layoutSeq, phase: 'arranging', fitAllowed: true };
      set({ explicitAutoLayout: operation, explicitAutoLayoutFit: null });
      try {
        const result = await calculateLayout(true, operation.id);
        if (!ownsExplicit(operation)) return;
        if (!result || !sameLayoutBasis(start, get())) {
          set({ explicitAutoLayout: null });
          return;
        }
        if (get().graph!.nodes.some(node => {
          const position = result.positions[node.id];
          return !position || !Number.isFinite(position.x) || !Number.isFinite(position.y);
        }) || Object.keys(result.positions).length !== get().graph!.nodes.length) throw new Error('Incomplete arrangement');
        // The deliberate reset supersedes older debounced positions. Already
        // sent ordinary saves are ordered before this reset by positionWrites.
        if (persistPosTimer) { clearTimeout(persistPosTimer); persistPosTimer = null; }
        dirtyNodePosIds.clear();
        dirtyDragScopes.clear();
        const saving: AutoLayoutOperation = { ...get().explicitAutoLayout!, phase: 'saving', positions: result.positions };
        set({ layoutPositions: result.layoutPositions, userPositions: result.userPositions, explicitAutoLayout: saving,
          explicitAutoLayoutFit: saving.fitAllowed ? { origin, positions: result.positions } : null });
        await persistExplicit(saving);
      } catch {
        if (ownsExplicit(operation)) set({ explicitAutoLayout: { ...operation, phase: 'arrange-error' } });
      }
    },
    retryExplicitAutoLayoutSave: async () => {
      const operation = currentExplicitAutoLayout(get());
      if (operation?.phase !== 'save-error' || !onTaskRoute(operation.origin.taskId)) return;
      const saving: AutoLayoutOperation = { ...operation, phase: 'saving', retrying: true };
      set({ explicitAutoLayout: saving });
      await persistExplicit(saving);
    },
    consumeExplicitAutoLayoutFit: fit => {
      if (currentExplicitAutoLayoutFit(get()) !== fit || !onTaskRoute(fit.origin.taskId)) return false;
      set({ explicitAutoLayoutFit: null });
      return true;
    },
    cancelExplicitAutoLayoutFit: () => {
      const state = get();
      const operation = currentExplicitAutoLayout(state);
      if (operation?.fitAllowed && operation.phase === 'arranging') {
        set({ explicitAutoLayout: { ...operation, fitAllowed: false }, explicitAutoLayoutFit: null });
      } else if (state.explicitAutoLayoutFit) set({ explicitAutoLayoutFit: null });
    },

    applyEvent: (event) => {
      const now = Date.now();
      if (event.type === 'task.updated') {
        const current = get();
        if (current.activeTaskId !== event.task.id) return;
        if (resumeOwner && event.task.createdAt >= resumeOwner.task.createdAt && rejectChangedResume(event.task)) return;
        const known = current.activeTask?.createdAt ?? openingCreatedAt;
        if (known !== undefined && event.task.createdAt > known) {
          // A summary cannot hydrate a new task's graph/history. Synchronously
          // retire the old visit and reload the authoritative detail instead.
          void current.activateTask(event.task);
          return;
        }
        if (current.activeTask && current.activeTask.createdAt === event.task.createdAt &&
            current.activeTask.updatedAt <= event.task.updatedAt && current.activeTask !== event.task) {
          metadataRevision++;
          openingSummary = event.task;
          set({ activeTask: event.task, ...taskProjectState(event.task) });
          ensureActiveProject();
        } else if (current.loadingTask && (known === undefined || event.task.createdAt === known)) {
          openingCreatedAt = event.task.createdAt;
          if (!openingSummary || !sameTaskRecord(openingSummary, event.task) || event.task.updatedAt >= openingSummary.updatedAt) {
            metadataRevision++;
            openingSummary = event.task;
          }
        }
        return;
      }

      if (event.taskId !== get().activeTaskId || get().taskReadStatus === 'error' ||
          isChatTaskInstanceConflicted(get().activeTask)) return;
      const floor = replacementFloors.get(event.taskId);
      if (floor !== undefined && event.timestamp < floor) return;
      if (replacementLoadingVisit === taskVisit) {
        // Never stage unscoped graph/chat fragments into an unhydrated replacement.
        replacementNeedsRefresh = true;
        return;
      }

      switch (event.type) {
        case 'chat.activity': {
          if (event.chatActivity.taskId === event.taskId) acceptChatActivity(event.chatActivity);
          break;
        }
        case 'chat.delta': {
          const state = get();
          const createdAt = state.activeTask?.createdAt ?? openingCreatedAt;
          if (event.taskCreatedAt !== undefined && event.taskCreatedAt !== createdAt) return;
          if (event.chatActivity && event.taskId === event.chatActivity.taskId &&
              event.taskCreatedAt === event.chatActivity.taskCreatedAt &&
              event.chatTurnId === event.chatActivity.turn?.chatTurnId) acceptChatActivity(event.chatActivity);
          const confirmed = get().chatActivity;
          // A known obsolete or unscoped stream must not displace the active turn.
          if (confirmed?.turn && !event.chatTurnId) return;
          if (event.chatTurnId && confirmed && confirmed.turn?.chatTurnId !== event.chatTurnId &&
              (confirmed.turn !== null || confirmed.endedTurnId === event.chatTurnId)) return;
          // Old/unscoped deltas are preview data, not authority to abort. One
          // read-only confirmation per observed stream fills a missed activity.
          if (!event.done && !confirmed?.turn && !checkedUnscopedStreams.has(event.messageId) && !get().loadingTask) {
            checkedUnscopedStreams.add(event.messageId);
            void get().syncChatActivity();
          }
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
              ...(event.chatTurnId ? { chatTurnId: event.chatTurnId } : prev.chatTurnId ? { chatTurnId: prev.chatTurnId } : {}),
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
            const alreadyConfirmed = s.messages.find(m => m.id === event.message.id);
            if (revision !== undefined && revision !== current + 1) return { streamingMessages: nextStreaming };
            if (alreadyConfirmed) {
              // A revisionless but valid ordinary HTTP pair can already be
              // displayed. Its subsequent contiguous WS receipt establishes
              // the real revision, rather than appending a duplicate.
              if (alreadyConfirmed.taskId === event.message.taskId && alreadyConfirmed.role === event.message.role &&
                  alreadyConfirmed.content === event.message.content && equalChatAttachments(alreadyConfirmed.attachments, event.message.attachments)) {
                return { streamingMessages: nextStreaming, chatRevision: revision ?? s.chatRevision };
              }
              void get().syncChatHistory();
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
          if (event.reset) {
            movingNodes.clear();
            dirtyDragScopes.clear();
          } else {
            for (const nodeId of event.removeNodeIds ?? []) {
              movingNodes.delete(nodeId);
              dirtyDragScopes.delete(nodeId);
            }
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
                if (idx >= 0) {
                  const current = baseGraph.nodes[idx]!;
                  baseGraph.nodes[idx] = reconcileDecisionGraphNode(current, reconcileArtifactGraphNode(current, incoming));
                } else {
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
              boxMoveSelection: event.reset ? null : retainedBoxMoveSelection(state.boxMoveSelection, event.taskId, baseGraph, taskVisit),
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
            if (!state.graph) return state;
            const nodes = state.graph.nodes.map((n) =>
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
              graph: { ...state.graph, nodes, updatedAt: now },
              runs,
              shakingNodes,
              lastActiveNodeId:
                event.status === 'running' || event.status === 'failed'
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
            if (!state.graph) return state;
            const nodes = state.graph.nodes.map((n) =>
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
            return { graph: { ...state.graph, nodes }, runs };
          });
          break;
        }

        case 'tool.result': {
          observeNodeChange(event.nodeId, event.runId);
          set((state) => {
            if (!state.graph) return state;
            const nodes = state.graph.nodes.map((n) => {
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
            return { graph: { ...state.graph, nodes }, runs };
          });
          break;
        }

        case 'artifact.ready': {
          observeNodeChange(event.nodeId, event.runId);
          set((state) => {
            if (!state.graph) return state;
            const nodes = state.graph.nodes.map((n) =>
              n.id === event.nodeId ? { ...n, artifact: event.artifact } : n,
            );
            const runs = { ...state.runs };
            if (event.runId && runs[event.runId]) {
              runs[event.runId] = { ...runs[event.runId]!, artifact: event.artifact, output: event.summary };
            }
            return { graph: { ...state.graph, nodes, updatedAt: now }, runs };
          });
          break;
        }

        case 'terminal.output': {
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
