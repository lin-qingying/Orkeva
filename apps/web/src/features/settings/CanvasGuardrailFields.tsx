import { useId, useRef, useSyncExternalStore } from 'react';
import { Plus, X } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { NumberInput } from '../../components/ui/NumberInput';
import { Input } from '../../components/ui/Input';
import { useFieldControlLabels } from '../../components/ui/field-control-labels';
import { useI18n } from '../../subsystems/i18n';
import { useSettingsStore } from '../../stores/settingsStore';
import { guardrailRounds, protectedPatterns, roundsRules } from './guardrail-drafts';

export function GuardrailRoundsField({ id, label }: { id: string; label: string }) {
  const zh = useI18n().locale === 'zh-CN';
  const { describedBy } = useFieldControlLabels();
  const failedId = useId();
  const host = useRef<HTMLDivElement>(null);
  const authority = useSettingsStore(s => s.confirmedGuardrails?.maxAutoFixRounds ?? s.settings?.guardrails.maxAutoFixRounds ?? 3);
  const draft = useSyncExternalStore(guardrailRounds.subscribe, guardrailRounds.snapshot, guardrailRounds.snapshot);
  const pending = draft?.phase === 'saving', failed = draft?.phase === 'failed';
  // Keep the usual one-Tab commit for valid native numeric input. Recovery
  // actions enter the focus order only for invalid or rejected drafts.
  const recovery = !!draft && !pending && (failed || !guardrailRounds.isValid());
  const focus = () => host.current?.querySelector('input')?.focus({ preventScroll: true });
  return <div ref={host} className="w-[130px] max-w-[40vw] sm:w-[160px]"
    onBlur={event => {
      if (event.currentTarget.contains(event.relatedTarget)) return;
      void guardrailRounds.commit();
    }}>
    <NumberInput id={id} mono {...roundsRules}
      draft={{ text: draft?.text ?? String(authority), badInput: !!(draft && 'badInput' in draft && draft.badInput) }}
      onDraftChange={next => guardrailRounds.change(next.text, next.badInput)}
      aria-busy={pending || undefined}
      aria-describedby={failed ? [describedBy, failedId].filter(Boolean).join(' ') : describedBy}
      onCommit={event => {
        void guardrailRounds.commit('explicit');
        if (guardrailRounds.isValid()) event.currentTarget.blur();
      }} />
    {pending && <p role="status" className="mt-1 text-ui-11px text-[var(--text-muted)]">{zh ? '正在保存…' : 'Saving…'}</p>}
    {failed && <p id={failedId} role="alert" className="mt-1 break-words text-ui-11px text-rose-600 dark:text-rose-300">
      {zh ? '无法保存自动修复轮次' : 'Could not save auto-fix rounds'}
    </p>}
    {recovery && <div className="mt-1 flex flex-wrap gap-1">
      {failed && <ActionButton label={zh ? '重试保存自动修复轮次' : 'Retry auto-fix rounds'}
        aria-label={zh ? '重试保存自动修复轮次' : 'Retry auto-fix rounds'} tooltip={false} variant="secondary" size="xs"
        onClick={() => { focus(); void guardrailRounds.commit('explicit'); }}>{zh ? '重试' : 'Retry'}</ActionButton>}
      <ActionButton label={(zh ? '恢复已保存值：' : 'Restore saved value: ') + label}
        aria-label={(zh ? '恢复已保存值：' : 'Restore saved value: ') + label} tooltip={false} variant="secondary" size="xs"
        onClick={() => { guardrailRounds.cancel(); focus(); }}>{zh ? '恢复' : 'Restore'}</ActionButton>
    </div>}
  </div>;
}

