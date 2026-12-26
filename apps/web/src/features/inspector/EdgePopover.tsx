import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { reviewDocumentEdgeLabels, reviewDocumentEdgePresentation } from '../canvas/review-document-edge-presentation';
import { EdgeCutButton } from '../canvas/EdgeCutButton';
import { fitAnchoredInspector, FLOATING_ASSISTANT_RESERVE, viewportInspectorStyle, type InspectorViewportFrame } from '../canvas/canvas-inspector-placement';
import { useId, useMemo, type Ref, type KeyboardEvent } from 'react';
import { useViewport } from '@xyflow/react';
import { extractEdgePayload } from '@orkeva/core';
import { isContextEdge } from '@orkeva/shared';
import { ArrowRight, X } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
import { EdgeEnabledSwitch, EdgeKindChoices, EdgePayloadModeChoices } from '../canvas/EdgeControls';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { EdgeBindingPreview } from './EdgeBindingPreview';
import { EdgeEndpointNavigation } from './EdgeEndpointNavigation';
import { VerifyReviewShadow } from './VerifyReviewShadow';
import { supportsVerifyReviewShadow } from './verify-review-shadow';
import {
  formatTokens,
  NODE_TYPE_META,
} from '../canvas/theme';

export function EdgePopover({ canvasSize, canvasTop = 0, viewportFrame, navigationHidden = false, focusTargetRef, onBeforeKeyboardClose, onEscapeKey }: {
  canvasSize: { width: number; height: number };
  canvasTop?: number;
  viewportFrame?: InspectorViewportFrame;
  navigationHidden?: boolean;
  focusTargetRef?: Ref<HTMLDivElement>;
  onBeforeKeyboardClose?: (target: EventTarget | null) => void;
  onEscapeKey?: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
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

  const preferred = { width: 364, height: 348 };
  const rightReserved = assistantOpen && !assistantDocked ? FLOATING_ASSISTANT_RESERVE : 0;
  const fit = fitAnchoredInspector(canvasSize, preferred, rightReserved);
  const popW = fit.width, popH = fit.height;
  const left = Math.max(12, Math.min(midX - popW / 2, canvasSize.width - rightReserved - popW - 12));
  // Smart vertical flip: open above the edge midpoint when near the bottom canvas toolbar
  const openBelow = midY + 14 + popH <= canvasSize.height - 62;
  const rawTop = openBelow ? midY + 14 : midY - popH - 14;
  const top = Math.max(12, Math.min(rawTop, canvasSize.height - popH - 62));

  return (
    <div
      role="region" tabIndex={-1} ref={focusTargetRef}
      aria-label={t('inspector.edgeDetails')} onKeyDown={onEscapeKey}
      data-edge-inspector-region={edge.id} inert={navigationHidden || undefined} aria-hidden={navigationHidden || undefined}
      style={fit.mode === 'viewport' ? { ...viewportInspectorStyle(preferred, false, canvasTop, viewportFrame), ...(navigationHidden ? { visibility: 'hidden' as const } : {}) }
        : { left: Math.round(left), top: Math.round(top), width: popW, maxHeight: popH }}
      onClick={(e) => e.stopPropagation()}
      className={`orkeva-dialog-in ${fit.mode === 'viewport' ? 'fixed z-[35]' : 'absolute z-30'} flex flex-col overflow-hidden rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]`}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-1.5 text-ui-12px font-medium text-[var(--text-primary)]">
          <span className="truncate">{src?.title ?? edge.source}</span>
          <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
          <span className="truncate">{dst?.title ?? edge.target}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span aria-hidden="true" className="whitespace-nowrap text-ui-10-5px text-[var(--text-secondary)]">
            {t(enabled ? 'inspector.edgeEnabled' : 'inspector.edgeDisabled')}
          </span>
          <span id={enableLabelId} className="sr-only">{t('inspector.edgeEnableSwitch')}</span>
          <EdgeEnabledSwitch edgeId={edge.id}
            checked={enabled}
            aria-labelledby={enableLabelId}
            aria-describedby={contextNotice ? contextNoticeId : undefined}
          />
          <IconButton size="auto" touchTarget="comfortable" label={t('inspector.closeEdgeDetails')} icon={<X className="h-3.5 w-3.5" />}
            onClick={event => {
              if (event.detail === 0 && document.activeElement === event.currentTarget) onBeforeKeyboardClose?.(event.currentTarget);
              selectEdge(null);
            }}
            className="rounded p-1" />
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3.5">
        <EdgeKindChoices edgeId={edge.id} kind={edge.edgeKind ?? 'context'} />

        {reservedOrder && <p className="text-ui-11px text-[var(--text-muted)]">
          {isZh ? '以下是底层连线的配置，不是本次等待会传递的材料。更改配置会使计划需要重新确认。'
            : 'These settings describe the underlying edge, not input from the wait. Changing them requires fresh approval.'}
        </p>}
        <EdgePayloadModeChoices edgeId={edge.id} mode={edge.payloadMode} />

        {contextNotice && (
          <p id={contextNoticeId} className="text-ui-11px text-[var(--text-muted)]">{contextNotice}</p>
        )}

        {src && dst && <EdgeBindingPreview key={JSON.stringify([activeTaskId, edge.id, src.id, dst.id])} source={src} target={dst} isZh={isZh} />}

        {supportsVerifyReviewShadow(graph, edge.id) && (
          <VerifyReviewShadow key={JSON.stringify([activeTaskId, graph.id, graph.createdAt, edge.id, edge.source, edge.target])}
            graph={graph} edgeId={edge.id} isZh={isZh} />
        )}

        {reviewDocument && <p className="text-ui-11px text-[var(--text-secondary)]">
          {reviewDocumentEdgeLabels(reviewDocument, isZh).notice}
        </p>}

        {reservedOrder && <p className="text-ui-11px text-[var(--text-secondary)]">
          {isZh ? '已设为仅等本批验证成功，不传内容；运行前核对连线。' : 'Configured to wait for Verify success in this batch without content. The link is checked before running.'}
        </p>}
        {reservedProof && <p className="text-ui-11px text-[var(--text-secondary)]">
          {isZh ? '本批验证结果 → 审查：运行时按已确认计划绑定。此处不预览上次结果。'
            : 'Verify result → Review: bound in the approved batch. No past result is previewed here.'}
        </p>}
        {extracted && (
          <div>
            <div className="mb-1 flex justify-between text-ui-11px text-[var(--text-muted)]">
              <span>{t('inspector.edgePayload')}</span>
              <span className="tabular-nums font-mono">{formatTokens(extracted.tokens)}</span>
            </div>
            <ScrollableReadingRegion label={t('inspector.edgePayload')} resetKey={JSON.stringify([graph.id, graph.createdAt, edge.id, edge.payloadMode])}
              className="max-h-36 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5 font-mono text-ui-10-5px text-[var(--text-secondary)]">
              <pre className="whitespace-pre-wrap">{extracted.content}</pre>
            </ScrollableReadingRegion>
          </div>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3.5 py-2">
        <EdgeEndpointNavigation
          sourceId={src?.id}
          targetId={dst?.id}
          labels={{ group: t('inspector.edgeEndpoints'), source: t('inspector.viewSource'), target: t('inspector.viewTarget') }}
          selectNode={selectNode}
        />
        <EdgeCutButton edgeId={edge.id} size="xs" />
      </div>
    </div>
  );
}
