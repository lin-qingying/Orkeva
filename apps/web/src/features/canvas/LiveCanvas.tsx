import { captureBoxMoveDrag, completedBoxMoves, isCurrentBoxMoveDrag, type BoxMoveDrag } from './box-move-drag';
import { boxedMoveNodeIds, type BoxMoveSelection } from './box-move-selection';
import { captureEdgeHistoryVisit, recordCreatedEdgeUndo } from './cut-edge-with-undo';
import { ReviewDocumentStartNotice } from '../inspector/ReviewDocumentInput';
import { captureBlockedReviewModelInspection, reviewInspectionTitle } from '../inspector/review-input-inspection-scope';
import { inspectBlockedReviewModelSettings, type ReadInspectorDraft } from '../inspector/review-model-settings-navigation';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useStoreApi,
  type Connection,
  type NodeChange,
  type Viewport,
} from '@xyflow/react';
import { getUpstreamContextChain, validReviewWait } from '@orkeva/core';
import type { NodeType, Position } from '@orkeva/shared';
import {
  AlertTriangle,
  Crosshair,
  GitBranch,
  LayoutGrid,
  Loader2,
  Maximize2,
  MessageSquare,
  Minus,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Trash2,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ContextMenu, dismissContextMenu, type ContextMenuItem, type ContextMenuOpening } from '../../components/ui/ContextMenu';
import { ShortcutAffordance } from '../../components/ui/ShortcutHint';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { EdgePopover } from '../inspector/EdgePopover';
import { captureReviewStartAttempt, rerunWithReviewInputFeedback } from '../inspector/review-document-start-notice';
import { CanvasWorkspace } from './CanvasWorkspace';
import { didInspectorVisitChange, followInspectorFileDrop, inspectorPlacementScope } from './canvas-inspector-placement';
import { NodePopover } from '../inspector/NodePopover';
import { ContextEdge, type ContextFlowEdge, type ContextFlowEdgeData } from './ContextEdge';
import { reviewDocumentEdgeLabels, reviewDocumentEdgePresentation } from './review-document-edge-presentation';
import { NodeComposerDialog } from './NodeComposerDialog';
import { NodeRoleIcon } from './nodes/NodePrimitives';
import { OrkevaNodeRouter, type SemanticFlowNode } from './nodes/OrkevaNodeRouter';
import { ToolWorkbenchDialog } from './ToolWorkbenchDialog';
import {
  getNodeInspectionFocusStep,
  isNodeInspectionKey,
  invalidatesInspectionOrigin,
  isSameNodeInspectionGraph,
  nodeInspectionAriaLabels,
  type NodeInspectionGraphIdentity,
} from './node-inspection-key';
import { NODE_FAMILIES, NODE_TYPE_META } from './theme';

const nodeTypes = { orkeva: OrkevaNodeRouter };
const edgeTypes = { context: ContextEdge };
const VIEWPORT_STORAGE_PREFIX = 'orkeva.canvas.viewport.v1:';

