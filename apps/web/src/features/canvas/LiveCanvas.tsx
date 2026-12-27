import { deferUnclaimedKeyboardActivation } from '../../subsystems/keybindings/browser-host';
import { canvasEdgeTargetNames, edgeInspectionAriaDescriptions, edgeOriginInCanvas, isCanvasEdgeWrapper, isPlainEdgeInspectionKey } from './edge-inspection-key';
import { isProtectedEditorKey } from '../../components/ui/editor-composition';
import './canvas-controls.css';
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
  Loader2,
  Play,
  Plus,
  RotateCcw,
  Settings2,
  Trash2,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { DELETE_SELECTION_COMMAND_ID } from './delete-selection';
import { usePendingNodeDeletion } from './node-delete-actions';
import { invokeShortcutCommand } from '../../subsystems/keybindings/runtime';
import { hasOpenDialogs } from '../../components/ui/dialog-layer';
import {
  ContextMenu, contextMenuOpening, dismissContextMenu, isContextMenuKey,
  type ContextMenuGroup, type ContextMenuItem, type ContextMenuOpening,
} from '../../components/ui/ContextMenu';
import { ActionButton } from '../../components/ui/ActionButton';
import { apiClient, ChatTaskInstanceChangedError } from '../../services/api-client';
import { isChatTaskInstanceConflicted, markChatTaskInstanceConflict, useChatTaskInstanceConflict } from '../chat/chat-task-instance-conflict';
import { captureOrdinarySend, sendOrdinaryChat, type OrdinaryRetry } from '../chat/ordinary-send';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { EdgePopover } from '../inspector/EdgePopover';
import { captureReviewStartAttempt, rerunWithReviewInputFeedback } from '../inspector/review-document-start-notice';
import { OpenChatAction } from '../chat/OpenChatAction';
import { CanvasWorkspace } from './CanvasWorkspace';
import { useCanvasCameraMotion } from './canvas-camera-motion';
import { CanvasZoomActions } from './CanvasZoomActions';
import { AutoLayoutAction } from './AutoLayoutAction';
import { useExplicitAutoLayoutFit } from './use-explicit-auto-layout-fit';
import { CANVAS_ZOOM, clampCanvasZoom } from './canvas-zoom';
import { isCanvasNodeControlTarget, protectCanvasNodeControlKey } from './canvas-node-interaction';
import { didInspectorVisitChange, fitAnchoredInspector, FLOATING_ASSISTANT_RESERVE, inspectorPlacementScope, inspectorViewportFrame, needsViewportInspectorDock, type InspectorPlacement } from './canvas-inspector-placement';
import { NodePopover } from '../inspector/NodePopover';
import { canvasFileDropPolicy, carriesCanvasFiles, containsDroppedDirectory, prepareCanvasDrop, canvasDropErrorMessage } from './canvas-file-drop';
import { ContextEdge, type ContextFlowEdge, type ContextFlowEdgeData } from './ContextEdge';
import { reviewDocumentEdgeLabels, reviewDocumentEdgePresentation } from './review-document-edge-presentation';
import { NodeComposerDialog } from './NodeComposerDialog';
import { NodeRoleIcon } from './nodes/NodePrimitives';
import { useCanvasNodeAction } from './nodes/use-canvas-node-action';
import { canvasNodeTargetName } from './node-action-target';
import { retainedControlledNodeMeasurement } from './controlled-node-measurement';
import { captureCanvasTaskSession, captureCanvasTaskVisit, isCurrentCanvasTaskSession, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';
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
      Number.isFinite(parsed.zoom) && parsed.zoom > 0
    ) {
      return { ...parsed, zoom: clampCanvasZoom(parsed.zoom) };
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

type LiveCanvasProps = { floatingAssistant?: import('react').ReactNode; onNavigationOverlap?: (scope: string | null) => void; revealedNavigationScope?: string | null };

function InnerLiveCanvas({ floatingAssistant, onNavigationOverlap, revealedNavigationScope = null }: LiveCanvasProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const { getZoom, setViewport, screenToFlowPosition } =
    useReactFlow();

  const flowStore = useStoreApi<SemanticFlowNode, ContextFlowEdge>();
  const { zoomBy, fit, center, forget: forgetCameraMotion, interrupt: interruptCameraMotion } = useCanvasCameraMotion();
  useExplicitAutoLayoutFit(forgetCameraMotion);
  const marquee = useRef<{
    opening: BoxMoveSelection;
    pointerId: number | null;
    frame?: { rect: { x: number; y: number; width: number; height: number }; transform: [number, number, number] };
  } | null>(null);
  const lastPointer = useRef<number | null>(null);
  const boxDrag = useRef<BoxMoveDrag | null>(null);
  const singleArrow = useRef<{ event: KeyboardEvent; nodeId: string } | null>(null);
  const [boxPreview, setBoxPreview] = useState<Record<string, Position> | null>(null);
  const [measurementRevision, setMeasurementRevision] = useState(0);
  const openSettings = useLayoutStore((s) => s.openSettings);

  const containerRef = useRef<HTMLDivElement>(null);
  const tap = useRef<{ start?: { x: number; y: number; time: number }; previous?: { x: number; y: number; time: number }; doubledAt?: number }>({});
  const paneTarget = (target: EventTarget | null) => target instanceof Element && target.classList.contains('react-flow__pane');
  const zoomPaneAt = (clientX: number, clientY: number, factor = 2) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    useGraphStore.getState().cancelExplicitAutoLayoutFit();
    useGraphStore.getState().setFollowActive(false);
    zoomBy(factor, 250, { x: clientX - rect.left, y: clientY - rect.top });
  };
  const nodeInspectionRef = useRef<HTMLDivElement>(null);
  const edgeInspectionRef = useRef<HTMLDivElement>(null);
  const edgeInspection = useRef<{
    visit: CanvasTaskVisit; edgeId: string; origin: SVGGElement;
    awaitingFocus: boolean; closingFocus?: Element;
  } | null>(null);
  const [focusedEdgeId, setFocusedEdgeId] = useState<string | null>(null);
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
  const [workspaceSize, setWorkspaceSize] = useState(canvasSize);
  const [canvasFrame, setCanvasFrame] = useState({ top: 0, left: 0, viewportWidth: 0 });
  const restoredViewportTaskRef = useRef<string | null>(null);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeTask = useGraphStore((s) => s.activeTask);
  const instanceBlocked = useChatTaskInstanceConflict(activeTask);
  const taskVisit = useGraphStore((s) => s.getTaskVisit());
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
  const viewportDock = inspectorDocked && needsViewportInspectorDock(workspaceSize);
  const viewportFrame = inspectorViewportFrame(canvasFrame.viewportWidth, canvasFrame.left);
  const hasSelectedEdge = Boolean(selectedEdgeId && graph?.edges.some(edge => edge.id === selectedEdgeId));
  const floatingFit = fitAnchoredInspector(canvasSize, { width: 392, height: 448 }, floatingAssistant ? FLOATING_ASSISTANT_RESERVE : 0);
  const coveringInspector = !loadingTask && viewportFrame.overlapsNavigation &&
    (Boolean(placementScope) && (viewportDock || (!inspectorDocked && floatingFit.mode === 'viewport')) ||
      hasSelectedEdge && floatingFit.mode === 'viewport');
  const navigationScope = coveringInspector && activeTask && graph
    ? JSON.stringify([activeTask.id, activeTask.createdAt, graph.id, graph.createdAt, taskVisit,
      placementScope ? 'node' : 'edge', placementScope ? selectedNodeId : selectedEdgeId]) : null;
  useLayoutEffect(() => {
    onNavigationOverlap?.(navigationScope);
    return () => onNavigationOverlap?.(null);
  }, [onNavigationOverlap, navigationScope]);
  const hideInspectorForNavigation = Boolean(navigationScope && revealedNavigationScope === navigationScope);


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
  // Edge keyboard inspection focuses the actual product inspector, not
  // XYFlow's internal uncontrolled selection. Return only on an explicit
  // keyboard dismissal and only while that exact visit/focus still owns it.
  useLayoutEffect(() => {
    const request = edgeInspection.current;
    if (!request) return;
    const current = useGraphStore.getState(), route = useLayoutStore.getState().route;
    if (route.kind !== 'task' || route.taskId !== request.visit.taskId ||
        !isCurrentCanvasTaskVisit(request.visit, current) || !graph?.edges.some(edge => edge.id === request.edgeId)) {
      edgeInspection.current = null; return;
    }
    if (selectedEdgeId === request.edgeId && request.awaitingFocus) {
      request.awaitingFocus = false;
      edgeInspectionRef.current?.focus({ preventScroll: true });
      return;
    }
    if (selectedEdgeId === request.edgeId) return;
    edgeInspection.current = null;
    if (!request.closingFocus || selectedEdgeId || selectedNodeId || !request.origin.isConnected ||
        request.origin.getAttribute('data-id') !== request.edgeId || !document.hasFocus() ||
        document.visibilityState !== 'visible' ||
        (document.activeElement !== request.closingFocus && document.activeElement !== document.body)) return;
    const canvasBounds = containerRef.current?.getBoundingClientRect();
    if (canvasBounds && getComputedStyle(request.origin).visibility === 'visible' &&
        edgeOriginInCanvas(request.origin.getBoundingClientRect(), canvasBounds)) request.origin.focus({ preventScroll: true });
  }, [activeTaskId, taskVisit, loadingTask, graph, selectedEdgeId, selectedNodeId]);

  const prepareEdgeFocusReturn = (target: EventTarget | null) => {
    const request = edgeInspection.current;
    if (!request || request.edgeId !== selectedEdgeId || !(target instanceof Node) ||
        !edgeInspectionRef.current?.contains(target) || !document.activeElement) return;
    request.closingFocus = document.activeElement;
    // Escape may be configured for another command. Do not arm a future
    // unrelated dismissal if this particular keyboard event didn't close it.
    window.setTimeout(() => {
      if (edgeInspection.current === request && useGraphStore.getState().selectedEdgeId === request.edgeId) {
        delete request.closingFocus;
      }
    }, 0);
  };

  const setFollowActive = useGraphStore((s) => s.setFollowActive);
  const setNodeUserPosition = useGraphStore((s) => s.setNodeUserPosition);
  const flushPersistedPositions = useGraphStore((s) => s.flushPersistedPositions);
  const runAutoLayout = useGraphStore((s) => s.runAutoLayout);
  const setPlanningPending = useGraphStore((s) => s.setPlanningPending);
  const openNodeComposer = useGraphStore((s) => s.openNodeComposer);

  const [nodeMenu, setNodeMenu] = useState<(ContextMenuOpening & { nodeId: string; visit: CanvasTaskVisit }) | null>(null);
  const currentNodeMenu = useGraphStore(state => nodeMenu && isCurrentCanvasTaskVisit(nodeMenu.visit, state) ? nodeMenu : null);
  const { pending: nodeMenuForkPending, run: forkMenuNode } = useCanvasNodeAction(currentNodeMenu?.nodeId, 'fork', isZh);
  const [paneCreateMenu, setPaneCreateMenu] = useState<(ContextMenuOpening & {
    flowPos: Position;
    visit: number;
    taskId: string;
    graphIdentity: NodeInspectionGraphIdentity;
  }) | null>(null);
  const nodeMenuDeletePending = usePendingNodeDeletion(currentNodeMenu?.nodeId);
  const [retryingPlan, setRetryingPlan] = useState(false);

  const hasNodes = Boolean(graph && graph.nodes.length > 0);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);

  // Measure live canvas bounds for 4-direction smart popover placement (works across empty -> non-empty transition)
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const workspace = el.closest<HTMLElement>('.orkeva-canvas-workspace');
    const update = () => {
      setCanvasSize({ width: el.clientWidth, height: el.clientHeight });
      const bounds = el.getBoundingClientRect();
      setCanvasFrame({ top: bounds.top, left: bounds.left, viewportWidth: window.innerWidth });
      if (workspace) setWorkspaceSize({ width: workspace.clientWidth, height: workspace.clientHeight });
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    if (workspace) obs.observe(workspace);
    window.addEventListener('resize', update);
    return () => { obs.disconnect(); window.removeEventListener('resize', update); };
  }, [hasNodes]);

  // Restore saved viewport when switching tasks
  useEffect(() => {
    if (!activeTaskId || !graph || graph.nodes.length === 0) return;
    if (restoredViewportTaskRef.current === activeTaskId) return;
    restoredViewportTaskRef.current = activeTaskId;
    const saved = loadSavedViewport(activeTaskId);
    if (saved) {
      forgetCameraMotion();
      void setViewport(saved, { duration: 0 });
    }
  }, [activeTaskId, graph, setViewport, forgetCameraMotion]);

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
      center(pos.x + 140 + drawerOffsetPx / currentZoom, pos.y + 76, currentZoom, 420);
    }, 80);
    return () => clearTimeout(timer);
  }, [followActive, lastActiveNodeId, center, getZoom]);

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
    const measurementVisit: CanvasTaskVisit | undefined = !loadingTask && activeTaskId === graph.taskId
      ? { taskId: graph.taskId, visit: taskVisit, graphId: graph.id, graphCreatedAt: graph.createdAt }
      : undefined;
    const prior = flowStore.getState().nodeLookup;
    return graph.nodes.map((n) => {
      const measured = retainedControlledNodeMeasurement(prior.get(n.id), measurementVisit, n);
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
        ariaLabel: canvasNodeTargetName(graph.nodes, n, isZh),
        position: boxPreview?.[n.id] ?? layoutPositions[n.id] ?? n.position,
        selected: n.id === selectedNodeId || moveNodeIds.has(n.id),
        className: moveNodeIds.has(n.id) ? 'orkeva-box-move-node' : undefined,
        zIndex: isGroup ? -1 : 0,
        ...(measured ? { measured } : {}),
        data: { node: n, measurementVisit, highlightState, isShaking: Boolean(shakingNodes[n.id]) },
      };
    });
  }, [graph, activeTaskId, taskVisit, loadingTask, flowStore, measurementRevision, boxPreview, layoutPositions, selectedNodeId, moveNodeIds, upstreamChain, shakingNodes, isZh]);

  const flowEdges: ContextFlowEdge[] = useMemo(() => {
    if (!graph) return [];
    const edgeNames = canvasEdgeTargetNames(graph, isZh);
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
        ariaLabel: edgeNames.get(e.id) + (reviewLabel ? (isZh ? '；' : '; ') + reviewLabel : ''),
        domAttributes: {
          'aria-current': selectedEdgeId === e.id ? 'true' : undefined,
          onKeyDown: event => {
            // XYFlow's documented domAttributes overrides its built-in
            // onKeyDown, which only writes internal selection. Use our one
            // visible graph selection instead, after registered shortcuts.
            const target = event.currentTarget;
            if (target !== event.target || !isCanvasEdgeWrapper(target) ||
                document.activeElement !== target || !event.nativeEvent.isTrusted ||
                !isPlainEdgeInspectionKey(event.nativeEvent)) return;
            const visit = captureCanvasTaskVisit(useGraphStore.getState());
            if (!visit || visit.taskId !== graph.taskId || visit.graphId !== graph.id ||
                visit.graphCreatedAt !== graph.createdAt || visit.visit !== taskVisit) return;
            const native = event.nativeEvent;
            deferUnclaimedKeyboardActivation(native, () => {
              const current = useGraphStore.getState(), route = useLayoutStore.getState().route;
              if (document.activeElement !== target || !target.isConnected || route.kind !== 'task' ||
                  route.taskId !== visit.taskId || !isCurrentCanvasTaskVisit(visit, current) ||
                  !current.graph?.edges.some(edge => edge.id === e.id && edge.source === e.source && edge.target === e.target)) return;
              native.preventDefault();
              if (native.repeat) return;
              keyboardInspection.current = null;
              setPaneCreateMenu(null); setNodeMenu(null);
              edgeInspection.current = { visit, edgeId: e.id, origin: target, awaitingFocus: current.selectedEdgeId !== e.id };
              if (current.selectedEdgeId === e.id) edgeInspectionRef.current?.focus({ preventScroll: true });
              else selectEdge(e.id);
            });
          },
        },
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
  }, [graph, activeTaskId, selectedEdgeId, selectedNodeId, upstreamChain, nodesById, pulsingEdges, staleEdges, isZh, taskVisit, selectEdge]);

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
      let measurementChanged = false;
      const visit = captureCanvasTaskVisit(state) ?? undefined;
      for (const change of changes) {
        if (change.type === 'dimensions' && change.dimensions) {
          // React Flow already measured the real DOM and updated its internal
          // node. Publish this presentation-only change to the controlled
          // projection as well (the minimap reads controlled userNode).
          const internal = flowStore.getState().nodeLookup.get(change.id);
          const node = state.graph?.nodes.find(item => item.id === change.id);
          const measured = node && retainedControlledNodeMeasurement(internal, visit, node);
          const prior = internal?.internals.userNode.measured;
          if (measured && (measured.width !== prior?.width || measured.height !== prior?.height)) measurementChanged = true;
          continue;
        }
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
      if (measurementChanged) setMeasurementRevision(revision => revision + 1);
    },
    [currentBoxDrag, retireBoxDrag, setNodeUserPosition, flowStore],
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

  const openPaneCreateMenu = (event: MouseEvent | KeyboardEvent) => {
    const target = containerRef.current;
    const current = useGraphStore.getState();
    if (!target || !activeTaskId || current.activeTaskId !== activeTaskId || current.loadingTask || !graph ||
        !isSameNodeInspectionGraph(current.graph, graph)) return false;
    const opening = contextMenuOpening(event, target);
    const rect = target.getBoundingClientRect();
    const triggerPoint = event.type === 'keydown' ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: opening.x, y: opening.y };
    keyboardInspection.current = null;
    setNodeMenu(null);
    setPaneCreateMenu({ ...opening, ...triggerPoint, flowPos: screenToFlowPosition(triggerPoint),
      visit: current.getTaskVisit(), taskId: activeTaskId, graphIdentity: { id: graph.id, createdAt: graph.createdAt } });
    return true;
  };

  const isCurrentPaneCreate = (opening: NonNullable<typeof paneCreateMenu>) => {
    const current = useGraphStore.getState();
    return current.activeTaskId === opening.taskId && current.getTaskVisit() === opening.visit && !current.loadingTask &&
      isSameNodeInspectionGraph(current.graph, opening.graphIdentity);
  };

  const paneCreateGroups = (opening: NonNullable<typeof paneCreateMenu>): ContextMenuGroup[] => NODE_FAMILIES.map(family => ({
    id: family.id,
    label: isZh ? family.labelZh : family.labelEn,
    items: family.types.map(type => {
      const meta = NODE_TYPE_META[type];
      return {
        id: type,
        label: isZh ? meta.labelZh : meta.labelEn,
        icon: <span style={{ color: meta.accentHex }}><NodeRoleIcon type={type} className="h-3.5 w-3.5" /></span>,
        onSelect: () => {
          if (!isCurrentPaneCreate(opening)) return;
          openNodeComposer({ mode: 'standalone', position: opening.flowPos, defaultType: type });
        },
      };
    }),
  }));

  const handleRetryPlanning = async () => {
    if (!activeTaskId || activeTask?.id !== activeTaskId || !graph?.rootGoal || retryingPlan || isChatTaskInstanceConflicted(activeTask)) return;
    const isCurrent = () => {
      const state = useGraphStore.getState();
      return !state.loadingTask && state.activeTaskId === activeTaskId &&
        state.activeTask?.createdAt === activeTask.createdAt && state.getTaskVisit() === taskVisit;
    };
    if (!isCurrent()) return;
    setRetryingPlan(true);
    setPlanningPending(activeTaskId);
    try {
      const scope = captureOrdinarySend(useGraphStore.getState());
      if (!scope || !isCurrent()) return;
      const key = JSON.stringify([scope.taskId, scope.createdAt]);
      const tasks = useTaskStore.getState();
      if (tasks.hasConfirmedList) for (const [storedKey, item] of planningRetries) {
        if (![...tasks.tasks, ...tasks.archivedTasks].some(task => task.id === item.retry.taskId && task.createdAt === item.retry.createdAt)) {
          planningRetries.delete(storedKey);
        }
      }
      const previous = planningRetries.get(key);
      const retry = previous?.graphId === graph.id && previous.graphCreatedAt === graph.createdAt &&
        previous.rootGoal === graph.rootGoal ? previous.retry : undefined;
      if (previous && !retry) planningRetries.delete(key);
      const result = await sendOrdinaryChat(scope, { content: graph.rootGoal, attachments: [], selectedNodeId: null }, retry);
      if (result.retry) planningRetries.set(key, { graphId: graph.id, graphCreatedAt: graph.createdAt, rootGoal: graph.rootGoal, retry: result.retry });
      else if (result.accepted) planningRetries.delete(key);
      if (isCurrent() && (!result.accepted || result.recordedOnly)) notify(
        result.recordedOnly ? (isZh ? '规划请求已记录，回复尚未确认。请查看对话。' : 'Planning request recorded; check the conversation for its reply.')
          : (isZh ? '规划请求未获确认。请检查对话后重试。' : 'Planning request unconfirmed. Check the conversation before retrying.'),
        { kind: result.accepted ? 'warning' : 'error', announce: true },
      );
    } catch (err) {
      if (err instanceof ChatTaskInstanceChangedError) markChatTaskInstanceConflict(activeTask);
      else if (isCurrent()) notify(err instanceof Error ? err.message : 'Failed to retry planning', { kind: 'error' });
    } finally {
      if (isCurrent()) {
        setRetryingPlan(false);
        setPlanningPending(null);
      }
    }
  };

  const nodeContextMenuItems: ContextMenuItem[] = useMemo(() => {
    if (!currentNodeMenu || !activeTaskId) return [];
    const target = nodesById.get(currentNodeMenu.nodeId);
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
      disabled: nodeMenuForkPending,
      onSelect: () => forkMenuNode(canvasNodeTargetName(graph?.nodes, target, isZh)),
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
        disabled: nodeMenuDeletePending,
        onSelect: () => {
          if (!isCurrentCanvasTaskVisit(currentNodeMenu.visit, useGraphStore.getState())) return;
          void invokeShortcutCommand(DELETE_SELECTION_COMMAND_ID, { args: { kind: 'node', taskId: currentNodeMenu.visit.taskId, nodeId: target.id } });
        },
      });
    }
    return items;
  }, [activeTaskId, currentNodeMenu, forkMenuNode, graph, isZh, nodeMenuForkPending, nodeMenuDeletePending, nodesById, openNodeComposer, t]);

  const isPlanning =
    graph?.status === 'planning' ||
    (activeTaskId != null && planningPendingTaskId === activeTaskId);

  const dropPolicy = (e: React.DragEvent<HTMLDivElement>, placement: 'canvas' | InspectorPlacement) =>
    e.defaultPrevented ? 'native' : canvasFileDropPolicy(e.currentTarget, e.target, carriesCanvasFiles(e.dataTransfer),
      placement, hasOpenDialogs());

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>, placement: 'canvas' | InspectorPlacement = 'canvas') => {
    const policy = dropPolicy(e, placement);
    if (policy === 'native') return;
    e.preventDefault();
    if (policy === 'block-file') e.dataTransfer.dropEffect = 'none';
  };

  const handleDropFiles = async (e: React.DragEvent<HTMLDivElement>, useDefaultPos = false,
    placement: 'canvas' | InspectorPlacement = 'canvas') => {
    const policy = dropPolicy(e, placement);
    if (policy === 'native') return;
    e.preventDefault();
    e.stopPropagation();
    if (policy !== 'canvas') return;
    const origin = captureCanvasTaskSession(useGraphStore.getState());
    if (!origin || origin.taskId !== activeTaskId) return;
    const current = () => {
      const route = useLayoutStore.getState().route;
      return route.kind === 'task' && route.taskId === origin.taskId && isCurrentCanvasTaskSession(origin, useGraphStore.getState());
    };
    if (!current()) return;
    const files = Array.from(e.dataTransfer.files);
    const reject = (reason: Parameters<typeof canvasDropErrorMessage>[0]) =>
      notify(canvasDropErrorMessage(reason, isZh), { kind: 'error', announce: true });
    if (containsDroppedDirectory(e.dataTransfer)) { reject('invalid-selection'); return; }
    if (!files.length) return;

    const dropFlowPos = useDefaultPos
      ? { x: 160, y: 180 }
      : screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const prepared = await prepareCanvasDrop(files);
    if (!current()) return;
    if ('reason' in prepared) { reject(prepared.reason); return; }

    for (let i = 0; i < prepared.files.length; i++) {
      if (!current()) return;
      const { file: f, mime, text } = prepared.files[i]!;
      const isImg = mime.startsWith('image/');
      const isVid = mime.startsWith('video/');
      const isAud = mime.startsWith('audio/');

      try {
        if (text !== undefined) {
          await apiClient.createNode(origin.taskId, {
            title: f.name,
            type: 'artifact',
            nodeKind: 'artifact',
            position: { x: dropFlowPos.x + i * 40, y: dropFlowPos.y + i * 40 },
            artifactEntity: {
              kind: 'document',
              content: text,
              fileName: f.name,
              mimeType: mime,
              revisions: [
                {
                  id: `rev_${Date.now().toString(36)}`,
                  version: 1,
                  createdAt: Date.now(),
                  editedBy: 'user',
                  content: text,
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
          if (!current()) return;
          const { asset } = await apiClient.uploadTaskAsset(origin.taskId, {
            dataUrl,
            fileName: f.name,
            mimeType: mime,
          });
          if (!current()) return;
          await apiClient.createNode(origin.taskId, {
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
        if (current()) notify(`${isZh ? '已拖入素材节点' : 'Dropped asset'}: ${f.name}`, { kind: 'success', announce: true });
      } catch {
        if (current()) notify(`${isZh ? '无法导入文件' : 'Could not import file'}: ${f.name}`, { kind: 'error', announce: true });
      }
    }
  };

  if (!graph || graph.nodes.length === 0) {
    const canvas = (
      <div
        ref={containerRef}
        data-canvas-workspace-surface
        onDragOver={e => handleDragOver(e)}
        onDrop={e => void handleDropFiles(e, true)}
        className="relative flex h-full w-full flex-col items-center justify-center gap-3 bg-[var(--bg-canvas)] px-6 text-center"
      >
        {graph?.planningError && (
          <div className="orkeva-dialog-in mb-2 max-w-[480px] rounded-2xl border border-rose-500/35 bg-[var(--bg-panel)] p-4 text-left shadow-[var(--shadow-popover)]">
            <div className="text-ui-12-5px font-semibold text-rose-500">
              {isZh ? '规划执行图失败' : 'Graph planning failed'}
            </div>
            <p className="mt-1 text-ui-12px leading-relaxed text-[var(--text-secondary)]">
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
            <span className="text-ui-13px font-medium text-[var(--text-primary)]">
              {t('canvas.planning')}
            </span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3">
            <div className="text-ui-14px font-medium text-[var(--text-primary)]">
              {t('canvas.emptyTitle')}
            </div>
            <p className="max-w-[340px] text-ui-12px leading-relaxed text-[var(--text-muted)]">
              {isZh
                ? '你可以直接新建代码节点、内容实体卡、活体终端/浏览器工具，拖入图片/文件，或让右侧总控助手为你规划编排。'
                : 'Add a node, drop files/images directly onto the canvas, or open Chat to orchestrate.'}
            </p>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
              <ActionButton label={t('canvas.addNode')} icon={<Plus className="h-3.5 w-3.5" />}
                variant="primary"
                size="sm"
                onClick={() =>
                  openNodeComposer({
                    mode: 'standalone',
                    position: { x: 140, y: 200 },
                    defaultType: 'code',
                  })
                } />
              <OpenChatAction variant="secondary" size="sm" />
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
      onDragOver={event => handleDragOver(event, inspectorPlacement)}
      onDrop={event => void handleDropFiles(event, false, inspectorPlacement)}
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
        viewportDock={viewportDock}
        canvasTop={canvasFrame.top}
        viewportFrame={viewportFrame}
        navigationHidden={hideInspectorForNavigation}
        onTogglePlacement={placementScope ? () => setDockedScope((current) =>
          current === placementScope ? null : placementScope) : undefined}
      />
    </div>
  );

  const canvas = (
    <div
      ref={containerRef}
      onDoubleClick={event => {
        if (!paneTarget(event.target) || event.defaultPrevented || event.button !== 0 || event.ctrlKey ||
            performance.now() - (tap.current.doubledAt ?? -Infinity) < 500) return;
        zoomPaneAt(event.clientX, event.clientY, event.shiftKey ? 0.5 : 2);
      }}
      onTouchStartCapture={event => {
        const point = event.touches[0];
        if (event.touches.length !== 1 || !point || !paneTarget(event.target)) { tap.current.start = undefined; tap.current.previous = undefined; return; }
        tap.current.start = { x: point.clientX, y: point.clientY, time: performance.now() };
      }}
      onTouchMoveCapture={event => {
        const point = event.touches[0], start = tap.current.start;
        if (!start || !point || event.touches.length !== 1 || Math.hypot(point.clientX - start.x, point.clientY - start.y) > 10) {
          tap.current.start = undefined;
          tap.current.previous = undefined;
        }
      }}
      onTouchEndCapture={event => {
        const start = tap.current.start;
        tap.current.start = undefined;
        if (!start || event.touches.length || performance.now() - start.time > 500) return;
        const previous = tap.current.previous;
        if (previous && start.time - previous.time <= 500 && Math.hypot(start.x - previous.x, start.y - previous.y) <= 10) {
          tap.current.previous = undefined;
          tap.current.doubledAt = performance.now();
          zoomPaneAt(start.x, start.y);
        } else tap.current.previous = start;
      }}
      onTouchCancelCapture={() => { tap.current.start = undefined; tap.current.previous = undefined; }}
      data-canvas-workspace-surface
      role="region" aria-label={isZh ? '画布' : 'Canvas'} tabIndex={0}
      onFocusCapture={event => {
        if (event.target instanceof Element && event.target.matches('.react-flow__node[data-id]')) interruptCameraMotion();
        setFocusedEdgeId(isCanvasEdgeWrapper(event.target) ? event.target.getAttribute('data-id') : null);
      }}
      onBlurCapture={event => setFocusedEdgeId(isCanvasEdgeWrapper(event.relatedTarget) ? event.relatedTarget.getAttribute('data-id') : null)}
      onWheelCapture={event => {
        if (event.target instanceof Element && event.target.closest('.react-flow__minimap')) interruptCameraMotion();
      }}
      onPointerDownCapture={(event) => {
        if (event.target instanceof Element && event.target.closest('.react-flow__minimap')) interruptCameraMotion();
        edgeInspection.current = null;
        if (event.isPrimary) lastPointer.current = event.pointerId;
      }}
      onDragOver={e => handleDragOver(e)}
      onDrop={e => void handleDropFiles(e, false)}
      data-canvas-node-interaction=""
      onKeyDownCapture={(event) => {
        const target = event.target;
        if (protectCanvasNodeControlKey(event.currentTarget, target, event.key)) return;
        const openContext = isContextMenuKey(event.nativeEvent);
        if (openContext && target === event.currentTarget && openPaneCreateMenu(event.nativeEvent)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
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
        const openNodeMenu = openContext;
        if (
          (!openNodeMenu && !isNodeInspectionKey(event.nativeEvent)) || event.defaultPrevented ||
          !(target instanceof HTMLElement) || !target.matches('.react-flow__node[data-id]')
        ) return;
        const nodeId = target.dataset.id;
        const opened = useGraphStore.getState();
        if (!activeTaskId || opened.activeTaskId !== activeTaskId || opened.loadingTask || !graph ||
            !isSameNodeInspectionGraph(opened.graph, graph) || !nodeId || !nodesById.has(nodeId)) return;

        // Consume only keys on the node wrapper, not its buttons or editors.
        event.preventDefault();
        event.stopPropagation();
        setPaneCreateMenu(null);
        if (openNodeMenu) {
          keyboardInspection.current = null;
          selectNode(nodeId);
          const visit = captureCanvasTaskVisit(opened);
          if (visit) setNodeMenu({ ...contextMenuOpening(event.nativeEvent, target), nodeId, visit });
          return;
        }
        setNodeMenu(null);
        keyboardInspection.current = {
          taskId: activeTaskId, graphIdentity: { id: graph.id, createdAt: graph.createdAt },
          nodeId, origin: target, awaitingFocus: nodeId !== selectedNodeId, returningFocus: false,
        };
        if (nodeId === selectedNodeId) nodeInspectionRef.current?.focus({ preventScroll: true });
        else selectNode(nodeId);
      }}
      className="@container/orkeva-canvas relative h-full w-full overflow-hidden bg-[var(--bg-canvas)] select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]"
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
        onNodeDoubleClick={(event, node) => {
          // One card-level workbench opener. Inner actions keep the double-click they own.
          if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) ||
              isCanvasNodeControlTarget(event.target)) return;
          const target = nodesById.get(node.id);
          if (target && (target.nodeKind === 'tool' || target.toolConfig)) {
            openToolWorkbench(target.id);
          }
        }}
        onNodeContextMenu={(e, node) => {
          e.preventDefault();
          const visit = captureCanvasTaskVisit(useGraphStore.getState());
          if (!visit) return;
          setPaneCreateMenu(null);
          selectNode(node.id);
          setNodeMenu({ ...contextMenuOpening(e.nativeEvent, e.currentTarget instanceof HTMLElement ? e.currentTarget : null),
            nodeId: node.id, visit });
        }}
        onPaneContextMenu={(event) => {
          if (openPaneCreateMenu('nativeEvent' in event ? event.nativeEvent : event)) event.preventDefault();
        }}
        onPaneClick={() => {
          keyboardInspection.current = null;
          selectNode(null);
          selectEdge(null);
          setNodeMenu(null);
          setPaneCreateMenu(null);
        }}
        onMoveStart={(evt) => {
          if (evt) {
            forgetCameraMotion();
            useGraphStore.getState().cancelExplicitAutoLayoutFit();
            if (followActive) setFollowActive(false);
          }
        }}
        onMoveEnd={(_, viewport) => {
          saveViewport(activeTaskId, viewport);
        }}
        minZoom={CANVAS_ZOOM.min}
        maxZoom={CANVAS_ZOOM.max}
        defaultViewport={{ x: 64, y: 96, zoom: 0.9 }}
        zoomOnDoubleClick={false}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={null}
        // Space is pan activation everywhere except the real focused edge,
        // where it is a local inspection key after shortcut arbitration.
        panActivationKeyCode={focusedEdgeId && graph?.edges.some(edge => edge.id === focusedEdgeId) ? null : 'Space'}
        ariaLabelConfig={{ ...nodeInspectionAriaLabels[locale], 'edge.a11yDescription.default': edgeInspectionAriaDescriptions[locale] }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.15} color="var(--canvas-dot)" />
        {canvasSettings?.showMiniMap !== false && (
          <MiniMap
            position="bottom-left"
            className="orkeva-canvas-minimap"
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
            <span className="text-ui-12px font-medium text-[var(--text-primary)]">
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
                <div className="text-ui-13px font-semibold text-[var(--text-primary)]">
                  {t('canvas.planningFailed')}
                </div>
                <p className="mt-1 text-ui-12px leading-relaxed text-[var(--text-secondary)]">
                  {graph.planningError}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {graph.planningErrorCode === 'NO_MODEL_CONFIGURED' && (
                    <ActionButton label={t('composer.configureModel')} icon={<Settings2 className="h-3 w-3" />}
                      variant="primary"
                      size="xs"
                      onClick={() => openSettings('providers')} />
                  )}
                  <ActionButton label={t('canvas.retryPlanning')} icon={<RotateCcw className="h-3 w-3" />}
                    variant="secondary"
                    size="xs"
                    disabled={retryingPlan || instanceBlocked}
                    onClick={() => void handleRetryPlanning()} />
                  <OpenChatAction variant="ghost" size="xs" />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {paneCreateMenu && isCurrentPaneCreate(paneCreateMenu) && (
        <ContextMenu {...paneCreateMenu} label={t('canvas.createNodeHere')} keepOpenOnTrigger={false}
          groups={paneCreateGroups(paneCreateMenu)}
          onClose={() => setPaneCreateMenu(current => dismissContextMenu(current, paneCreateMenu))} />
      )}

      {hasMoveSelection && (
        <div role="status" className="pointer-events-none absolute bottom-16 left-1/2 z-20 -translate-x-1/2 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1.5 text-ui-12px text-[var(--text-primary)]">
          {t('canvas.boxMoveCount', { count: moveNodeIds.size })}
        </div>
      )}

      <div className="orkeva-canvas-controls absolute right-3.5 bottom-3.5 z-20 flex flex-wrap items-center justify-end gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-popover)]">
        <ActionButton label={t('canvas.addNode')} variant="ghost" size="xs" touchTarget="comfortable"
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
          }}>
          <Plus className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
          <span>{t('canvas.addNode')}</span>
        </ActionButton>

        <span aria-hidden="true" className="hidden h-3.5 w-px bg-[var(--border-subtle)] @min-[420px]/orkeva-canvas:inline" />

        <AutoLayoutAction />

        <span aria-hidden="true" className="hidden h-3.5 w-px bg-[var(--border-subtle)] @min-[420px]/orkeva-canvas:inline" />

        <ActionButton label={t('canvas.follow')} aria-pressed={followActive} variant="ghost" size="xs"
          touchTarget="comfortable" onClick={() => setFollowActive(!followActive)}
          className="aria-pressed:bg-[var(--bg-active)] aria-pressed:text-[var(--text-primary)]">
          <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{t('canvas.follow')}</span>
        </ActionButton>

        <span aria-hidden="true" className="hidden h-3.5 w-px bg-[var(--border-subtle)] @min-[420px]/orkeva-canvas:inline" />

        <CanvasZoomActions zoomBy={zoomBy} fit={fit} />
      </div>

      <EdgePopover canvasSize={canvasSize} canvasTop={canvasFrame.top} viewportFrame={viewportFrame} navigationHidden={hideInspectorForNavigation} focusTargetRef={edgeInspectionRef} onBeforeKeyboardClose={prepareEdgeFocusReturn}
        onEscapeKey={event => {
          if (event.key === 'Escape' && !event.repeat && !event.defaultPrevented && !isProtectedEditorKey(event.nativeEvent) &&
              !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) prepareEdgeFocusReturn(event.target);
        }} />
      <NodeComposerDialog />
      <ToolWorkbenchDialog />

      {currentNodeMenu && nodeContextMenuItems.length > 0 && (
        <ContextMenu
          x={currentNodeMenu.x}
          y={currentNodeMenu.y}
          openingEvent={currentNodeMenu.openingEvent}
          returnFocus={currentNodeMenu.returnFocus}
          label={t('kb.actions') + ': ' + nodesById.get(currentNodeMenu.nodeId)?.title}
          items={nodeContextMenuItems}
          onClose={() => setNodeMenu((current) => dismissContextMenu(current, currentNodeMenu))}
        />
      )}


    </div>
  );

  return (
    <CanvasWorkspace floatingAssistant={floatingAssistant} inspector={inspector} placement={inspectorPlacement} viewportDock={viewportDock}>
      {canvas}
    </CanvasWorkspace>
  );
}

const planningRetries = new Map<string, { graphId: string; graphCreatedAt: number; rootGoal: string; retry: OrdinaryRetry }>();

export function LiveCanvas(props: LiveCanvasProps = {}) {
  return (
    <ReactFlowProvider>
      <InnerLiveCanvas {...props} />
    </ReactFlowProvider>
  );
}
