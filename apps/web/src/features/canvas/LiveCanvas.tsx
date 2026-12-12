import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type NodeChange,
} from '@xyflow/react';
import { getUpstreamContextChain } from '@orkeva/core';
import {
  Crosshair,
  GitBranch,
  LayoutGrid,
  Maximize2,
  Minus,
  Play,
  Plus,
} from 'lucide-react';
import { ContextMenu, type ContextMenuItem } from '../../components/ui/ContextMenu';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { InspectorPanel } from '../inspector/InspectorPanel';
import { ContextEdge, type ContextFlowEdge, type ContextFlowEdgeData } from './ContextEdge';
import { SemanticNodeCard, type SemanticFlowNode } from './SemanticNodeCard';
import { NODE_TYPE_META } from './theme';

const nodeTypes = { orkeva: SemanticNodeCard };
const edgeTypes = { context: ContextEdge };

function InnerLiveCanvas() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const { setCenter, getZoom, zoomIn, zoomOut, fitView } = useReactFlow();

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const canvasSettings = useSettingsStore((s) => s.settings?.canvas);
  const graph = useGraphStore((s) => s.graph);
  const layoutPositions = useGraphStore((s) => s.layoutPositions);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const followActive = useGraphStore((s) => s.followActive);
  const lastActiveNodeId = useGraphStore((s) => s.lastActiveNodeId);
  const pulsingEdges = useGraphStore((s) => s.pulsingEdges);
  const staleEdges = useGraphStore((s) => s.staleEdges);
  const shakingNodes = useGraphStore((s) => s.shakingNodes);

  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const setFollowActive = useGraphStore((s) => s.setFollowActive);
  const setNodeUserPosition = useGraphStore((s) => s.setNodeUserPosition);
  const runAutoLayout = useGraphStore((s) => s.runAutoLayout);

  const [nodeMenu, setNodeMenu] = useState<{ x: number; y: number; nodeId: string } | null>(null);

  useEffect(() => {
    if (canvasSettings?.layoutSpacing) {
      void runAutoLayout(true);
    }
  }, [canvasSettings?.layoutSpacing, runAutoLayout]);

  useEffect(() => {
    if (canvasSettings) {
      setFollowActive(canvasSettings.autoFollowActive);
    }
  }, [canvasSettings?.autoFollowActive, setFollowActive]);

  useEffect(() => {
    if (!followActive || !lastActiveNodeId || !graph) return;
    const node = graph.nodes.find((n) => n.id === lastActiveNodeId);
    if (!node) return;
    const pos = layoutPositions[node.id] ?? node.position;
    const zoom = Math.max(0.8, Math.min(1.02, getZoom() || 0.9));
    const timer = setTimeout(() => {
      void setCenter(pos.x + 134, pos.y + 72, { zoom, duration: 460 });
    }, 80);
    return () => clearTimeout(timer);
  }, [followActive, lastActiveNodeId, layoutPositions, graph, setCenter, getZoom]);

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
      return {
        id: n.id,
        type: 'orkeva',
        position: layoutPositions[n.id] ?? n.position,
        selected: n.id === selectedNodeId,
        data: { node: n, highlightState, isShaking: Boolean(shakingNodes[n.id]) },
      };
    });
  }, [graph, layoutPositions, selectedNodeId, upstreamChain, shakingNodes]);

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
      for (const change of changes) {
        if (change.type === 'position' && change.position) {
          setNodeUserPosition(change.id, change.position);
        }
      }
    },
    [setNodeUserPosition],
  );

  const handleConnect = useCallback(
    (conn: Connection) => {
      if (!activeTaskId || !conn.source || !conn.target) return;
      void apiClient
        .createEdge(activeTaskId, conn.source, conn.target, canvasSettings?.defaultEdgePayloadMode ?? 'summary')
        .catch((err) => notify(err instanceof Error ? err.message : 'Failed', { kind: 'error' }));
    },
    [activeTaskId, canvasSettings?.defaultEdgePayloadMode, notify],
  );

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
        void apiClient.appendNode(activeTaskId, target.id, {
          title: target.title,
          prompt: target.prompt,
          type: target.type === 'verify' ? 'fix' : 'code',
          payloadMode: target.type === 'code' ? 'diff' : 'summary',
        }),
    });
    return items;
  }, [activeTaskId, nodeMenu, nodesById, t]);

  const hasInspector = Boolean(selectedNodeId || selectedEdgeId);

  if (!graph || graph.nodes.length === 0) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[var(--bg-canvas)] text-[12.5px] text-[var(--text-muted)]">
        {t('canvas.emptyTitle')}
      </div>
    );
  }

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--bg-canvas)] select-none">
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={handleNodesChange}
        onConnect={handleConnect}
        onNodeClick={(_, node) => selectNode(node.id)}
        onNodeContextMenu={(e, node) => {
          e.preventDefault();
          selectNode(node.id);
          setNodeMenu({ x: e.clientX, y: e.clientY, nodeId: node.id });
        }}
        onPaneClick={() => {
          selectNode(null);
          selectEdge(null);
          setNodeMenu(null);
        }}
        onMoveStart={(evt) => {
          if (evt && followActive) setFollowActive(false);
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

      {/* Canvas Controls */}
      <div
        className={`absolute bottom-3.5 z-20 flex items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-popover)] transition-all duration-200 ${
          hasInspector ? 'right-[404px]' : 'right-3.5'
        }`}
      >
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

      <InspectorPanel />

      {nodeMenu && (
        <ContextMenu
          x={nodeMenu.x}
          y={nodeMenu.y}
          items={nodeContextMenuItems}
          onClose={() => setNodeMenu(null)}
        />
      )}
    </div>
  );
}

export function LiveCanvas() {
  return (
    <ReactFlowProvider>
      <InnerLiveCanvas />
    </ReactFlowProvider>
  );
}
