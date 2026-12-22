import { EditorForm } from '../../../components/ui/EditorForm';
import { useState } from 'react';
import type { GraphNode } from '@orkeva/shared';
import { Check, GitFork, Send } from 'lucide-react';
import { IconButton } from '../../../components/ui/ActionButton';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useI18n } from '../../../subsystems/i18n';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import { namedCanvasAction, useCanvasNodeActionTarget } from '../node-action-target';
import {
  getNodeFrameClasses,
  NodeStatusIndicator,
  OmniHandles,
  type NodeHighlightState,
} from './NodePrimitives';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
  isShaking: boolean;
}

/**
 * Interactive On-Canvas Decision Card:
 * Allows users to click an option or type a custom choice directly on the graph
 * without leaving the canvas, immediately unblocking dependent downstream nodes.
 */
export function DecisionNode({ node, highlightState, isShaking }: Props) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const target = useCanvasNodeActionTarget(node, isZh);
  const customLabel = namedCanvasAction(isZh ? '自定义决定' : 'Custom decision', target, isZh);
  const submitLabel = isZh ? '提交决定' : 'Submit decision';
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const notify = useNotificationStore((s) => s.notify);

  const ds = node.decisionState;
  const [customInput, setCustomInput] = useState(ds?.customAnswer ?? '');
  const [submitting, setSubmitting] = useState(false);

  const handleChoose = async (optionId?: string, customAnswer?: string) => {
    if (!activeTaskId || submitting) return;
    setSubmitting(true);
    try {
      await apiClient.resolveDecision(activeTaskId, node.id, {
        selectedOptionId: optionId,
        customAnswer: customAnswer?.trim() || undefined,
      });
      notify(isZh ? '已确认决策，正在继续推进' : 'Decision recorded', { kind: 'success' });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Decision failed', { kind: 'error' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className={`orkeva-node-grow group relative w-[312px] rounded-2xl border bg-[var(--bg-panel)] shadow-xs transition-all duration-180 ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
    >
      <div className="absolute top-3 bottom-3 left-0 w-[3px] rounded-r-full bg-amber-500" />
      <OmniHandles />

      <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-amber-500/30 bg-amber-500/12 text-amber-500">
            <GitFork className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
              {node.title}
            </div>
            <div className="font-mono text-[10px] text-amber-500">
              {ds?.decidedAt
                ? isZh
                  ? '已拍板'
                  : 'DECIDED'
                : isZh
                  ? '等待你拍板'
                  : 'NEEDS DECISION'}
            </div>
          </div>
        </div>
        <NodeStatusIndicator node={node} />
      </div>

      <div className="nodrag nopan space-y-2 px-3.5 pb-3" onClick={(e) => e.stopPropagation()}>
        <p className="text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
          {ds?.question || node.prompt}
        </p>

        {ds && ds.options.length > 0 && (
          <div className="space-y-1.5">
            {ds.options.map((opt) => {
              const selected = ds.selectedOptionId === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleChoose(opt.id)}
                  className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-medium">
                      <span>{opt.label}</span>
                      {opt.recommended && (
                        <span className="rounded bg-emerald-500/15 px-1 py-0.2 font-mono text-[9.5px] text-emerald-500">
                          {isZh ? '推荐' : 'Rec'}
                        </span>
                      )}
                    </div>
                    {opt.description && (
                      <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                        {opt.description}
                      </div>
                    )}
                  </div>
                  {selected && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />}
                </button>
              );
            })}
          </div>
        )}

        {(ds?.allowCustom ?? true) && (
          <EditorForm
            aria-label={customLabel}
            className="flex gap-1.5 pt-0.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (customInput.trim()) void handleChoose(undefined, customInput);
            }}
          >
            <input
              type="text"
              aria-label={customLabel}
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              placeholder={isZh ? '或输入你的自定义决定…' : 'Or type a custom decision…'}
              className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-[11.5px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
            />
            <IconButton
              type="submit"
              size="sm"
              variant="primary"
              disabled={!customInput.trim() || submitting}
              label={submitLabel}
              aria-label={namedCanvasAction(submitLabel, target, isZh)}
              icon={<Send className="h-3 w-3" />}
            />
          </EditorForm>
        )}
      </div>
    </div>
  );
}
