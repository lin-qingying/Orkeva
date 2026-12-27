import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { useProviderStore } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';
import { beginRateCommit, changeRateDraft, finishRateCommit, recoverRateIssue, type RateFieldState } from './provider-rate-draft';

export function ProviderPriceRate({ id, providerId, confirmedRate }: {
  id: string;
  providerId: string;
  confirmedRate: number;
}) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const commitProviderRate = useProviderStore(s => s.commitProviderRate);
  const issue = useProviderStore(s => s.providerRateIssues.get(providerId));
  const [field, setField] = useState<RateFieldState>(() => recoverRateIssue({ draft: null }, issue));
  const live = useRef(field);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const publish = useCallback((next: RateFieldState) => {
    if (live.current === next) return;
    live.current = next;
    setField(next);
  }, []);
  useEffect(() => {
    publish(recoverRateIssue(live.current, issue));
  }, [issue, publish]);

  const commit = async (source: 'blur' | 'enter' | 'retry', badInput?: boolean) => {
    const previous = live.current;
    const next = beginRateCommit(previous, source, badInput);
    publish(next);
    if (!next.pending || next.pending === previous.pending) return;
    const attempt = next.pending;
    const result = await commitProviderRate(providerId, attempt.value).catch(() => ({ status: 'failed' as const }));
    if (mounted.current) publish(finishRateCommit(live.current, attempt, result));
  };

  const feedback = field.feedback;
  const canRetry = feedback?.kind === 'conflict' || feedback?.kind === 'failed';
  let message: string | undefined;
  if (feedback?.kind === 'conflict') {
    const rate = confirmedRate;
    message = isZh ? `倍率已在别处更新（当前：×${rate}）。已保留你的草稿。`
      : `Price rate changed elsewhere (current: ×${rate}). Your draft was kept.`;
  } else if (feedback?.kind === 'failed') {
    message = isZh ? '未能保存供应商倍率。已保留你的草稿。' : 'Could not save this provider rate. Your draft was kept.';
  } else if (feedback?.kind === 'invalid') {
    message = isZh ? '请输入大于 0 且不超过 1000 的倍率。' : 'Enter a rate greater than 0 and no more than 1000.';
  } else if (field.pending) {
    message = isZh ? '正在保存倍率…' : 'Saving rate…';
  }

  return (
    <div className="flex min-w-0 flex-col items-end gap-1 text-ui-11-5px text-[var(--text-secondary)]">
      <div className="flex items-center gap-2">
        <label htmlFor={id}>{isZh ? '供应商费率倍率' : 'Price rate'}</label>
        <div className="w-20">
          <Input id={id} mono type="number" step="any" min={0} max={1000}
            value={field.draft?.text ?? String(confirmedRate)}
            aria-describedby={message ? `${id}-status` : undefined}
            aria-invalid={feedback?.kind === 'invalid' || undefined}
            aria-busy={Boolean(field.pending) || undefined}
            onChange={event => publish(changeRateDraft(live.current, {
              text: event.target.value, badInput: event.target.validity.badInput,
            }))}
            onBlur={event => void commit('blur', event.currentTarget.validity.badInput)}
            onCommit={event => void commit('enter', event.currentTarget.validity.badInput)}
          />
        </div>
        <span aria-hidden className="font-mono text-ui-11px text-[var(--text-muted)]">×</span>
      </div>
      {message && (
        <div className="flex max-w-[16rem] flex-wrap items-center justify-end gap-x-2 text-right text-ui-11px">
          <span id={`${id}-status`} role={feedback ? 'alert' : 'status'}>{message}</span>
          {canRetry && (
            <Button variant="secondary" size="xs" onClick={event => {
              // Return focus from the one-use Retry control before it disappears.
              event.currentTarget.ownerDocument.getElementById(id)?.focus({ preventScroll: true });
              void commit('retry');
            }}>{isZh ? '重试' : 'Retry'}</Button>
          )}
        </div>
      )}
    </div>
  );
}
