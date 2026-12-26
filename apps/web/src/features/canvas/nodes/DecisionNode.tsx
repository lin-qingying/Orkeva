import { EditorForm } from '../../../components/ui/EditorForm';
import { useId, useState } from 'react';
import type { GraphNode } from '@orkeva/shared';
import { Check, GitFork, Send } from 'lucide-react';
import { ActionButton, IconButton } from '../../../components/ui/ActionButton';
import { useI18n } from '../../../subsystems/i18n';
import { namedCanvasAction, useCanvasNodeActionTarget } from '../node-action-target';
import { customDecisionChoice, isRecordedDecision } from './canvas-decision-choice';
import { useCanvasNodeAction } from './use-canvas-node-action';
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
  const decision = useCanvasNodeAction(node.id, 'decision', isZh);
  const optionDescriptions = useId();
  const ds = node.decisionState;
  const [customInput, setCustomInput] = useState(ds?.customAnswer ?? '');
  const customChoice = customDecisionChoice(customInput);
  const customAlreadyCurrent = Boolean(customChoice && isRecordedDecision(ds, customChoice));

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
            <div className="truncate text-ui-12-5px font-semibold text-[var(--text-primary)]">
              {node.title}
            </div>
            <div className="font-mono text-ui-10px text-amber-500">
              {ds?.decidedAt !== undefined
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
        <p className="text-ui-11-5px leading-relaxed text-[var(--text-secondary)]">
          {ds?.question || node.prompt}
        </p>

        {ds && ds.options.length > 0 && (
          <div role="group" aria-label={namedCanvasAction(isZh ? '决定选项' : 'Decision options', target, isZh)}
            aria-busy={decision.pending || undefined}
            className="space-y-1.5">
            {ds.options.map((opt, index) => {
              const choice = { selectedOptionId: opt.id };
              const selected = isRecordedDecision(ds, choice);
              const description = optionDescriptions + '-option-' + index;
              const describedBy = [opt.recommended ? description + '-recommended' : undefined,
                opt.description ? description : undefined].filter(Boolean).join(' ') || undefined;
              return (
                <ActionButton label={opt.label} icon={selected && <Check aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />} iconPosition="after"
                  key={opt.id}
                  type="button"
                  variant="plain"
                  aria-label={opt.label}
                  aria-describedby={describedBy}
                  aria-pressed={selected}
                  aria-disabled={decision.pending || selected || undefined}
                  onClick={() => decision.run(target, choice)}
                  className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                    selected
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-ui-11-5px font-medium">
                      <span>{opt.label}</span>
                      {opt.recommended && (
                        <span id={description + '-recommended'} className="rounded bg-emerald-500/15 px-1 py-0.2 font-mono text-ui-9-5px text-emerald-500">
                          {isZh ? '推荐' : 'Rec'}
                        </span>
                      )}
                    </div>
                    {opt.description && (
                      <div id={description} className="mt-0.5 text-ui-10-5px text-[var(--text-muted)]">
                        {opt.description}
                      </div>
                    )}
                  </div>

                </ActionButton>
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
              if (customChoice) decision.run(target, customChoice);
            }}
          >
            <input
              type="text"
              aria-label={customLabel}
              value={customInput}
              onChange={(e) => setCustomInput(e.target.value)}
              placeholder={isZh ? '或输入你的自定义决定…' : 'Or type a custom decision…'}
              className="flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 text-ui-11-5px text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none focus:border-[var(--accent)]"
            />
            <IconButton
              type="submit"
              size="sm"
              variant="primary"
              disabled={!customChoice && !decision.pending}
              aria-disabled={decision.pending || customAlreadyCurrent || undefined}
              aria-busy={decision.pending || undefined}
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
