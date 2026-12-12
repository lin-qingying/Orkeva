import { create } from 'zustand';
import type {
  ChatMessage,
  EdgePayloadMode,
  Graph,
  Position,
  Project,
  Run,
  TaskSummary,
  WsServerEvent,
} from '@orkeva/shared';
import { computeElkLayout } from '../features/canvas/layout';
import { apiClient } from '../services/api-client';
import { wsClient } from '../services/ws-client';
import { useSettingsStore } from './settingsStore';

export type InspectorTab = 'context' | 'stream' | 'artifact';

export interface EdgePulseVisual {
  pulseId: number;
  mode: EdgePayloadMode;
  tokens: number;
  startedAt: number;
}

interface GraphWorkspaceState {
  activeTaskId: string | null;
  activeTask: TaskSummary | null;
  activeProject: Project | null;
  messages: ChatMessage[];
  graph: Graph | null;
  runs: Record<string, Run>;
  wsConnected: boolean;
  loadingTask: boolean;
  sendingMessage: boolean;

  // Selection & Inspector
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  inspectorTab: InspectorTab;

  // Layout & Camera
  layoutPositions: Record<string, Position>;
  userPositions: Record<string, Position>;
  followActive: boolean;
  lastActiveNodeId: string | null;

  // Ephemeral visual animations
  pulsingEdges: Record<string, EdgePulseVisual>;
  staleEdges: Record<string, number>;
  shakingNodes: Record<string, number>;

  // Actions
  setWsConnected: (connected: boolean) => void;
  openTask: (taskId: string) => Promise<void>;
  clearActiveTask: () => void;
  applyEvent: (event: WsServerEvent) => void;
  selectNode: (nodeId: string | null) => void;
  selectEdge: (edgeId: string | null) => void;
  setInspectorTab: (tab: InspectorTab) => void;
  setFollowActive: (enabled: boolean) => void;
  setNodeUserPosition: (nodeId: string, pos: Position) => void;
  runAutoLayout: (resetUserPositions?: boolean) => Promise<void>;
  setSendingMessage: (sending: boolean) => void;
}

let pulseSeq = 1;

