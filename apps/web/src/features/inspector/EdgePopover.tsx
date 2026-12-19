import { reviewDocumentEdgeLabels, reviewDocumentEdgePresentation } from '../canvas/review-document-edge-presentation';
import { cutEdgeWithUndo } from '../canvas/cut-edge-with-undo';
import { useId, useMemo } from 'react';
import { useViewport } from '@xyflow/react';
import { extractEdgePayload } from '@orkeva/core';
import { isContextEdge, type EdgePayloadMode } from '@orkeva/shared';
import { ArrowRight, Trash2, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { EdgeBindingPreview } from './EdgeBindingPreview';
import { EdgeEndpointNavigation } from './EdgeEndpointNavigation';
import { VerifyReviewShadow } from './VerifyReviewShadow';
import { supportsVerifyReviewShadow } from './verify-review-shadow';
import {
  EDGE_KIND_META,
  EDGE_KINDS,
  EDGE_MODE_META,
  EDGE_MODES,
  formatTokens,
  NODE_TYPE_META,
} from '../canvas/theme';

export function EdgePopover({ canvasSize }: { canvasSize: { width: number; height: number } }) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const viewport = useViewport();
  const enableLabelId = useId();
  const contextNoticeId = useId();

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const graph = useGraphStore((s) => s.graph);
  const runs = useGraphStore((s) => s.runs);
  const layoutPositions = useGraphStore((s) => s.layoutPositions);
  const selectedEdgeId = useGraphStore((s) => s.selectedEdgeId);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const selectNode = useGraphStore((s) => s.selectNode);
  const pushUndoEntry = useGraphStore((s) => s.pushUndoEntry);

  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);

  const edge = useMemo(
    () => graph?.edges.find((e) => e.id === selectedEdgeId) ?? null,
    [graph, selectedEdgeId],
  );

  if (!graph || !activeTaskId || !edge) return null;

  const src = graph.nodes.find((n) => n.id === edge.source);
  const dst = graph.nodes.find((n) => n.id === edge.target);
  const srcRun = src?.latestRunId ? runs[src.latestRunId] : undefined;
  const enabled = edge.enabled !== false;
  const carriesContext = isContextEdge(edge);
  const contextNotice = carriesContext ? null : t(isContextEdge({ edgeKind: edge.edgeKind, enabled: true })
    ? 'inspector.edgeDisabledContext'
    : 'inspector.edgeLineageOnly');
  const fixed = dst?.reviewDocumentInput?.edgeId === edge.id ? dst.reviewDocumentInput : undefined;
  const reviewDocument = reviewDocumentEdgePresentation(graph, edge, dst, activeTaskId);
  const reservedOrder = dst?.reviewDocumentInput?.waitFor?.edgeId === edge.id;
  const reservedProof = dst?.reviewDocumentInput?.proof?.edgeId === edge.id;
  const extracted = src && carriesContext && !fixed && !reservedProof && !reservedOrder ? extractEdgePayload(src, edge.payloadMode, srcRun) : null;

  const srcPos = src ? layoutPositions[src.id] ?? src.position : { x: 100, y: 100 };
  const dstPos = dst ? layoutPositions[dst.id] ?? dst.position : { x: 400, y: 100 };
  const srcW = src ? NODE_TYPE_META[src.type].defaultWidth : 260;
  const dstW = dst ? NODE_TYPE_META[dst.type].defaultWidth : 260;
  const srcCx = srcPos.x + srcW / 2;
  const srcCy = srcPos.y + 68;
  const dstCx = dstPos.x + dstW / 2;
  const dstCy = dstPos.y + 68;

  const midX = ((srcCx + dstCx) / 2) * viewport.zoom + viewport.x;
  const midY = ((srcCy + dstCy) / 2) * viewport.zoom + viewport.y;

  const popW = 364;
  const popH = 348;
  const rightReserved = assistantOpen && !assistantDocked ? 376 : 0;
  const left = Math.max(12, Math.min(midX - popW / 2, canvasSize.width - rightReserved - popW - 12));
  // Smart vertical flip: open above the edge midpoint when near the bottom canvas toolbar
  const openBelow = midY + 14 + popH <= canvasSize.height - 62;
  const rawTop = openBelow ? midY + 14 : midY - popH - 14;
  const top = Math.max(12, Math.min(rawTop, canvasSize.height - popH - 62));

  const handleChangeMode = (nextMode: EdgePayloadMode) => {
    if (edge.payloadMode === nextMode) return;
    const prevMode = edge.payloadMode;
    const edgeId = edge.id;
    void apiClient.updateEdge(activeTaskId, edgeId, { payloadMode: nextMode });
    pushUndoEntry({
      label: `${t('canvas.switchMode')} → ${nextMode}`,
      undo: async () => {
        await apiClient.updateEdge(activeTaskId, edgeId, { payloadMode: prevMode });
      },
      redo: async () => {
        await apiClient.updateEdge(activeTaskId, edgeId, { payloadMode: nextMode });
      },
    });
  };

  const handleToggleEnabled = (nextEnabled: boolean) => {
    const prevEnabled = edge.enabled !== false;
    const edgeId = edge.id;
    void apiClient.updateEdge(activeTaskId, edgeId, { enabled: nextEnabled });
    pushUndoEntry({
      label: nextEnabled ? (isZh ? '启用连线' : 'Enable edge') : isZh ? '停用连线' : 'Disable edge',
      undo: async () => {
        await apiClient.updateEdge(activeTaskId, edgeId, { enabled: prevEnabled });
      },
      redo: async () => {
        await apiClient.updateEdge(activeTaskId, edgeId, { enabled: nextEnabled });
      },
    });
  };

  const handleDelete = () => {
    const snap = { ...edge };
    selectEdge(null);
    void cutEdgeWithUndo(activeTaskId, snap.id, snap, t('canvas.cutEdge'), isZh)
      .catch((error) => notify(error instanceof Error ? error.message : 'Cut failed', { kind: 'error' }));
  };

  return (
    <div
      role="region"
      aria-label={t('inspector.edgeDetails')}
      style={{ left: Math.round(left), top: Math.round(top), width: popW, maxHeight: popH }}
      onClick={(e) => e.stopPropagation()}
      className="orkeva-dialog-in absolute z-30 flex flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
          <span className="truncate">{src?.title ?? edge.source}</span>
          <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          <span className="truncate">{dst?.title ?? edge.target}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span aria-hidden="true" className="whitespace-nowrap text-[10.5px] text-[var(--text-secondary)]">
            {t(enabled ? 'inspector.edgeEnabled' : 'inspector.edgeDisabled')}
          </span>
          <span id={enableLabelId} className="sr-only">{t('inspector.edgeEnableSwitch')}</span>
          <Switch
            checked={enabled}
            onChange={handleToggleEnabled}
            aria-labelledby={enableLabelId}
            aria-describedby={contextNotice ? contextNoticeId : undefined}
          />
          <button
            type="button"
            onClick={() => selectEdge(null)}
            aria-label={t('inspector.closeEdgeDetails')}
            className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <X aria-hidden="true" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3.5">
        <div role="group" aria-label={t('inspector.edgeKind')} className="flex flex-wrap gap-1">
          {EDGE_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={(edge.edgeKind ?? 'context') === k}
              onClick={() => void apiClient.updateEdge(activeTaskId, edge.id, { edgeKind: k })}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] transition ${
                (edge.edgeKind ?? 'context') === k
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span>{isZh ? EDGE_KIND_META[k].labelZh : EDGE_KIND_META[k].labelEn}</span>
            </button>
          ))}
        </div>

        {reservedOrder && <p className="text-[11px] text-[var(--text-muted)]">
          {isZh ? '以下是底层连线的配置，不是本次等待会传递的材料。更改配置会使计划需要重新确认。'
            : 'These settings describe the underlying edge, not input from the wait. Changing them requires fresh approval.'}
        </p>}
        <div role="group" aria-label={t('inspector.edgePayloadMode')} className="flex flex-wrap gap-1.5">
          {EDGE_MODES.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={edge.payloadMode === m}
              onClick={() => handleChangeMode(m)}
              className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[11px] transition ${
                edge.payloadMode === m
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)]'
              }`}
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: EDGE_MODE_META[m].stroke }}
              />
              <span>{m}</span>
            </button>
          ))}
        </div>

        {contextNotice && (
          <p id={contextNoticeId} className="text-[11px] text-[var(--text-muted)]">{contextNotice}</p>
        )}

        {src && dst && <EdgeBindingPreview key={JSON.stringify([activeTaskId, edge.id, src.id, dst.id])} source={src} target={dst} isZh={isZh} />}

        {supportsVerifyReviewShadow(graph, edge.id) && (
          <VerifyReviewShadow key={JSON.stringify([activeTaskId, graph.id, graph.createdAt, edge.id, edge.source, edge.target])}
            graph={graph} edgeId={edge.id} isZh={isZh} />
        )}

        {reviewDocument && <p className="text-[11px] text-[var(--text-secondary)]">
          {reviewDocumentEdgeLabels(reviewDocument, isZh).notice}
        </p>}

        {reservedOrder && <p className="text-[11px] text-[var(--text-secondary)]">
          {isZh ? '已设为仅等本批验证成功，不传内容；运行前核对连线。' : 'Configured to wait for Verify success in this batch without content. The link is checked before running.'}
        </p>}
        {reservedProof && <p className="text-[11px] text-[var(--text-secondary)]">
          {isZh ? '本批验证结果 → 审查：运行时按已确认计划绑定。此处不预览上次结果。'
            : 'Verify result → Review: bound in the approved batch. No past result is previewed here.'}
        </p>}
        {extracted && (
          <div>
            <div className="mb-1 flex justify-between text-[11px] text-[var(--text-muted)]">
              <span>{t('inspector.edgePayload')}</span>
              <span className="tabular-nums font-mono">{formatTokens(extracted.tokens)}</span>
            </div>
            <pre className="max-h-36 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5 font-mono text-[10.5px] whitespace-pre-wrap text-[var(--text-secondary)]">
              {extracted.content}
            </pre>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3.5 py-2">
        <EdgeEndpointNavigation
          sourceId={src?.id}
          targetId={dst?.id}
          labels={{ group: t('inspector.edgeEndpoints'), source: t('inspector.viewSource'), target: t('inspector.viewTarget') }}
          selectNode={selectNode}
        />
        <Button variant="danger" size="xs" onClick={handleDelete}>
          <Trash2 className="h-3 w-3" />
          <span>{t('canvas.cutEdge')}</span>
        </Button>
      </div>
    </div>
  );
}
