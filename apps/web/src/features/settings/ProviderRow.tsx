import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ProviderConfig } from '@orkeva/shared';
import { ChevronRight, KeyRound, Trash2 } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { useProviderStore } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';
import { ProviderEnabledControl } from './ProviderEnabledControl';

/** The row owns its actual confirmation target, pending/error presentation
 * and focus; the store owns membership, transport and acknowledgement. */
export function ProviderRow({ provider: p, targetName, onEdit, collectionHeading }: {
  provider: ProviderConfig;
  targetName: string;
  onEdit: () => void;
  collectionHeading: RefObject<HTMLHeadingElement | null>;
}) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const getMembership = useProviderStore(s => s.getProviderMembership);
  const deleteProvider = useProviderStore(s => s.deleteProvider);
  const change = useProviderStore(s => s.providerDeleteChanges.get(p.id));
  const feedback = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState<{ membership: symbol; name: string; trigger: HTMLButtonElement } | null>(null);
  const pending = change?.phase === 'pending';
  const failed = change?.phase === 'failed';
  const retryVisible = failed || Boolean(change?.retrying);
  const confirmation = opening && !pending && getMembership(p.id) === opening.membership ? opening : null;
  const isDeleting = () => useProviderStore.getState().providerDeleteChanges.get(p.id)?.phase === 'pending';
  const open = (trigger: HTMLButtonElement) => {
    const membership = getMembership(p.id);
    if (isDeleting() || !membership) return;
    setOpening({ membership, name: targetName, trigger });
  };
  const retryName = (zh ? '重试删除供应商：' : 'Retry provider deletion: ') + targetName;

  useLayoutEffect(() => {
    const row = rowRef.current;
    return () => {
      if (!row || !row.contains(row.ownerDocument.activeElement)) return;
      // A confirmed removal may remove the focused pending (ARIA-disabled)
      // trigger. Never steal focus from another row/editor/dialog after it.
      const doc = row.ownerDocument;
      queueMicrotask(() => {
        if (!row.isConnected && doc.activeElement === doc.body && collectionHeading.current?.isConnected) {
          collectionHeading.current.focus({ preventScroll: true });
        }
      });
    };
  }, [collectionHeading]);

  const pickedCount = p.models.filter(m => m.picked).length;
  const activeKeys = p.keys.filter(k => k.enabled && k.hasApiKey).length;
  const endpointPreview = p.endpoints[p.primaryProtocol] || p.endpoints.chat || p.endpoints.anthropic ||
    p.endpoints.responses || p.endpoints.gemini;

  return <div ref={rowRef} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-3 transition hover:border-[var(--border-default)] sm:px-4">
    <div className="flex items-center justify-between gap-2 sm:gap-4">
      <ActionButton label={targetName} variant="plain" icon={<ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />} iconPosition="after"
        type="button" aria-disabled={pending || undefined} aria-busy={pending || undefined}
        onClick={() => { if (!isDeleting()) onEdit(); }}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left aria-disabled:cursor-wait aria-disabled:opacity-60 sm:gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`min-w-0 text-ui-13-5px font-medium text-[var(--text-primary)] ${targetName !== p.name ? 'break-all' : 'truncate'}`}>{targetName}</span>
            <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-ui-10px text-[var(--text-muted)]">{p.primaryProtocol}</span>
            {p.lastError && <span className="rounded bg-rose-500/12 px-1.5 py-0.5 text-ui-10px text-rose-500">{t('settings.providers.connError')}</span>}
          </div>
          <div className="tabular-nums mt-1 flex flex-wrap items-center gap-2.5 font-mono text-ui-11px text-[var(--text-muted)]">
            {endpointPreview && <span className="max-w-[260px] truncate">{endpointPreview}</span>}
            <span className="inline-flex items-center gap-1"><KeyRound aria-hidden="true" className="h-3 w-3" />{t('settings.providers.keysCount', { active: activeKeys, total: p.keys.length })}</span>
            <span>{t('settings.providers.modelsCount', { picked: pickedCount, total: p.models.length })}</span>
          </div>
        </div>
      </ActionButton>
      <div className="flex shrink-0 items-center gap-2.5 border-l border-[var(--border-subtle)] pl-2 sm:pl-3">
        <ProviderEnabledControl provider={p} targetName={targetName} deleting={pending} />
        <IconButton size="auto" tone="danger" label={t('settings.providers.deleteTitle', { name: targetName })}
          icon={<Trash2 className="h-3.5 w-3.5" />} aria-disabled={pending || undefined} aria-busy={pending || undefined}
          aria-describedby={change ? feedback : undefined}
          onClick={event => open(event.currentTarget)} className="rounded p-1 aria-disabled:cursor-wait aria-disabled:opacity-55" />
      </div>
    </div>
    {change && <div className="mt-2 flex min-w-0 flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] pt-2">
      <p id={feedback} role={failed ? 'alert' : 'status'}
        className={`min-w-0 flex-1 break-words text-ui-11px ${failed ? 'text-rose-600 dark:text-rose-300' : 'text-[var(--text-muted)]'}`}>
        {(failed ? (zh ? '无法删除供应商：' : 'Could not delete provider: ') : (zh ? '正在删除供应商：' : 'Deleting provider: ')) + targetName}
      </p>
      {retryVisible && <ActionButton label={retryName} aria-label={retryName} tooltip={false} variant="secondary" size="xs"
        aria-describedby={feedback} aria-disabled={pending || undefined} aria-busy={pending || undefined}
        onClick={event => open(event.currentTarget)} className="aria-disabled:cursor-wait aria-disabled:opacity-55">{zh ? '重试' : 'Retry'}</ActionButton>}
    </div>}
    <ConfirmDialog open={Boolean(confirmation)} title={t('settings.providers.deleteTitle', { name: confirmation?.name ?? targetName })}
      description={t('settings.providers.deleteDesc')} confirmLabel={t('common.delete')} cancelLabel={t('common.cancel')} danger
      returnFocus={confirmation?.trigger} onClose={() => setOpening(null)}
      onConfirm={() => { if (confirmation) void deleteProvider(p.id, confirmation.membership); }} />
  </div>;
}