export const useGraphStore = create<GraphWorkspaceState>((set, get) => ({
  activeTaskId: null,
  activeTask: null,
  activeProject: null,
  messages: [],
  graph: null,
  runs: {},
  wsConnected: false,
  loadingTask: false,
  sendingMessage: false,

  selectedNodeId: null,
  selectedEdgeId: null,
  inspectorTab: 'context',

  layoutPositions: {},
  userPositions: {},
  followActive: true,
  lastActiveNodeId: null,

  pulsingEdges: {},
  staleEdges: {},
  shakingNodes: {},

  setWsConnected: (wsConnected) => set({ wsConnected }),
  setSendingMessage: (sendingMessage) => set({ sendingMessage }),

  clearActiveTask: () => {
    wsClient.subscribeTask(null);
    set({
      activeTaskId: null,
      activeTask: null,
      activeProject: null,
      messages: [],
      graph: null,
      runs: {},
      selectedNodeId: null,
      selectedEdgeId: null,
      layoutPositions: {},
      userPositions: {},
      lastActiveNodeId: null,
    });
  },

  openTask: async (taskId) => {
    wsClient.subscribeTask(taskId);
    set({
      activeTaskId: taskId,
      loadingTask: true,
      selectedNodeId: null,
      selectedEdgeId: null,
      userPositions: {},
    });

    try {
      const detail = await apiClient.getTaskDetail(taskId);
      if (get().activeTaskId !== taskId) return;
      set({
        activeTask: detail.task,
        activeProject: detail.project,
        messages: detail.messages,
        graph: detail.graph,
        runs: detail.runs,
        loadingTask: false,
      });
      if (detail.graph && detail.graph.nodes.length > 0) {
        void get().runAutoLayout(true);
      }
    } catch {
      set({ loadingTask: false });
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

  setNodeUserPosition: (nodeId, pos) =>
    set((s) => ({
      userPositions: { ...s.userPositions, [nodeId]: pos },
      layoutPositions: { ...s.layoutPositions, [nodeId]: pos },
    })),

  runAutoLayout: async (resetUserPositions = false) => {
    const state = get();
    if (!state.graph || state.graph.nodes.length === 0) return;
    const spacing = useSettingsStore.getState().settings?.canvas.layoutSpacing ?? 'normal';
    const nextUserPositions = resetUserPositions ? {} : state.userPositions;
    const positions = await computeElkLayout(
      state.graph.nodes,
      state.graph.edges,
      nextUserPositions,
      !resetUserPositions,
      spacing,
    );
    set({ layoutPositions: positions, userPositions: nextUserPositions });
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
      case 'chat.message': {
        set((s) => {
          if (s.messages.some((m) => m.id === event.message.id)) return s;
          return { messages: [...s.messages, event.message] };
        });
        break;
      }

      case 'graph.patched': {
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
                  updatedAt: now,
                  nodes: [...state.graph.nodes],
                  edges: [...state.graph.edges],
                };

          const existingEdgeIds = new Set(baseGraph.edges.map((e) => e.id));

          if (event.upsertNodes) {
            for (const incoming of event.upsertNodes) {
              const idx = baseGraph.nodes.findIndex((n) => n.id === incoming.id);
              if (idx >= 0) baseGraph.nodes[idx] = incoming;
              else {
                baseGraph.nodes.push(incoming);
                topologyChanged = true;
                newestNodeId = incoming.id;
              }
            }
          }

          if (event.removeNodeIds?.length) {
            const setIds = new Set(event.removeNodeIds);
            baseGraph.nodes = baseGraph.nodes.filter((n) => !setIds.has(n.id));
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

          if (event.removeEdgeIds?.length) {
            const setIds = new Set(event.removeEdgeIds);
            baseGraph.edges = baseGraph.edges.filter((e) => !setIds.has(e.id));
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

          return {
            graph: baseGraph,
            runs: nextRuns,
            staleEdges: nextStaleEdges,
            userPositions: event.reset ? {} : state.userPositions,
            selectedNodeId: event.reset ? null : state.selectedNodeId,
            selectedEdgeId: event.reset ? null : state.selectedEdgeId,
            lastActiveNodeId: newestNodeId ?? state.lastActiveNodeId,
          };
        });

        if (topologyChanged || event.reset) {
          void get().runAutoLayout(Boolean(event.reset));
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
        set((state) => {
          if (!state.graph) return state;
          const nodes = state.graph.nodes.map((n) => {
            if (n.id !== event.nodeId) return n;
            const prev = n.streamKind === event.kind ? (n.streamPreview ?? '') : '';
            return { ...n, streamKind: event.kind, streamPreview: prev + event.delta };
          });
          const runs = { ...state.runs };
          if (event.runId && runs[event.runId]) {
            const run = runs[event.runId]!;
            const steps = [...run.steps];
            const last = steps[steps.length - 1];
            if (last && last.kind === event.kind) {
              steps[steps.length - 1] = { ...last, content: last.content + event.delta };
            } else {
              steps.push({ id: `step_${event.kind}_${now}`, kind: event.kind, content: event.delta, timestamp: now });
            }
            runs[event.runId] = { ...run, steps };
          }
          return { graph: { ...state.graph, nodes }, runs };
        });
        break;
      }

      case 'tool.call': {
        set((state) => {
          if (!state.graph) return state;
          const nodes = state.graph.nodes.map((n) =>
            n.id === event.nodeId
              ? {
                  ...n,
                  activeTools: [
                    ...n.activeTools.filter((t) => t.callId !== event.callId),
                    { callId: event.callId, tool: event.tool, argsSummary: event.argsSummary, startedAt: event.timestamp },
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

      case 'guard.ask': {
        set((state) => {
          if (!state.graph) return state;
          const nodes = state.graph.nodes.map((n) =>
            n.id === event.nodeId
              ? {
                  ...n,
                  status: 'waiting_guard' as const,
                  guardRequest: { action: event.action, reason: event.reason, requestedAt: event.timestamp },
                }
              : n,
          );
          return { graph: { ...state.graph, nodes, updatedAt: now }, lastActiveNodeId: event.nodeId };
        });
        break;
      }
    }
  },
}));
