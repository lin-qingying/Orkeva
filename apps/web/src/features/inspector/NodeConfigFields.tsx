import { isInspectorNavigationFocusTarget } from '../canvas/canvas-inspector-placement';
import { useId, useRef, type ReactNode } from 'react';
import { Terminal } from 'lucide-react';
import type { GraphNode } from '@orkeva/shared';
import { ActionButton } from '../../components/ui/ActionButton';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { NumberInput } from '../../components/ui/NumberInput';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { FieldControlLabelContext } from '../../components/ui/field-control-labels';
import { useI18n } from '../../subsystems/i18n';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { isReviewModelSettingsFocusTarget } from './review-model-settings-navigation';
import type { NodeConfigFieldsOwner } from './node-config-fields';

type Field = NodeConfigFieldsOwner[keyof Pick<NodeConfigFieldsOwner, 'model' | 'reasoningEffort' | 'budgetTokens' | 'toolPermissions' | 'inheritGoal'>];

function ConfigFieldRow({ label, field, native = false, render }: {
  label: string; field: Field; native?: boolean;
  render: (labelId: string, controlId: string, feedbackId: string | undefined) => ReactNode;
}) {
  const id = useId(), labelId = id + '-label', controlId = id + '-control', feedbackId = id + '-feedback';
  const { locale } = useI18n();
  const zh = locale === 'zh-CN';
  const row = useRef<HTMLDivElement>(null);
  const draft = field.getDraft(), pending = field.isPending(), failed = draft?.phase === 'failed';
  const feedback = failed ? (zh ? '保存未获确认，草稿已保留。' : 'Save not confirmed. Your edit was kept.')
    : pending ? (zh ? '正在保存…' : 'Saving…') : undefined;
  const retry = () => {
    // The retry action is transient. Return focus to the owning field first.
    row.current?.querySelector<HTMLElement>('input, button:not([data-config-retry])')?.focus({ preventScroll: true });
    void field.commit('explicit');
  };
  return <div ref={row} className="min-w-0 space-y-1">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      {native
        ? <label id={labelId} htmlFor={controlId} className="text-ui-12px text-[var(--text-secondary)]">{label}</label>
        : <span id={labelId} className="text-ui-12px text-[var(--text-secondary)]">{label}</span>}
      <FieldControlLabelContext.Provider value={{ labelledBy: labelId, describedBy: feedback ? feedbackId : undefined }}>
        {render(labelId, controlId, feedback ? feedbackId : undefined)}
      </FieldControlLabelContext.Provider>
    </div>
    {feedback && <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 text-ui-11px">
      <span id={feedbackId} role={failed ? 'alert' : 'status'} className={failed ? 'text-rose-600 dark:text-rose-300' : 'text-[var(--text-muted)]'}>{feedback}</span>
      {failed && <ActionButton variant="secondary" size="xs" tooltip={false} label={zh ? '重试' : 'Retry'} data-config-retry
        aria-label={zh ? '重试：' + label : 'Retry: ' + label} onClick={retry} />}
    </div>}
  </div>;
}

export function NodeConfigFields({ node, owner, onOpenTool }: {
  node: GraphNode; owner: NodeConfigFieldsOwner; onOpenTool?: () => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const { options } = useModelCatalog();
  const matched = options.find(m => m.value === (node.config.model || node.meta?.lastModelUsed));
  const efforts = matched?.supportedEfforts?.length ? matched.supportedEfforts : ['low', 'medium', 'high'];
  // Preserve the truthful current value even if a later catalog no longer lists it.
  const effortOptions = [...new Set(['', ...efforts, node.config.reasoningEffort ?? ''])];
  const labelsZh: Record<string, string> = { '': '默认', none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高' };
  const budgetDraft = owner.budgetTokens.getDraft();
  return <>
    <ConfigFieldRow label={zh ? '节点模型覆盖' : 'Model override'} field={owner.model}
      render={() => <ModelSelect ariaBusy={owner.model.isPending()} lockWhileBusy size="xs" align="right" allowUnset
        unsetLabel={t('common.inherit')} value={node.config.model} onChange={owner.model.choose} className="w-[180px] max-w-full" />} />
    <ConfigFieldRow label={zh ? '思考强度覆盖' : 'Reasoning effort'} field={owner.reasoningEffort}
      render={() => <SegmentedControl appearance="chips" value={node.config.reasoningEffort ?? ''}
        busy={owner.reasoningEffort.isPending()} onChange={owner.reasoningEffort.choose}
        options={effortOptions.map(effort => ({ value: effort, label: zh ? (labelsZh[effort] ?? effort) : effort || 'auto' }))} />} />
    {onOpenTool && <ActionButton label={zh ? '打开交互工作台' : 'Open interactive workbench'} icon={<Terminal className="h-3.5 w-3.5" />}
      variant="primary" size="sm" className="w-full" onClick={onOpenTool} />}
    <ConfigFieldRow label={zh ? '上下文预算 (tokens)' : 'Context budget'} native field={owner.budgetTokens}
      render={(labelId, controlId, feedbackId) => <div className="min-w-0 w-28">
        <NumberInput id={controlId} mono min={2000} max={200000} aria-labelledby={labelId} aria-describedby={feedbackId}
          aria-busy={owner.budgetTokens.isPending() || undefined}
          draft={{ text: budgetDraft?.text ?? String(node.config.budgetTokens), badInput: !!(budgetDraft && 'badInput' in budgetDraft && budgetDraft.badInput) }}
          onDraftChange={draft => owner.budgetTokens.change(draft.text, draft.badInput)}
          onBlur={event => { if (!isReviewModelSettingsFocusTarget(event.relatedTarget) && !isInspectorNavigationFocusTarget(event.relatedTarget)) void owner.budgetTokens.commit(); }}
          onCommit={() => { void owner.budgetTokens.commit('explicit'); }} />
      </div>} />
    <ConfigFieldRow label={zh ? '工具权限' : 'Tool permissions'} field={owner.toolPermissions}
      render={() => <SegmentedControl value={node.config.toolPermissions}
        busy={owner.toolPermissions.isPending()} onChange={owner.toolPermissions.choose}
        options={[
          { value: 'read-only', label: zh ? '只读' : 'Read-only' },
          { value: 'workspace-write', label: zh ? '可写代码' : 'Write' },
          ...(node.config.toolPermissions === 'full' ? [{ value: 'full' as const, label: zh ? '完全权限（当前）' : 'Full access (current)' }] : []),
        ]} />} />
    <ConfigFieldRow label={zh ? '继承顶层目标锚点' : 'Inherit root goal'} field={owner.inheritGoal}
      render={(labelId, _, feedbackId) => <Switch checked={node.config.inheritGoal} busy={owner.inheritGoal.isPending()}
        aria-labelledby={labelId} aria-describedby={feedbackId} onChange={owner.inheritGoal.choose} />} />
  </>;
}
