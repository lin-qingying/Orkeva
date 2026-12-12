import { memo, useState } from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  type Edge,
  type EdgeProps,
} from '@xyflow/react';
import { Trash2 } from 'lucide-react';
import type { EdgePayloadMode, GraphEdge } from '@orkeva/shared';
import { apiClient } from '../../services/api-client';
import { useGraphStore, type EdgePulseVisual } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { EDGE_MODE_META, EDGE_MODES, formatTokens } from './theme';

export interface ContextFlowEdgeData extends Record<string, unknown> {
  edge: GraphEdge;
  highlightState: 'normal' | 'direct-upstream' | 'ancestor' | 'selected' | 'dimmed';
  isTargetRunning: boolean;
  pulse?: EdgePulseVisual;
  isStaleRippling: boolean;
}

export type ContextFlowEdge = Edge<ContextFlowEdgeData, 'context'>;

export const ContextEdge = memo(function ContextEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data,
}: EdgeProps<ContextFlowEdge>) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const notify = useNotificationStore((s) => s.notify);

  const edge = data?.edge;
  const mode: EdgePayloadMode = edge?.payloadMode ?? 'summary';
  const modeMeta = EDGE_MODE_META[mode];
  const highlightState = data?.highlightState ?? 'normal';
  const isTargetRunning = data?.isTargetRunning ?? false;
  const pulse = data?.pulse;
  const isStaleRippling = data?.isStaleRippling ?? false;
  const isDisabled = edge?.enabled === false;

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.28,
  });

  const isHighlighted =
    selected || hovered || highlightState === 'direct-upstream' || highlightState === 'selected';
  const isDimmed = highlightState === 'dimmed' && !hovered && !selected;
  const isErrorEdge = mode === 'error';

  const strokeWidth = isHighlighted ? 2.4 : isErrorEdge ? 2.0 : 1.5;
  const baseOpacity = isDisabled
    ? 0.2
    : isDimmed
      ? 0.16
      : isHighlighted
        ? 0.92
        : isErrorEdge
          ? 0.85
          : 0.45;

  const showPill =
    hovered || selected || modeMenuOpen || highlightState === 'direct-upstream' || isErrorEdge;

  const handleModeSwitch = (nextMode: EdgePayloadMode) => (e: React.MouseEvent) => {
    e.stopPropagation();
    setModeMenuOpen(false);
    if (!activeTaskId) return;
    void apiClient.updateEdge(activeTaskId, id, { payloadMode: nextMode });
    notify(`${t('canvas.switchMode')} → ${nextMode}`);
  };

  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    setModeMenuOpen(false);
    if (!activeTaskId) return;
    void apiClient.deleteEdge(activeTaskId, id);
    selectEdge(null);
    notify(t('canvas.cutEdge'));
  };

  return (
    <g
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setModeMenuOpen(false);
      }}
      onClick={(e) => {
        e.stopPropagation();
        selectEdge(id);
      }}
      className="cursor-pointer"
    >
      <path d={edgePath} fill="none" stroke="transparent" strokeWidth={22} />

      <BaseEdge
        id={id}
        path={edgePath}
        style={{
          stroke: modeMeta.stroke,
          strokeWidth,
          strokeOpacity: baseOpacity,
          strokeDasharray: isDisabled ? '4 5' : undefined,
          transition: 'stroke-opacity 160ms ease, stroke-width 160ms ease',
        }}
      />

      {(isTargetRunning || highlightState === 'direct-upstream') && !isDisabled && (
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

      {isStaleRippling && (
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

      {pulse && (
        <g key={pulse.pulseId} className="pointer-events-none">
          <circle r={4.5} fill={EDGE_MODE_META[pulse.mode].stroke} opacity={0.45}>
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
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => {
              setHovered(false);
              setModeMenuOpen(false);
            }}
          >
            <div className="tabular-nums flex items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-primary)] shadow-[var(--shadow-popover)]">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  selectEdge(id);
                  setModeMenuOpen((v) => !v);
                }}
                className="flex cursor-pointer items-center gap-1.5 font-mono"
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: modeMeta.stroke }} />
                <span>{mode}</span>
                <span className="text-[var(--text-muted)]">· {formatTokens(edge.tokenEstimate)}</span>
              </button>

              {(hovered || selected) && (
                <button
                  type="button"
                  onClick={handleDelete}
                  aria-label={t('canvas.cutEdge')}
                  className="ml-0.5 cursor-pointer rounded-full p-0.5 text-[var(--text-muted)] hover:bg-rose-500/15 hover:text-rose-500"
                >
                  <Trash2 className="h-2.5 w-2.5" />
                </button>
              )}
            </div>

            {modeMenuOpen && (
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
