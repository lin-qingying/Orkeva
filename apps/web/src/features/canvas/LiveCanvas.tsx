import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type NodeChange,
  type Viewport,
} from '@xyflow/react';
import { getUpstreamContextChain } from '@orkeva/core';
import type { NodeType } from '@orkeva/shared';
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
import { ContextMenu, type ContextMenuItem } from '../../components/ui/ContextMenu';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { EdgePopover } from '../inspector/EdgePopover';
import { NodePopover } from '../inspector/NodePopover';
import { ContextEdge, type ContextFlowEdge, type ContextFlowEdgeData } from './ContextEdge';
import { editorCurrent, requireEditor, sameEditorOwner, useEditorOrigin, afterEditorRead } from './editorOrigin';
import { NodeComposerDialog } from './NodeComposerDialog';
import { NodeRoleIcon } from './nodes/NodePrimitives';
import { OrkevaNodeRouter, type SemanticFlowNode } from './nodes/OrkevaNodeRouter';
import { createCanvasGestures, type CanvasGesturePreview } from './canvasGesture';
import { CanvasGestureContext } from './canvasGestureContext';
import { ToolWorkbenchDialog } from './ToolWorkbenchDialog';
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

function InnerLiveCanvas() {
  const origin = useEditorOrigin();
  const versioned = useGraphStore(s => s.canvasSync !== null);
  const waiting = useGraphStore(s => s.canvasSync !== null && s.canvasSync.phase !== 'trusted');
  const drag = useRef<object | null>(null);
  const connecting = useRef(false);
  const mounted = useRef(true);
  const [preview, setPreview] = useState<CanvasGesturePreview>({ positions: {} });
  const [inspectorVisit, setInspectorVisit] = useState(0);
  const { t, locale } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const notifyCancel = useRef(() => notify(t('canvas.gestureCanceled'), { kind: 'info' }));
  notifyCancel.current = () => notify(t('canvas.gestureCanceled'), { kind: 'info' });
  const [gestures] = useState(() => createCanvasGestures({
    authority() {
      const s = useGraphStore.getState();
      if (!s.canvasLease || !sameEditorOwner(s.canvasLease)) return null;
      const state = s.canvasSync;
      if (state?.phase === 'trusted') return { phase: 'trusted', lease: s.canvasLease, graph: s.durableCanvasGraph };
      if (state?.phase === 'pending' && state.stage === 'snapshot' && state.lastTrusted)
        return { phase: 'pending', lease: s.canvasLease, graph: s.durableCanvasGraph };
      return null;
    },
    changed: value => { if (mounted.current) setPreview(value); },
    started: () => useGraphStore.getState().invalidateCanvasLayout(),
    canceled: () => notifyCancel.current(),
    dispatch({ positions, size }) {
      const s = useGraphStore.getState();
      if (!s.activeTaskId) return;
      for (const item of positions) s.setNodeUserPosition(item.id, item.position);
      if (positions.length) s.flushPersistedPositions();
      if (size) {
        void apiClient.updateNode(s.activeTaskId, size.id, { groupSize: size.value }).catch(() => notifyCancel.current());
      }
    },
  }));
  useLayoutEffect(() => {
    mounted.current = true;
    const offGraph = useGraphStore.subscribe((s, before) => {
      if (s.canvasSync && s.canvasSync.phase !== 'trusted') {
        connecting.current = false;
        if (before.canvasSync?.phase === 'trusted') {
          // A quick response can batch away the pending render. Invalidate
          // older menu/inspector confirmations on the store transition itself.
          setNodeMenu(null);
          setPaneCreateMenu(null);
          setPendingDeleteNodeId(null);
          setInspectorVisit(visit => visit + 1);
        }
      }
      gestures.refresh();
    });
    const offRoute = useLayoutStore.subscribe(gestures.refresh);
    const dismiss = () => gestures.cancelAll();
    window.addEventListener('blur', dismiss);
    return () => {
      window.removeEventListener('blur', dismiss);
      offGraph();
      offRoute();
      mounted.current = false;
      drag.current = null;
      gestures.cancelAll();
    };
  }, [gestures]);
  const capture = (e: React.SyntheticEvent) => {
    if (!editorCurrent(origin)) { e.preventDefault(); e.stopPropagation(); }
  };
  // Also covers portal dialogs; long-lived library gestures and async continuations
  // bind their own origin instead of relying on a mounted DOM element.
  const commands = versioned ? {
    onPointerDownCapture: capture, onMouseDownCapture: capture, onTouchStartCapture: capture,
    onClickCapture: capture, onDoubleClickCapture: capture, onSubmitCapture: capture,
    // Global navigation shortcuts still belong to DesktopShell; only stop
    // XYFlow's own keyboard movement at the frozen editor.
    onKeyDownCapture: (e: React.KeyboardEvent) => {
      if (e.key.startsWith('Arrow')) capture(e);
    },
    onBlurCapture: capture, onChangeCapture: capture,
    onDropCapture: capture, onContextMenuCapture: capture,
  } : {};
  const isZh = locale === 'zh-CN';
  const { setCenter, getZoom, zoomIn, zoomOut, fitView, setViewport, screenToFlowPosition } =
    useReactFlow();

  const openSettings = useLayoutStore((s) => s.openSettings);
  const setAssistantOpen = useLayoutStore((s) => s.setAssistantOpen);

  const containerRef = useRef<HTMLDivElement>(null);
  const [canvasSize, setCanvasSize] = useState({ width: 1000, height: 700 });
  const restoredViewportTaskRef = useRef<string | null>(null);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const canvasSettings = useSettingsStore((s) => s.settings?.canvas);
  const previousSpacing = useRef(canvasSettings?.layoutSpacing);
  const graph = useGraphStore(s => s.graph ?? s.canvasPresentation);
  const layoutPositions = useGraphStore((s) => s.layoutPositions);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const followActive = useGraphStore((s) => s.followActive);
  const lastActiveNodeId = useGraphStore((s) => s.lastActiveNodeId);
  const pulsingEdges = useGraphStore((s) => s.pulsingEdges);
  const staleEdges = useGraphStore((s) => s.staleEdges);
  const shakingNodes = useGraphStore((s) => s.shakingNodes);
  const planningPendingTaskId = useGraphStore((s) => s.planningPendingTaskId);

  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const setFollowActive = useGraphStore((s) => s.setFollowActive);
  const setNodeUserPosition = useGraphStore((s) => s.setNodeUserPosition);
  const flushPersistedPositions = useGraphStore((s) => s.flushPersistedPositions);
  const runAutoLayout = useGraphStore((s) => s.runAutoLayout);
  const setPlanningPending = useGraphStore((s) => s.setPlanningPending);
  const pushUndoEntry = useGraphStore((s) => s.pushUndoEntry);
  const openNodeComposer = useGraphStore((s) => s.openNodeComposer);

  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);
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
    if (versioned && waiting) return;
    const next = canvasSettings?.layoutSpacing;
    // A confirmed read remounts this editor with persisted coordinates. Mount
    // is not an explicit spacing change and must not replace a pending layout.
    if (next && (!versioned || previousSpacing.current !== next)) void runAutoLayout(false);
    previousSpacing.current = next;
  }, [versioned, waiting, canvasSettings?.layoutSpacing, runAutoLayout]);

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
    return getUpstreamContextChain(graph.edges, selectedNodeId);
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
        position: preview.positions[n.id] ?? layoutPositions[n.id] ?? n.position,
        selected: n.id === selectedNodeId,
        zIndex: isGroup ? -1 : 0,
        data: { node: preview.size?.id === n.id ? { ...n, groupSize: preview.size.value } : n, highlightState, isShaking: Boolean(shakingNodes[n.id]) },
      };
    });
  }, [graph, preview, layoutPositions, selectedNodeId, upstreamChain, shakingNodes]);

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
      return {
        id: e.id,
        type: 'context',
        source: e.source,
        target: e.target,
        selected: e.id === selectedEdgeId,
        data: {
          edge: e,
          highlightState,
          isTargetRunning: targetNode?.status === 'running',
          pulse: pulsingEdges[e.id],
          isStaleRippling: Boolean(staleEdges[e.id]),
        },
      };
    });
  }, [graph, selectedEdgeId, selectedNodeId, upstreamChain, nodesById, pulsingEdges, staleEdges]);

  const handleNodesChange = useCallback(
    (changes: NodeChange<SemanticFlowNode>[]) => {
      if (versioned && !mounted.current) return;
      if (versioned && drag.current) {
        gestures.move(drag.current, changes.flatMap(change =>
          change.type === 'position' && change.position ? [{ id: change.id, position: change.position }] : []));
        return;
      }
      if (versioned && (gestures.busy() || !editorCurrent(origin))) return;
      let keyboardMove = false;
      for (const change of changes) {
        if (change.type === 'position' && change.position &&
            (!versioned || change.dragging === false) && editorCurrent(origin, { node: change.id })) {
          setNodeUserPosition(change.id, change.position);
          // XYFlow keyboard moves have dragging:false without a drag gesture.
          if (versioned) keyboardMove = true;
        }
      }
      if (keyboardMove) flushPersistedPositions();
    },
    [versioned, origin, gestures, setNodeUserPosition, flushPersistedPositions],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (versioned && !connecting.current) return;
      if (!activeTaskId || !conn.source || !conn.target ||
          !editorCurrent(origin, { node: conn.source }) || !editorCurrent(origin, { node: conn.target })) return;
      const mode = canvasSettings?.defaultEdgePayloadMode ?? 'summary';
      const src = conn.source;
      const dst = conn.target;
      void apiClient
        .createEdge(activeTaskId, src, dst, mode)
        .then((res) => {
          if (!sameEditorOwner(origin)) return;
          let currentEdgeId = res.edge.id;
          pushUndoEntry({
            label: isZh ? '新建上下文连线' : 'Create edge',
            undo: async () => {
              requireEditor(origin, { edge: currentEdgeId });
              await apiClient.deleteEdge(activeTaskId, currentEdgeId);
            },
            redo: async () => {
              requireEditor(origin, { node: src }, { node: dst });
              const recreated = await apiClient.createEdge(activeTaskId, src, dst, mode);
              currentEdgeId = recreated.edge.id;
            },
          });
        })
        .catch((err) => notify(err instanceof Error ? err.message : 'Failed', { kind: 'error' }));
    },
    [origin, versioned, activeTaskId, canvasSettings?.defaultEdgePayloadMode, isZh, notify, pushUndoEntry],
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
      if (sameEditorOwner(origin)) setPlanningPending(null);
    }
  };

  const handleAutoLayout = async () => {
    await runAutoLayout(true);
    setTimeout(() => { if (editorCurrent(origin)) void fitView({ padding: 0.2, duration: 300 }); }, 60);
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
        onSelect: () => void apiClient.rerunNode(activeTaskId, target.id),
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
  }, [activeTaskId, nodeMenu, nodesById, openNodeComposer, t]);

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
          if (!(await afterEditorRead(origin)) || !editorCurrent(origin)) return;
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
          if (!(await afterEditorRead(origin)) || !editorCurrent(origin)) return;
          const { asset } = await apiClient.uploadTaskAsset(activeTaskId, {
            dataUrl,
            fileName: f.name,
            mimeType: mime,
          });
          if (!(await afterEditorRead(origin)) || !editorCurrent(origin)) return;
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
    return (
      <div
        ref={containerRef}
        {...commands}
        aria-disabled={waiting || undefined}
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
            {!versioned && <><NodeComposerDialog /><ToolWorkbenchDialog /></>}
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      {...commands}
      aria-disabled={waiting || undefined}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault();
      }}
      onDrop={(e) => void handleDropFiles(e, false)}
      className="relative h-full w-full overflow-hidden bg-[var(--bg-canvas)] select-none"
    >
      <CanvasGestureContext.Provider value={versioned ? gestures : null}>
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={handleNodesChange}
        onNodeDragStart={(_, node, moved) => {
          if (versioned) drag.current = gestures.beginMove(moved.length ? moved : [node]);
        }}
        onNodeDragStop={(event, node, moved) => {
          if (!versioned) { flushPersistedPositions(); return; }
          const token = drag.current;
          drag.current = null;
          if (!mounted.current || !token) return;
          if (event.type === 'touchcancel' || event.type === 'pointercancel') { gestures.cancel(token); return; }
          gestures.move(token, moved.length ? moved : [node]);
          gestures.end(token);
        }}
        onConnectStart={() => { connecting.current = editorCurrent(origin); }}
        onConnectEnd={() => { connecting.current = false; }}
        onClickConnectStart={() => { connecting.current = editorCurrent(origin); }}
        onClickConnectEnd={() => { connecting.current = false; }}
        onConnect={handleConnect}
        onNodeClick={(_, node) => {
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
          setNodeMenu({ x: e.clientX, y: e.clientY, nodeId: node.id });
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
      </CanvasGestureContext.Provider>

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
      {!waiting && paneCreateMenu && (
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

        <button
          type="button"
          onClick={() => void handleAutoLayout()}
          className="flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <LayoutGrid className="h-3.5 w-3.5" />
          <span>{t('canvas.layout')}</span>
        </button>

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

      {/* 4-Direction Smart-Avoidance Contextual Popovers & Interactive Tool Workbench */}
      {!waiting && <>
        <NodePopover key={'node:' + inspectorVisit} canvasSize={canvasSize} />
        <EdgePopover key={'edge:' + inspectorVisit} canvasSize={canvasSize} />
        {!versioned && <><NodeComposerDialog /><ToolWorkbenchDialog /></>}
      </>}

      {!waiting && nodeMenu && (
        <ContextMenu
          x={nodeMenu.x}
          y={nodeMenu.y}
          items={nodeContextMenuItems}
          onClose={() => setNodeMenu(null)}
        />
      )}

      <ConfirmDialog
        open={!waiting && Boolean(pendingDeleteNodeId)}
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
          if (!editorCurrent(origin, { node: targetId })) return;
          void apiClient
            .deleteNode(activeTaskId, targetId)
            .then(() => {
              if (!sameEditorOwner(origin)) return;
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
}

export function LiveCanvas() {
  const versioned = useGraphStore(s => s.canvasSync !== null);
  return (
    <ReactFlowProvider>
      <InnerLiveCanvas />
      {versioned && <><NodeComposerDialog /><ToolWorkbenchDialog /></>}
    </ReactFlowProvider>
  );
}
