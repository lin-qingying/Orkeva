import { isContextEdge } from '@orkeva/shared';
import { memo, useEffect, useRef, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  useInternalNode,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { Trash2 } from 'lucide-react';
import type { EdgeKind, EdgePayloadMode, GraphEdge } from '@orkeva/shared';
import { IconButton } from '../../components/ui/ActionButton';
import { apiClient } from '../../services/api-client';
import { useGraphStore, type EdgePulseVisual } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { computeFloatingEdgeParams } from './floating-edge-math';
import { cutEdgeWithUndo } from './cut-edge-with-undo';
import { ReviewDocumentEdgeBadge, ReviewDocumentEdgeRail } from './ReviewDocumentEdgeBadge';
import type { ReviewDocumentEdgePresentation } from './review-document-edge-presentation';
import { EDGE_KIND_META, EDGE_MODE_META, EDGE_MODES, formatTokens, NODE_TYPE_META } from './theme';

export interface ContextFlowEdgeData extends Record<string, unknown> {
  edge: GraphEdge;
  reviewDocument?: ReviewDocumentEdgePresentation;
  orderLabel?: string;
  highlightState: 'normal' | 'direct-upstream' | 'ancestor' | 'selected' | 'dimmed';
  isTargetRunning: boolean;
  pulse?: EdgePulseVisual;
  isStaleRippling: boolean;
}

export type ContextFlowEdge = Edge<ContextFlowEdgeData, 'context'>;

export const ContextEdge = memo(function ContextEdge({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}: EdgeProps<ContextFlowEdge>) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const [hovered, setHovered] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const enterHover = () => {
    if (hoverTimerRef.current) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHovered(true);
  };

  const leaveHover = () => {
    if (hoverTimerRef.current) clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      setHovered(false);
      setModeMenuOpen(false);
    }, 160);
  };

  const srcInternal = useInternalNode(source);
  const dstInternal = useInternalNode(target);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const commandTargetsThisEdge = useGraphStore((s) => s.selectedEdgeId === id);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const pushUndoEntry = useGraphStore((s) => s.pushUndoEntry);
  const notify = useNotificationStore((s) => s.notify);

  const edge = data?.edge;
  const reviewDocument = data?.reviewDocument;
  const edgeKind: EdgeKind = edge?.edgeKind ?? 'context';
  const mode: EdgePayloadMode = edge?.payloadMode ?? 'summary';
  const modeMeta = EDGE_MODE_META[mode];
  const highlightState = data?.highlightState ?? 'normal';
  const isTargetRunning = data?.isTargetRunning ?? false;
  const pulse = data?.pulse;
  const isStaleRippling = data?.isStaleRippling ?? false;
  const isDisabled = edge?.enabled === false;
  const orderLabel = data?.orderLabel;
  const carriesContext = !orderLabel && !!edge && isContextEdge(edge);

  // Compute omnidirectional floating perimeter coordinates from real measured node bounds
  let sx = sourceX;
  let sy = sourceY;
  let tx = targetX;
  let ty = targetY;
  let sPos = sourcePosition;
  let tPos = targetPosition;

  if (srcInternal && dstInternal) {
    const srcNodeData = (srcInternal.data as { node?: { type?: keyof typeof NODE_TYPE_META } } | undefined)?.node;
    const dstNodeData = (dstInternal.data as { node?: { type?: keyof typeof NODE_TYPE_META } } | undefined)?.node;
    const srcFallback = srcNodeData?.type ? NODE_TYPE_META[srcNodeData.type] : NODE_TYPE_META.code;
    const dstFallback = dstNodeData?.type ? NODE_TYPE_META[dstNodeData.type] : NODE_TYPE_META.code;
    const floating = computeFloatingEdgeParams(
      {
        x: srcInternal.internals.positionAbsolute.x,
        y: srcInternal.internals.positionAbsolute.y,
        width: srcInternal.measured.width ?? srcFallback.defaultWidth,
        height: srcInternal.measured.height ?? srcFallback.baseHeight,
      },
      {
        x: dstInternal.internals.positionAbsolute.x,
        y: dstInternal.internals.positionAbsolute.y,
        width: dstInternal.measured.width ?? dstFallback.defaultWidth,
        height: dstInternal.measured.height ?? dstFallback.baseHeight,
      },
    );
    sx = floating.sx;
    sy = floating.sy;
    tx = floating.tx;
    ty = floating.ty;
    sPos = floating.sourcePos;
    tPos = floating.targetPos;
  }

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX: sx,
    sourceY: sy,
    sourcePosition: sPos,
    targetX: tx,
    targetY: ty,
    targetPosition: tPos,
    curvature: 0.28,
  });

  const isHighlighted =
    selected || hovered || highlightState === 'direct-upstream' || highlightState === 'selected';
  const isDimmed = highlightState === 'dimmed' && !hovered && !selected;
  const isErrorEdge = mode === 'error' || edgeKind === 'feedback';

  // Semantic stroke color & dash pattern by edgeKind (produces / context / derives / feedback)
  const strokeColor =
    edgeKind === 'produces'
      ? EDGE_KIND_META.produces.defaultStroke
      : edgeKind === 'derives'
        ? EDGE_KIND_META.derives.defaultStroke
        : edgeKind === 'feedback'
          ? mode === 'error'
            ? '#f26d7d'
            : '#94a3b8'
          : modeMeta.stroke;

  const strokeWidth = isHighlighted
    ? 2.4
    : edgeKind === 'produces'
      ? 1.9
      : isErrorEdge
        ? 1.9
        : 1.5;

  const strokeDasharray = isDisabled
    ? '4 5'
    : edgeKind === 'derives'
      ? '5 4'
      : edgeKind === 'feedback'
        ? '2 4'
        : undefined;

  const baseOpacity = isDisabled
    ? 0.2
    : isDimmed
      ? 0.16
      : isHighlighted
        ? 0.94
        : edgeKind === 'produces'
          ? 0.82
          : isErrorEdge
            ? 0.85
            : 0.52;

  const showPill =
    hovered ||
    selected ||
    modeMenuOpen ||
    highlightState === 'direct-upstream' ||
    mode === 'error' ||
    Boolean(edge?.label);

  // Preserve the existing mode pill's display rules but add fixed-version
  // text only on direct inspection, never on passive upstream/idle pills.
  const showReviewDocumentBadge = !!reviewDocument &&
    (hovered || selected || modeMenuOpen || highlightState === 'selected');

  const markerId = `orkeva-arrow-${edgeKind}-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const handleModeSwitch = (nextMode: EdgePayloadMode) => (e: React.MouseEvent) => {
    e.stopPropagation();
    setModeMenuOpen(false);
    if (!activeTaskId || nextMode === mode) return;
    const prevMode = mode;
    void apiClient.updateEdge(activeTaskId, id, { payloadMode: nextMode });
    pushUndoEntry({
      label: `${t('canvas.switchMode')} → ${nextMode}`,
      undo: async () => {
        await apiClient.updateEdge(activeTaskId, id, { payloadMode: prevMode });
      },
      redo: async () => {
        await apiClient.updateEdge(activeTaskId, id, { payloadMode: nextMode });
      },
    });
    notify(`${t('canvas.switchMode')} → ${nextMode}`);
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    setModeMenuOpen(false);
    if (!activeTaskId) return;
    const snap = edge ? { ...edge } : null;
    void cutEdgeWithUndo(activeTaskId, id, snap, t('canvas.cutEdge'), isZh)
      .then(() => notify(t('canvas.cutEdge')))
      .catch((error) => notify(error instanceof Error ? error.message : 'Cut failed', { kind: 'error' }));
    selectEdge(null);
  };

  return (
    <g
      onMouseEnter={enterHover}
      onMouseLeave={leaveHover}
      onClick={(e) => {
        e.stopPropagation();
        selectEdge(id);
      }}
      className="cursor-pointer"
    >
      {/* Semantic SVG Arrowhead Markers */}
      <defs>
        {edgeKind === 'produces' ? (
          <marker
            id={markerId}
            viewBox="0 0 12 12"
            refX="10"
            refY="6"
            markerWidth="10"
            markerHeight="10"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 11 6 L 1 10.5 L 3.2 6 Z" fill={strokeColor} fillOpacity={baseOpacity} />
          </marker>
        ) : edgeKind === 'derives' ? (
          <marker
            id={markerId}
            viewBox="0 0 12 12"
            refX="9.5"
            refY="6"
            markerWidth="10"
            markerHeight="10"
            orient="auto-start-reverse"
          >
            <path
              d="M 2 2 L 10 6 L 2 10"
              fill="none"
              stroke={strokeColor}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeOpacity={baseOpacity}
            />
          </marker>
        ) : (
          <marker
            id={markerId}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="8.5"
            markerHeight="8.5"
            orient="auto-start-reverse"
          >
            <path d="M 1 1.5 L 9 5 L 1 8.5 Z" fill={strokeColor} fillOpacity={baseOpacity} />
          </marker>
        )}
      </defs>

      <path d={edgePath} fill="none" stroke="transparent" strokeWidth={22} />
      <ReviewDocumentEdgeRail path={edgePath} presentation={reviewDocument} dimmed={isDimmed}
        strokeWidth={strokeWidth} opacity={baseOpacity} />


      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={`url(#${markerId})`}
        style={{
          stroke: strokeColor,
          strokeWidth,
          strokeOpacity: baseOpacity,
          strokeDasharray,
          transition: 'stroke-opacity 160ms ease, stroke-width 160ms ease',
        }}
      />

      {(isTargetRunning || highlightState === 'direct-upstream') && carriesContext && (
        <path
          d={edgePath}
          fill="none"
          stroke={modeMeta.dotColor}
          strokeWidth={strokeWidth}
          strokeDasharray="6 18"
          strokeLinecap="round"
          strokeOpacity={0.9}
          className="orkeva-edge-flow pointer-events-none"
        />
      )}

      {isStaleRippling && !orderLabel && (
        <path
          d={edgePath}
          fill="none"
          stroke="#f5b942"
          strokeWidth={3.2}
          strokeDasharray="12 36"
          strokeLinecap="round"
          className="orkeva-stale-ripple pointer-events-none"
        />
      )}

      {pulse && carriesContext && (
        <g key={pulse.pulseId} className="pointer-events-none">
          <circle r={4.5} fill={strokeColor} opacity={0.45}>
            <animateMotion dur="1.0s" repeatCount="1" path={edgePath} />
          </circle>
          <circle r={2.5} fill="#ffffff">
            <animateMotion dur="1.0s" repeatCount="1" path={edgePath} />
          </circle>
        </g>
      )}

      {showPill && edge && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              pointerEvents: 'all',
            }}
            className="nodrag nopan z-30 flex flex-col items-center"
            onMouseEnter={enterHover}
            onMouseLeave={leaveHover}
          >
            <div className="tabular-nums flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)]">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  selectEdge(id);
                  if (!orderLabel) setModeMenuOpen((v) => !v);
                }}
                className="flex cursor-pointer items-center gap-1.5 font-mono"
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: strokeColor }} />
                <span>
                  {orderLabel ? (edge.label ? edge.label + ' · ' + orderLabel : orderLabel) : edge.label
                    ? edge.label
                    : edgeKind !== 'context'
                      ? isZh
                        ? EDGE_KIND_META[edgeKind].labelZh
                        : EDGE_KIND_META[edgeKind].labelEn
                      : t(`edge.mode.${mode}`)}
                </span>
                {carriesContext && edge.tokenEstimate > 0 && (
                  <span className="text-[var(--text-muted)]">· {formatTokens(edge.tokenEstimate)}</span>
                )}
              </button>

              {showReviewDocumentBadge && reviewDocument && (
                <ReviewDocumentEdgeBadge presentation={reviewDocument} isZh={isZh} />
              )}

              {(hovered || selected) && (
                <IconButton
                  size="xs"
                  tone="danger"
                  commandId="deleteEdge"
                  scope="canvas"
                  shortcutDisabled={!commandTargetsThisEdge}
                  hintClassName="absolute bottom-full right-0 z-30 mb-1"
                  hintVariant="compact"
                  label={t('canvas.cutEdge')}
                  icon={<Trash2 className="h-2.5 w-2.5" />}
                  className="ml-0.5"
                  onClick={handleDelete}
                />
              )}
            </div>

            {modeMenuOpen && !orderLabel && (
              <div className="mt-1.5 w-[184px] rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-popover)]">
                {EDGE_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={handleModeSwitch(m)}
                    className={`flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-left text-[11px] transition ${
                      m === mode
                        ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 font-mono">
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: EDGE_MODE_META[m].stroke }}
                      />
                      {m}
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {t(`edge.mode.${m}`)}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </g>
  );
});