function loadSavedViewport(taskId: string | null): Viewport | null {
  if (!taskId) return null;
  try {
    const raw = localStorage.getItem(`${VIEWPORT_STORAGE_PREFIX}${taskId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Viewport;
    if (
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y) &&
      Number.isFinite(parsed.zoom) &&
      parsed.zoom >= 0.2 &&
      parsed.zoom <= 2
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function saveViewport(taskId: string | null, vp: Viewport): void {
  if (!taskId) return;
  try {
    localStorage.setItem(`${VIEWPORT_STORAGE_PREFIX}${taskId}`, JSON.stringify(vp));
  } catch {
    // ignore storage quota errors
  }
}

type LiveCanvasProps = { floatingAssistant?: import('react').ReactNode };

function InnerLiveCanvas({ floatingAssistant }: LiveCanvasProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const { setCenter, getZoom, zoomIn, zoomOut, fitView, setViewport, screenToFlowPosition } =
    useReactFlow();

  const flowStore = useStoreApi<SemanticFlowNode, ContextFlowEdge>();
  const marquee = useRef<{
    opening: BoxMoveSelection;
    pointerId: number | null;
    frame?: { rect: { x: number; y: number; width: number; height: number }; transform: [number, number, number] };
  } | null>(null);
  const lastPointer = useRef<number | null>(null);
  const boxDrag = useRef<BoxMoveDrag | null>(null);
  const singleArrow = useRef<{ event: KeyboardEvent; nodeId: string } | null>(null);
  const [boxPreview, setBoxPreview] = useState<Record<string, Position> | null>(null);
  const openSettings = useLayoutStore((s) => s.openSettings);
  const setAssistantOpen = useLayoutStore((s) => s.setAssistantOpen);

  const containerRef = useRef<HTMLDivElement>(null);
  const nodeInspectionRef = useRef<HTMLDivElement>(null);
  const modelRepairDraftReader = useRef<ReadInspectorDraft | null>(null);
  const keyboardInspection = useRef<{
    taskId: string;
    graphIdentity: NodeInspectionGraphIdentity;
    nodeId: string;
    origin: HTMLElement;
    awaitingFocus: boolean;
    returningFocus: boolean;
  } | null>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1000, height: 700 });
  const restoredViewportTaskRef = useRef<string | null>(null);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const canvasSettings = useSettingsStore((s) => s.settings?.canvas);
  const graph = useGraphStore((s) => s.graph);
  const layoutPositions = useGraphStore((s) => s.layoutPositions);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const loadingTask = useGraphStore((s) => s.loadingTask);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const boxMoveSelection = useGraphStore((s) => s.boxMoveSelection);
  const moveNodeIds = useMemo(() => new Set(
    selectedNodeId || selectedEdgeId ? [] : boxMoveSelection?.nodeIds ?? [],
  ), [boxMoveSelection, selectedNodeId, selectedEdgeId]);
  const hasMoveSelection = moveNodeIds.size > 0;

  const currentBoxDrag = useCallback((drag: BoxMoveDrag) => {
    const { route } = useLayoutStore.getState();
    const state = useGraphStore.getState();
    return route.kind === 'task' && route.taskId === drag.opening.taskId &&
      isCurrentBoxMoveDrag(drag, state.boxMoveSelection, state.activeTaskId, state.graph, state.getTaskVisit(), state.layoutPositions);
  }, []);

  const retireBoxDrag = useCallback(() => {
    const drag = boxDrag.current;
    if (!drag || drag.retired) return;
    // Keep the retired SDK member IDs until release so cached drag items
    // cannot fall through to the ordinary node-position writer.
    drag.retired = true;
    setBoxPreview(null);
  }, []);

  const cancelMarquee = useCallback(() => {
    if (!marquee.current) return;
    marquee.current = null;
    flowStore.setState({ userSelectionActive: false, userSelectionRect: null, nodesSelectionActive: false });
  }, [flowStore]);

  useEffect(() => useGraphStore.subscribe((state, previous) => {
    if (marquee.current && state.boxMoveSelection !== marquee.current.opening) cancelMarquee();
    const drag = boxDrag.current;
    if (drag && !drag.retired && (state.boxMoveSelection !== previous.boxMoveSelection ||
        state.graph !== previous.graph || state.layoutPositions !== previous.layoutPositions ||
        state.activeTaskId !== previous.activeTaskId) && !currentBoxDrag(drag)) retireBoxDrag();
  }), [cancelMarquee, currentBoxDrag, retireBoxDrag]);

  useEffect(() => {
    const cancelOwnedPointer = (pointerId?: number) => {
      const draft = marquee.current;
      const drag = boxDrag.current;
      const ownsMarquee = draft && (pointerId === undefined || draft.pointerId === pointerId);
      const ownsDrag = drag && (pointerId === undefined || drag.pointerId === pointerId);
      const state = useGraphStore.getState();
      if (ownsMarquee) cancelMarquee();
      if (ownsDrag) retireBoxDrag();
      if ((ownsMarquee && state.boxMoveSelection === draft.opening) ||
          (ownsDrag && state.boxMoveSelection === drag.opening)) {
        state.clearBoxMoveSelection();
        flowStore.setState({ userSelectionActive: false, userSelectionRect: null, nodesSelectionActive: false });
      }
    };
    const cancel = (event: PointerEvent) => cancelOwnedPointer(event.pointerId);
    const blur = () => cancelOwnedPointer();
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('blur', blur);
    };
  }, [cancelMarquee, flowStore, retireBoxDrag]);

  useEffect(() => flowStore.subscribe((state, previous) => {
    // React Flow resets its marquee before onSelectionEnd. Keep the last
    // rendered frame with its matching zoom/pan, independent of select deltas.
    if (marquee.current && state.userSelectionActive && state.userSelectionRect &&
        state.userSelectionRect !== previous.userSelectionRect) {
      marquee.current.frame = { rect: state.userSelectionRect, transform: state.transform };
    }
  }), [flowStore]);

  useEffect(() => useLayoutStore.subscribe((state, previous) => {
    const from = previous.route;
    const to = state.route;
    if (from.kind === 'task' && (to.kind !== 'task' || to.taskId !== from.taskId)) {
      cancelMarquee();
      retireBoxDrag();
      useGraphStore.getState().clearBoxMoveSelection();
    }
  }), [cancelMarquee, retireBoxDrag]);
  const followActive = useGraphStore((s) => s.followActive);
  const lastActiveNodeId = useGraphStore((s) => s.lastActiveNodeId);
  const pulsingEdges = useGraphStore((s) => s.pulsingEdges);
  const staleEdges = useGraphStore((s) => s.staleEdges);
  const shakingNodes = useGraphStore((s) => s.shakingNodes);
  const planningPendingTaskId = useGraphStore((s) => s.planningPendingTaskId);

  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);

  const placementScope = inspectorPlacementScope(activeTaskId, graph,
    selectedNodeId && graph?.nodes.some((item) => item.id === selectedNodeId) ? selectedNodeId : null, loadingTask);
  const [dockedScope, setDockedScope] = useState<string | null>(null);
  const inspectorDocked = placementScope !== null && dockedScope === placementScope;
  const inspectorPlacement = inspectorDocked ? 'docked' : 'anchored';

  useLayoutEffect(() => {
    const request = keyboardInspection.current;
    if (!request) return;
    if (loadingTask || request.taskId !== activeTaskId || !isSameNodeInspectionGraph(graph, request.graphIdentity) ||
        (selectedNodeId && request.nodeId !== selectedNodeId)) {
      keyboardInspection.current = null;
      return;
    }
    if (!request.awaitingFocus || request.nodeId !== selectedNodeId) return;
    request.awaitingFocus = false;
    nodeInspectionRef.current?.focus({ preventScroll: true });
  }, [activeTaskId, graph, loadingTask, selectedNodeId]);
  useLayoutEffect(() => {
    // openTask publishes its loading reset even when it reopens the same task ID.
    const unsubscribe = useGraphStore.subscribe((state, previous) => {
      const selectedRemoved = state.selectedNodeId !== null && state.graph?.nodes !== previous.graph?.nodes
        && !state.graph?.nodes.some((item) => item.id === state.selectedNodeId);
      if (didInspectorVisitChange(state, previous) || selectedRemoved) setDockedScope(null);
      const request = keyboardInspection.current;
      if (!request) return;
      // A reset can recreate the same graph and node IDs without reopening the task.
      if (invalidatesInspectionOrigin(request.nodeId, request.returningFocus, previous.selectedNodeId, state.selectedNodeId) ||
          state.loadingTask || state.activeTaskId !== previous.activeTaskId ||
          !isSameNodeInspectionGraph(state.graph, request.graphIdentity) ||
          (state.graph?.nodes !== previous.graph?.nodes && !state.graph?.nodes.some((node) => node.id === request.nodeId))) {
        keyboardInspection.current = null;
      }
    });
    const cancelReturn = () => {
      if (keyboardInspection.current?.returningFocus) keyboardInspection.current = null;
    };
    const onFocusMove = (event: FocusEvent) => {
      if (event.target !== document.body) cancelReturn();
    };
    window.addEventListener('pointerdown', cancelReturn, true);
    window.addEventListener('keydown', cancelReturn, true);
    window.addEventListener('blur', cancelReturn);
    window.addEventListener('focusin', onFocusMove, true);
    document.addEventListener('visibilitychange', cancelReturn);
    return () => {
      unsubscribe();
      window.removeEventListener('pointerdown', cancelReturn, true);
      window.removeEventListener('keydown', cancelReturn, true);
      window.removeEventListener('blur', cancelReturn);
      window.removeEventListener('focusin', onFocusMove, true);
      document.removeEventListener('visibilitychange', cancelReturn);
      keyboardInspection.current = null;
    };
  }, []);
  const setFollowActive = useGraphStore((s) => s.setFollowActive);
  const setNodeUserPosition = useGraphStore((s) => s.setNodeUserPosition);
  const flushPersistedPositions = useGraphStore((s) => s.flushPersistedPositions);
  const runAutoLayout = useGraphStore((s) => s.runAutoLayout);
  const setPlanningPending = useGraphStore((s) => s.setPlanningPending);
  const openNodeComposer = useGraphStore((s) => s.openNodeComposer);

  const [nodeMenu, setNodeMenu] = useState<(ContextMenuOpening & { nodeId: string }) | null>(null);
  const [paneCreateMenu, setPaneCreateMenu] = useState<{
    screenX: number;
    screenY: number;
    flowPos: { x: number; y: number };
  } | null>(null);
  const [pendingDeleteNodeId, setPendingDeleteNodeId] = useState<string | null>(null);
  const [retryingPlan, setRetryingPlan] = useState(false);

  const hasNodes = Boolean(graph && graph.nodes.length > 0);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);

  // Measure live canvas bounds for 4-direction smart popover placement (works across empty -> non-empty transition)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setCanvasSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasNodes]);

  useEffect(() => {
    if (!paneCreateMenu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPaneCreateMenu(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paneCreateMenu]);

  // Restore saved viewport when switching tasks
  useEffect(() => {
    if (!activeTaskId || !graph || graph.nodes.length === 0) return;
    if (restoredViewportTaskRef.current === activeTaskId) return;
    restoredViewportTaskRef.current = activeTaskId;
    const saved = loadSavedViewport(activeTaskId);
    if (saved) {
      void setViewport(saved, { duration: 0 });
    }
  }, [activeTaskId, graph, setViewport]);

  useEffect(() => {
    if (canvasSettings?.layoutSpacing) {
      void runAutoLayout(false);
    }
  }, [canvasSettings?.layoutSpacing, runAutoLayout]);

  useEffect(() => {
    if (canvasSettings) {
      setFollowActive(canvasSettings.autoFollowActive);
    }
  }, [canvasSettings?.autoFollowActive, setFollowActive]);

  useEffect(() => {
    if (!followActive || !lastActiveNodeId) return;
    const state = useGraphStore.getState();
    const node = state.graph?.nodes.find((n) => n.id === lastActiveNodeId);
    if (!node) return;
    const pos = state.layoutPositions[node.id] ?? node.position;
    const currentZoom = getZoom() || 0.9;
    const layout = useLayoutStore.getState();
    const drawerOffsetPx = layout.assistantOpen && !layout.assistantDocked ? 182 : 0;
    const timer = setTimeout(() => {
      void setCenter(pos.x + 140 + drawerOffsetPx / currentZoom, pos.y + 76, {
        zoom: currentZoom,
        duration: 420,
      });
    }, 80);
    return () => clearTimeout(timer);
  }, [followActive, lastActiveNodeId, setCenter, getZoom]);

  const upstreamChain = useMemo(() => {
    if (!graph || !selectedNodeId) return null;
    const orderEdges = new Set(graph.nodes.flatMap(n => n.reviewDocumentInput?.waitFor ? [n.reviewDocumentInput.waitFor.edgeId] : []));
    return getUpstreamContextChain(graph.edges.filter(edge => !orderEdges.has(edge.id)), selectedNodeId);
  }, [graph, selectedNodeId]);

  const nodesById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof graph>['nodes'][number]>();
    for (const n of graph?.nodes ?? []) map.set(n.id, n);
    return map;
  }, [graph]);

  const flowNodes: SemanticFlowNode[] = useMemo(() => {
    if (!graph) return [];
    return graph.nodes.map((n) => {
      let highlightState: SemanticFlowNode['data']['highlightState'] = 'normal';
      if (selectedNodeId) {
        if (n.id === selectedNodeId) highlightState = 'selected';
        else if (upstreamChain?.directSourceIds.has(n.id)) highlightState = 'direct-upstream';
        else if (upstreamChain?.ancestorNodeIds.has(n.id)) highlightState = 'ancestor';
        else highlightState = 'dimmed';
      }
      const isGroup = n.type === 'group' || n.nodeKind === 'group';
      return {
        id: n.id,
        type: 'orkeva',
        position: boxPreview?.[n.id] ?? layoutPositions[n.id] ?? n.position,
        selected: n.id === selectedNodeId || moveNodeIds.has(n.id),
        className: moveNodeIds.has(n.id) ? 'orkeva-box-move-node' : undefined,
        zIndex: isGroup ? -1 : 0,
        data: { node: n, highlightState, isShaking: Boolean(shakingNodes[n.id]) },
      };
    });
  }, [graph, boxPreview, layoutPositions, selectedNodeId, moveNodeIds, upstreamChain, shakingNodes]);

  const flowEdges: ContextFlowEdge[] = useMemo(() => {
    if (!graph) return [];
    return graph.edges.map((e) => {
      let highlightState: ContextFlowEdgeData['highlightState'] = 'normal';
      if (selectedEdgeId === e.id) highlightState = 'selected';
      else if (selectedNodeId) {
        if (upstreamChain?.directEdgeIds.has(e.id)) highlightState = 'direct-upstream';
        else if (upstreamChain?.ancestorEdgeIds.has(e.id)) highlightState = 'ancestor';
        else highlightState = 'dimmed';
      }
      const targetNode = nodesById.get(e.target);
      const reviewDocument = reviewDocumentEdgePresentation(graph, e, targetNode, activeTaskId);
      const pin = targetNode?.reviewDocumentInput, wait = pin?.waitFor;
      const orderLabel = wait && targetNode && pin && wait.edgeId === e.id
        ? validReviewWait(graph, targetNode, pin.edgeId, wait)
          ? (isZh ? '只等本批验证成功，不传内容' : 'Wait for success in this batch; no content')
          : (isZh ? '成功等待连线不可用' : 'Success-only link unavailable')
        : undefined;
      const reviewLabel = orderLabel ?? (reviewDocument && reviewDocumentEdgeLabels(reviewDocument, isZh).description);
      return {
        id: e.id,
        type: 'context',
        source: e.source,
        target: e.target,
        selected: e.id === selectedEdgeId,
        ...(reviewLabel && { ariaLabel: isZh ? `从 ${e.source} 到 ${e.target} 的连线；${reviewLabel}`
          : `Edge from ${e.source} to ${e.target}; ${reviewLabel}` }),
        data: {
          edge: e,
          ...(reviewDocument && { reviewDocument }),
          ...(orderLabel && { orderLabel }),
          highlightState,
          isTargetRunning: targetNode?.status === 'running',
          pulse: pulsingEdges[e.id],
          isStaleRippling: Boolean(staleEdges[e.id]),
        },
      };
    });
  }, [graph, activeTaskId, selectedEdgeId, selectedNodeId, upstreamChain, nodesById, pulsingEdges, staleEdges, isZh]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<SemanticFlowNode>[]) => {
      const drag = boxDrag.current;
      if (drag && !drag.retired && !currentBoxDrag(drag)) retireBoxDrag();
      const arrow = singleArrow.current;
      const state = useGraphStore.getState();
      // XYDrag can abort without a stop callback. React Flow emits the same
      // dragging:false flag for its Arrow handler, but does so synchronously
      // within the trusted key dispatch, for the current ordinary selection.
      const ordinaryArrow = drag?.retired && arrow && arrow.event.eventPhase !== Event.NONE &&
        arrow.event.defaultPrevented && !state.boxMoveSelection && state.selectedNodeId === arrow.nodeId &&
        changes.length === 1 && changes[0]?.type === 'position' && changes[0].dragging === false &&
        changes[0].id === arrow.nodeId;
      if (ordinaryArrow) singleArrow.current = null;
      let previewChanged = false;
      for (const change of changes) {
        if (change.type !== 'position' || !change.position) continue;
        if (drag && !ordinaryArrow && change.dragging !== undefined && drag.memberIds.has(change.id)) {
          // Only a new multi-node movement stays local until a valid release.
          // Resize-generated position changes do not have a dragging flag.
          if (!drag.retired) {
            drag.preview[change.id] = { ...change.position };
            previewChanged = true;
          }
        } else {
          setNodeUserPosition(change.id, change.position, change.dragging);
        }
      }
      if (drag && previewChanged) setBoxPreview({ ...drag.preview });
    },
    [currentBoxDrag, retireBoxDrag, setNodeUserPosition],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!activeTaskId || !conn.source || !conn.target) return;
      const mode = canvasSettings?.defaultEdgePayloadMode ?? 'summary';
      const src = conn.source;
      const dst = conn.target;
      const sameVisit = captureEdgeHistoryVisit(activeTaskId);
      void apiClient
        .createEdge(activeTaskId, src, dst, mode)
        .then(({ edge }) => recordCreatedEdgeUndo(activeTaskId, edge, isZh ? '新建上下文连线' : 'Create edge', isZh, sameVisit))
        .catch((err) => notify(err instanceof Error ? err.message : 'Failed', { kind: 'error' }));
    },
    [activeTaskId, canvasSettings?.defaultEdgePayloadMode, isZh, notify],
  );

  const handleCreateStandaloneNode = (nodeType: NodeType) => {
    if (!paneCreateMenu) return;
    const pos = paneCreateMenu.flowPos;
    setPaneCreateMenu(null);
    openNodeComposer({ mode: 'standalone', position: pos, defaultType: nodeType });
  };

  const handleRetryPlanning = async () => {
    if (!activeTaskId || !graph?.rootGoal || retryingPlan) return;
    setRetryingPlan(true);
    setPlanningPending(activeTaskId);
    try {
      await apiClient.sendChatMessage(activeTaskId, {
        content: graph.rootGoal,
        attachments: [],
        selectedNodeId: null,
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to retry planning', { kind: 'error' });
    } finally {
      setRetryingPlan(false);
      setPlanningPending(null);
    }
  };

  const handleAutoLayout = async () => {
    await runAutoLayout(true);
    setTimeout(() => void fitView({ padding: 0.2, duration: 300 }), 60);
  };

  const nodeContextMenuItems: ContextMenuItem[] = useMemo(() => {
    if (!nodeMenu || !activeTaskId) return [];
    const target = nodesById.get(nodeMenu.nodeId);
    if (!target) return [];
    const items: ContextMenuItem[] = [];
    if (target.type !== 'goal') {
      items.push({
        id: 'rerun',
        label: t('canvas.rerun'),
        icon: <Play className="h-3.5 w-3.5" />,
        onSelect: () => void rerunWithReviewInputFeedback(
          activeTaskId, target.id, captureReviewStartAttempt(activeTaskId, graph), isZh,
        ),
      });
    }
    items.push({
      id: 'fork',
      label: t('canvas.fork'),
      icon: <GitBranch className="h-3.5 w-3.5" />,
      onSelect: () => void apiClient.forkNode(activeTaskId, target.id),
    });
    items.push({
      id: 'append',
      label: t('canvas.append'),
      icon: <Plus className="h-3.5 w-3.5" />,
      onSelect: () =>
        openNodeComposer({
          mode: 'append',
          parentNodeId: target.id,
          defaultType: target.type === 'verify' ? 'fix' : target.type === 'explore' ? 'code' : 'verify',
          defaultPayloadMode:
            target.type === 'code' || target.type === 'test' || target.type === 'fix'
              ? 'diff'
              : target.type === 'verify'
                ? 'error'
                : 'summary',
        }),
    });
    if (target.type !== 'goal') {
      items.push({
        id: 'delete',
        label: t('canvas.deleteNode'),
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        dividerAbove: true,
        onSelect: () => setPendingDeleteNodeId(target.id),
      });
    }
    return items;
  }, [activeTaskId, graph, isZh, nodeMenu, nodesById, openNodeComposer, t]);

  const isPlanning =
    graph?.status === 'planning' ||
    (activeTaskId != null && planningPendingTaskId === activeTaskId);

  const handleDropFiles = async (e: React.DragEvent<HTMLDivElement>, useDefaultPos = false) => {
    e.preventDefault();
    if (!activeTaskId) return;
    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length === 0) return;

    const dropFlowPos = useDefaultPos
      ? { x: 160, y: 180 }
      : screenToFlowPosition({ x: e.clientX, y: e.clientY });
    for (let i = 0; i < Math.min(files.length, 4); i++) {
      const f = files[i]!;
      const mime = f.type || 'application/octet-stream';
      const isImg = mime.startsWith('image/');
      const isVid = mime.startsWith('video/');
      const isAud = mime.startsWith('audio/');
      const isText = mime.startsWith('text/') || /\.(md|txt|json|ts|tsx|js|py)$/i.test(f.name);

      try {
        if (isText) {
          const text = await f.text();
          await apiClient.createNode(activeTaskId, {
            title: f.name,
            type: 'artifact',
            nodeKind: 'artifact',
            position: { x: dropFlowPos.x + i * 40, y: dropFlowPos.y + i * 40 },
            artifactEntity: {
              kind: 'document',
              content: text.slice(0, 40_000),
              fileName: f.name,
              mimeType: mime,
              revisions: [
                {
                  id: `rev_${Date.now().toString(36)}`,
                  version: 1,
                  createdAt: Date.now(),
                  editedBy: 'user',
                  content: text.slice(0, 40_000),
                },
              ],
              activeVersion: 1,
            },
          });
        } else {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(new Error('File read failed'));
            reader.readAsDataURL(f);
          });
          const { asset } = await apiClient.uploadTaskAsset(activeTaskId, {
            dataUrl,
            fileName: f.name,
            mimeType: mime,
          });
          await apiClient.createNode(activeTaskId, {
            title: f.name,
            type: 'artifact',
            nodeKind: 'artifact',
            position: { x: dropFlowPos.x + i * 40, y: dropFlowPos.y + i * 40 },
            artifactEntity: {
              kind: isImg ? 'image' : isVid ? 'video' : isAud ? 'audio' : 'file',
              assetUrl: asset.assetUrl,
              fileName: asset.fileName,
              mimeType: asset.mimeType,
              revisions: [
                {
                  id: `rev_${Date.now().toString(36)}`,
                  version: 1,
                  createdAt: Date.now(),
                  editedBy: 'user',
                  assetUrl: asset.assetUrl,
                  mimeType: asset.mimeType,
                },
              ],
              activeVersion: 1,
            },
          });
        }
        notify(`${isZh ? '已拖入素材节点' : 'Dropped asset'}: ${f.name}`, { kind: 'success' });
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Upload failed', { kind: 'error' });
      }
    }
  };

  if (!graph || graph.nodes.length === 0) {
    const canvas = (
      <div
        ref={containerRef}
        data-canvas-workspace-surface
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) e.preventDefault();
        }}
        onDrop={(e) => void handleDropFiles(e, true)}
        className="relative flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] px-6 text-center"
      >
        {graph?.planningError && (
          <div className="orkeva-dialog-in mb-2 max-w-[480px] rounded-2xl border border-rose-500/35 bg-[var(--bg-panel)] p-4 text-left shadow-[var(--shadow-popover)]">
            <div className="text-[12.5px] font-semibold text-rose-500">
              {isZh ? '规划执行图失败' : 'Graph planning failed'}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {graph.planningError}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => openSettings('providers')}
              >
                {t('composer.configureModel')}
              </Button>
            </div>
          </div>
        )}

        {isPlanning ? (
          <div className="flex items-center gap-2.5 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] px-5 py-3.5 shadow-[var(--shadow-popover)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
            <span className="text-[13px] font-medium text-[var(--text-primary)]">
              {t('canvas.planning')}
            </span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <div className="text-[14px] font-medium text-[var(--text-primary)]">
              {t('canvas.emptyTitle')}
            </div>
            <p className="max-w-[340px] text-[12px] leading-relaxed text-[var(--text-muted)]">
              {isZh
                ? '你可以直接新建代码节点、内容实体卡、活体终端/浏览器工具，拖入图片/文件，或让右侧总控助手为你规划编排。'
                : 'Add a node, drop files/images directly onto the canvas, or open Chat to orchestrate.'}
            </p>
            <div className="mt-1 flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                onClick={() =>
                  openNodeComposer({
                    mode: 'standalone',
                    position: { x: 140, y: 200 },
                    defaultType: 'code',
                  })
                }
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t('canvas.addNode')}</span>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setAssistantOpen(true)}
              >
                <MessageSquare className="h-3.5 w-3.5" />
                <span>{t('canvas.openChat')}</span>
              </Button>
            </div>
            <NodeComposerDialog />
            <ToolWorkbenchDialog />
          </div>
        )}
      </div>
    );
    return <CanvasWorkspace floatingAssistant={floatingAssistant}>{canvas}</CanvasWorkspace>;
  }

  const scheduleInspectionFocusReturn = (target: EventTarget | null) => {
    const request = keyboardInspection.current;
    if (!request || request.returningFocus || request.nodeId !== selectedNodeId || request.taskId !== activeTaskId ||
        !isSameNodeInspectionGraph(graph, request.graphIdentity) || !(target instanceof Node) ||
        !nodeInspectionRef.current?.contains(target)) return;
    request.returningFocus = true;
    const focusedInInspector = document.activeElement;
    const returnStartedAt = performance.now();
    // Dismissal itself is owned by the shell or close button. React Flow briefly hides nodes while
    // their dimensions are re-measured; only return focus to a visible original node.
    const restoreFocus = () => {
      if (keyboardInspection.current !== request) return;
      const current = useGraphStore.getState();
      const currentFocus = document.activeElement;
      if (current.selectedNodeId) {
        request.returningFocus = false;
        return;
      }
      if (
        current.loadingTask || current.activeTaskId !== request.taskId || !document.hasFocus() ||
        !isSameNodeInspectionGraph(current.graph, request.graphIdentity) || document.visibilityState !== 'visible' ||
        !request.origin.isConnected || request.origin.dataset.id !== request.nodeId ||
        (currentFocus !== focusedInInspector && currentFocus !== document.body)
      ) {
        keyboardInspection.current = null;
        return;
      }
      const rect = request.origin.getBoundingClientRect();
      const isReady = getComputedStyle(request.origin).visibility === 'visible' && rect.width > 0 && rect.height > 0;
      const step = getNodeInspectionFocusStep(performance.now() - returnStartedAt, isReady);
      if (step === 'wait') {
        requestAnimationFrame(restoreFocus);
        return;
      }
      keyboardInspection.current = null;
      if (step === 'expire') return;
      const canvas = containerRef.current?.getBoundingClientRect();
      if (!canvas || rect.right <= canvas.left || rect.left >= canvas.right ||
          rect.bottom <= canvas.top || rect.top >= canvas.bottom) return;
      request.origin.focus({ preventScroll: true });
    };
    requestAnimationFrame(restoreFocus);
  };

  const inspector = (
    <div
      className="h-full"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event) => {
        const behavior = followInspectorFileDrop(inspectorPlacement,
          event.dataTransfer.types.includes('Files') || event.dataTransfer.files.length > 0);
        if (behavior === 'canvas') void handleDropFiles(event, false);
        else if (behavior === 'block-file') event.preventDefault();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
        scheduleInspectionFocusReturn(event.target);
      }}
    >
      <NodePopover
        canvasSize={canvasSize}
        focusTargetRef={nodeInspectionRef}
        onBeforeKeyboardClose={scheduleInspectionFocusReturn}
        modelRepairDraftReader={modelRepairDraftReader}
        placement={inspectorPlacement}
        onTogglePlacement={placementScope ? () => setDockedScope((current) =>
          current === placementScope ? null : placementScope) : undefined}
      />
    </div>
  );

  const canvas = (
    <div
      ref={containerRef}
      data-canvas-workspace-surface
      onPointerDownCapture={(event) => {
        if (event.isPrimary) lastPointer.current = event.pointerId;
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => void handleDropFiles(e, false)}
      onKeyDownCapture={(event) => {
        const target = event.target;
        if (target instanceof HTMLElement &&
            ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
          if (hasMoveSelection && target.matches('.react-flow__node[data-id], .react-flow__nodesselection-rect')) {
            // Box selection is a pointer move set, not a new group keyboard command.
            event.stopPropagation();
            return;
          }
          const nodeId = target.closest<HTMLElement>('.react-flow__node[data-id]')?.dataset.id;
          const retired = boxDrag.current;
          if (retired?.retired && nodeId && retired.memberIds.has(nodeId) &&
              useGraphStore.getState().selectedNodeId === nodeId &&
              !target.closest('input, select, textarea, [contenteditable], .nokey')) {
            if (!event.nativeEvent.isTrusted) {
              // React Flow moves its internal node before emitting the change.
              // Avoid leaving a rejected synthetic move underneath the next real one.
              event.stopPropagation();
              return;
            }
            // Let React Flow own the key unchanged; identify only its synchronous result.
            singleArrow.current = { event: event.nativeEvent, nodeId };
          }
        }
        if (
          !isNodeInspectionKey(event.nativeEvent) || event.defaultPrevented ||
          !(target instanceof HTMLElement) || !target.matches('.react-flow__node[data-id]')
        ) return;
        const nodeId = target.dataset.id;
        const opened = useGraphStore.getState();
        if (!activeTaskId || opened.activeTaskId !== activeTaskId || opened.loadingTask || !graph ||
            !isSameNodeInspectionGraph(opened.graph, graph) || !nodeId || !nodesById.has(nodeId)) return;

        // Consume only Enter on the wrapper, not the buttons and editors inside it.
        event.preventDefault();
        event.stopPropagation();
        setPaneCreateMenu(null);
        setNodeMenu(null);
        keyboardInspection.current = {
          taskId: activeTaskId, graphIdentity: { id: graph.id, createdAt: graph.createdAt },
          nodeId, origin: target, awaitingFocus: nodeId !== selectedNodeId, returningFocus: false,
        };
        if (nodeId === selectedNodeId) nodeInspectionRef.current?.focus({ preventScroll: true });
        else selectNode(nodeId);
      }}
      className="relative h-full w-full overflow-hidden bg-[var(--bg-canvas)] select-none"
    >
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={handleNodesChange}
        className={hasMoveSelection ? 'orkeva-box-move' : undefined}
        multiSelectionKeyCode={hasMoveSelection ? null : undefined}
        onSelectionStart={(event) => {
          // Use the existing Shift marquee only. Do not define new modifier
          // clicks, inspector focus, edge selection, or graph commands.
          if (!event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
          marquee.current = null;
          const opening = useGraphStore.getState().beginBoxMoveSelection();
          marquee.current = opening ? { opening, pointerId: lastPointer.current } : null;
          setNodeMenu(null);
          setPaneCreateMenu(null);
        }}
        onSelectionEnd={() => {
          const draft = marquee.current;
          marquee.current = null;
          if (!draft) return;
          const { opening, frame } = draft;
          useGraphStore.getState().finishBoxMoveSelection(opening, frame
            ? boxedMoveNodeIds(frame.rect, frame.transform, flowStore.getState().nodeLookup.values())
            : []);
        }}
        onNodeDragStart={(_, node, draggedNodes) => {
          const state = useGraphStore.getState();
          const selection = state.boxMoveSelection;
          boxDrag.current = selection && selection.nodeIds.length > 1 && selection.nodeIds.includes(node.id)
            ? captureBoxMoveDrag(selection, node.id, lastPointer.current, draggedNodes.map((n) => n.id), state.graph, state.layoutPositions)
            : null;
          setBoxPreview(null);
          if (selection && !selection.nodeIds.includes(node.id)) state.clearBoxMoveSelection();
        }}
        onNodeDragStop={(_, node) => {
          const drag = boxDrag.current;
          if (!drag) {
            flushPersistedPositions();
            return;
          }
          boxDrag.current = null;
          setBoxPreview(null);
          if (node?.id !== drag.primaryId || !currentBoxDrag(drag)) return;
          const moves = completedBoxMoves(drag);
          if (!moves.length) return;
          for (const { id, position } of moves) {
            setNodeUserPosition(id, position, true);
            setNodeUserPosition(id, position, false);
          }
          flushPersistedPositions();
        }}
        onConnect={handleConnect}
        onNodeClick={(_, node) => {
          keyboardInspection.current = null;
          setPaneCreateMenu(null);
          selectNode(node.id);
        }}
        onNodeDoubleClick={(_, node) => {
          const target = nodesById.get(node.id);
          if (target && (target.nodeKind === 'tool' || target.toolConfig)) {
            openToolWorkbench(target.id);
          }
        }}
        onNodeContextMenu={(e, node) => {
          e.preventDefault();
          setPaneCreateMenu(null);
          selectNode(node.id);
          setNodeMenu({ x: e.clientX, y: e.clientY, openingEvent: e.nativeEvent, nodeId: node.id });
        }}
        onPaneContextMenu={(e) => {
          e.preventDefault();
          setNodeMenu(null);
          const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
          const rect = containerRef.current?.getBoundingClientRect();
          const localX = rect ? e.clientX - rect.left : e.clientX;
          const localY = rect ? e.clientY - rect.top : e.clientY;
          setPaneCreateMenu({
            screenX: Math.max(12, Math.min(localX, canvasSize.width - 316)),
            screenY: Math.max(12, Math.min(localY, canvasSize.height - 360)),
            flowPos,
          });
        }}
        onPaneClick={() => {
          keyboardInspection.current = null;
          selectNode(null);
          selectEdge(null);
          setNodeMenu(null);
          setPaneCreateMenu(null);
        }}
        onMoveStart={(evt) => {
          if (evt && followActive) setFollowActive(false);
        }}
        onMoveEnd={(_, viewport) => {
          saveViewport(activeTaskId, viewport);
        }}
        minZoom={0.25}
        maxZoom={1.75}
        defaultViewport={{ x: 64, y: 96, zoom: 0.9 }}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={null}
        ariaLabelConfig={nodeInspectionAriaLabels[locale]}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.15} color="var(--canvas-dot)" />
        {canvasSettings?.showMiniMap !== false && (
          <MiniMap
            position="bottom-left"
            pannable
            zoomable
            maskColor="var(--minimap-mask)"
            nodeColor={(n) => {
              const domainNode = (n.data as SemanticFlowNode['data'] | undefined)?.node;
              if (!domainNode) return '#687080';
              if (domainNode.status === 'failed') return '#f26d7d';
              if (domainNode.status === 'stale') return '#f5b942';
              return NODE_TYPE_META[domainNode.type].minimapColor;
            }}
          />
        )}
      </ReactFlow>

      {/* Live Planning HUD */}
      {isPlanning && (
        <div className="pointer-events-none absolute top-4 left-1/2 z-20 -translate-x-1/2">
          <div className="orkeva-dialog-in flex items-center gap-2.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel)] px-4 py-2 shadow-[var(--shadow-popover)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
            <span className="text-[12px] font-medium text-[var(--text-primary)]">
              {t('canvas.planning')}
            </span>
          </div>
        </div>
      )}

      {!isPlanning && !graph.planningError && graph.status === 'blocked' && (() => {
        const blockedReview = graph.nodes.find((node) => node.reviewDocumentStartBlock);
        if (!blockedReview) return null;
        const request = captureBlockedReviewModelInspection(graph, blockedReview, activeTaskId, useGraphStore.getState().getTaskVisit());
        const readDraft = () => modelRepairDraftReader.current?.() ?? false;
        return (
          <div className="absolute top-4 left-1/2 z-20 w-[520px] max-w-[calc(100%-32px)] -translate-x-1/2">
            <ReviewDocumentStartNotice node={blockedReview} isZh={isZh} modelRepair={request && {
              reviewLabel: reviewInspectionTitle(graph, blockedReview, isZh),
              readDraft,
              open: () => { inspectBlockedReviewModelSettings(request, graph, readDraft); },
            }} />
          </div>
        );
      })()}

      {/* High-Visibility Canvas Planning Error Banner (Never hidden in closed chat!) */}
      {!isPlanning && graph.planningError && (
        <div className="absolute top-4 left-1/2 z-20 w-[520px] max-w-[calc(100%-32px)] -translate-x-1/2">
          <div className="orkeva-dialog-in rounded-2xl border border-rose-500/35 bg-[var(--bg-panel)] p-4 shadow-[var(--shadow-popover)]">
            <div className="flex items-start gap-3">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-rose-500/12 text-rose-500">
                <AlertTriangle className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {t('canvas.planningFailed')}
                </div>
                <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-secondary)]">
                  {graph.planningError}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {graph.planningErrorCode === 'NO_MODEL_CONFIGURED' && (
                    <Button
                      variant="primary"
                      size="xs"
                      onClick={() => openSettings('providers')}
                    >
                      <Settings2 className="h-3 w-3" />
                      <span>{t('composer.configureModel')}</span>
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={retryingPlan}
                    onClick={() => void handleRetryPlanning()}
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{t('canvas.retryPlanning')}</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => setAssistantOpen(true)}
                  >
                    <MessageSquare className="h-3 w-3" />
                    <span>{t('canvas.openChat')}</span>
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Right-Click Blank Canvas -> 4-Family Create Node Picker */}
      {paneCreateMenu && (
        <div
          style={{ left: paneCreateMenu.screenX, top: paneCreateMenu.screenY }}
          onClick={(e) => e.stopPropagation()}
          className="orkeva-dialog-in absolute z-40 w-[304px] space-y-2 rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-3 shadow-[var(--shadow-dropdown)]"
        >
          <div className="flex items-center justify-between px-0.5">
            <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
              {t('canvas.createNodeHere')}
            </span>
          </div>
          {NODE_FAMILIES.map((fam) => (
            <div key={fam.id}>
              <div className="mb-1 px-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                {isZh ? fam.labelZh : fam.labelEn}
              </div>
              <div className="flex flex-wrap gap-1">
                {fam.types.map((nt) => {
                  const m = NODE_TYPE_META[nt];
                  return (
                    <button
                      key={nt}
                      type="button"
                      onClick={() => void handleCreateStandaloneNode(nt)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                    >
                      <span style={{ color: m.accentHex }}>
                        <NodeRoleIcon type={nt} className="h-3 w-3" />
                      </span>
                      <span>{isZh ? m.labelZh : m.labelEn}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      {hasMoveSelection && (
        <div role="status" className="pointer-events-none absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]">
          {t('canvas.boxMoveCount', { count: moveNodeIds.size })}
        </div>
      )}

      {/* Canvas Controls */}
      <div className="absolute right-3.5 bottom-3.5 z-20 flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-popover)]">
        <button
          type="button"
          onClick={() => {
            const maxX = graph.nodes.reduce(
              (acc, n) => Math.max(acc, (layoutPositions[n.id] ?? n.position).x),
              80,
            );
            openNodeComposer({
              mode: 'standalone',
              position: { x: maxX + 340, y: 220 },
              defaultType: 'code',
            });
          }}
          className="flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
        >
          <Plus className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>{t('canvas.addNode')}</span>
        </button>

        <div className="h-3.5 w-px bg-[var(--border-subtle)]" />

        <ShortcutAffordance commandId="autoLayout" label={t('canvas.layout')} disabled={!graph?.nodes.length}
          className="absolute right-0 bottom-full z-30 mb-1">
          {({ triggerProps, hint }) => (
            <button
              {...triggerProps}
              type="button"
              onClick={() => void handleAutoLayout()}
              className="relative flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>{t('canvas.layout')}</span>
              {hint}
            </button>
          )}
        </ShortcutAffordance>

        <div className="h-3.5 w-px bg-[var(--border-subtle)]" />

        <button
          type="button"
          onClick={() => setFollowActive(!followActive)}
          className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] transition ${
            followActive
              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
              : 'text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Crosshair className="h-3.5 w-3.5" />
          <span>{t('canvas.follow')}</span>
        </button>

        <div className="h-3.5 w-px bg-[var(--border-subtle)]" />

        <button
          type="button"
          onClick={() => void zoomOut({ duration: 180 })}
          aria-label={t('canvas.zoomOut')}
          className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void zoomIn({ duration: 180 })}
          aria-label={t('canvas.zoomIn')}
          className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void fitView({ padding: 0.2, duration: 280 })}
          aria-label={t('canvas.fitView')}
          className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      <EdgePopover canvasSize={canvasSize} />
      <NodeComposerDialog />
      <ToolWorkbenchDialog />

      {nodeMenu && (
        <ContextMenu
          x={nodeMenu.x}
          y={nodeMenu.y}
          openingEvent={nodeMenu.openingEvent}
          items={nodeContextMenuItems}
          onClose={() => setNodeMenu((current) => dismissContextMenu(current, nodeMenu))}
        />
      )}

      <ConfirmDialog
        open={Boolean(pendingDeleteNodeId)}
        title={t('canvas.deleteNodeTitle')}
        description={t('canvas.deleteNodeDesc')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setPendingDeleteNodeId(null)}
        onConfirm={() => {
          if (!pendingDeleteNodeId || !activeTaskId) return;
          const targetId = pendingDeleteNodeId;
          setPendingDeleteNodeId(null);
          void apiClient
            .deleteNode(activeTaskId, targetId)
            .then(() => {
              selectNode(null);
              notify(t('canvas.deleteNode'), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Failed to delete node', {
                kind: 'error',
              }),
            );
        }}
      />
    </div>
  );

  return (
    <CanvasWorkspace floatingAssistant={floatingAssistant} inspector={inspector} placement={inspectorPlacement}>
      {canvas}
    </CanvasWorkspace>
  );
}

export function LiveCanvas({ floatingAssistant }: LiveCanvasProps = {}) {
  return (
    <ReactFlowProvider>
      <InnerLiveCanvas floatingAssistant={floatingAssistant} />
    </ReactFlowProvider>
  );
}