export function ProtectedCommandPatterns() {
  const zh = useI18n().locale === 'zh-CN';
  const feedbackId = useId();
  const host = useRef<HTMLDivElement>(null);
  const patterns = useSettingsStore(s => s.confirmedGuardrails?.blockedCommandPatterns ?? s.settings?.guardrails.blockedCommandPatterns);
  const draft = useSyncExternalStore(protectedPatterns.subscribe, protectedPatterns.snapshot, protectedPatterns.snapshot);
  const locked = !!(draft.pending || draft.failed);
  const known = patterns ?? [];
  const text = draft.text.trim();
  const canAdd = !locked && Boolean(text) && !known.includes(text);
  const focus = () => host.current?.querySelector('input')?.focus({ preventScroll: true });
  const submit = () => { if (canAdd) void protectedPatterns.add(); };
  return <div ref={host} className="space-y-2.5 px-4 py-3">
    <div>
      <div className="text-ui-12-5px font-medium text-[var(--text-primary)]">{zh ? '高危命令拦截模式' : 'Protected command patterns'}</div>
      <div className="mt-0.5 text-ui-11-5px text-[var(--text-muted)]">
        {zh ? '命中下列关键字的 Shell 命令将触发原地轻确认' : 'Matching shell commands require inline confirmation'}
      </div>
    </div>
    <div className="flex flex-wrap gap-1.5" aria-busy={!!draft.pending || undefined}>
      {known.map(pattern => <span key={pattern}
        className="inline-flex max-w-full items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-0.5 font-mono text-ui-11px text-[var(--text-secondary)]">
        <span className="min-w-0 break-all">{pattern}</span>
        <IconButton size="auto" tone="danger" label={zh ? '移除规则 ' + pattern : 'Remove pattern ' + pattern}
          icon={<X className="h-2.5 w-2.5" />} aria-disabled={locked || undefined}
          aria-busy={draft.pending?.kind === 'remove' && draft.pending.pattern === pattern || undefined}
          onClick={() => { if (!locked) void protectedPatterns.remove(pattern); }} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-45" />
      </span>)}
    </div>
    <div className="flex gap-2">
      <Input mono value={draft.text} onChange={event => protectedPatterns.change(event.target.value)}
        onCommit={submit} aria-busy={!!draft.pending || undefined} aria-describedby={draft.failed ? feedbackId : undefined}
        placeholder={zh ? '新增拦截命令片段（如 git reset --hard）' : 'Add pattern (e.g. git reset --hard)'} />
      <ActionButton label={zh ? '添加' : 'Add'} icon={<Plus className="h-3.5 w-3.5" />} variant="secondary" size="sm"
        aria-disabled={!canAdd || undefined} aria-busy={draft.pending?.kind === 'add' || undefined}
        onClick={submit} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-45" />
    </div>
    {draft.pending && <p role="status" className="text-ui-11px text-[var(--text-muted)]">{zh ? '正在保存拦截规则…' : 'Saving protected pattern change…'}</p>}
    {draft.failed && <div className="space-y-1">
      <p id={feedbackId} role="alert" className="break-words text-ui-11px text-rose-600 dark:text-rose-300">
        {zh ? '无法保存拦截规则修改' : 'Could not save protected pattern change'}
        {': '}{draft.failed.pattern}
      </p>
      <div className="flex flex-wrap gap-1.5">
        <ActionButton label={zh ? '重试保存拦截规则' : 'Retry protected pattern change'} variant="secondary" size="xs"
          tooltip={false} aria-label={zh ? '重试保存拦截规则' : 'Retry protected pattern change'}
          onClick={() => { focus(); void protectedPatterns.retry(); }}>{zh ? '重试' : 'Retry'}</ActionButton>
        <ActionButton label={zh ? '放弃失败的规则修改' : 'Discard failed pattern change'} variant="secondary" size="xs"
          tooltip={false} aria-label={zh ? '放弃失败的规则修改' : 'Discard failed pattern change'}
          onClick={() => { protectedPatterns.discardFailure(); focus(); }}>{zh ? '放弃此次修改' : 'Discard attempt'}</ActionButton>
      </div>
    </div>}
  </div>;
}
