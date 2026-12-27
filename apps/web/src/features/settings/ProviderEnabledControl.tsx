import { useId, useRef } from 'react';
import type { ProviderConfig } from '@orkeva/shared';
import { ActionButton } from '../../components/ui/ActionButton';
import { Switch } from '../../components/ui/Switch';
import { useProviderStore } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';

/** The confirmed native switch, owned acknowledgement, and explicit retry form
 * one reusable row control. None of the failure/transport state lives in a caller. */
export function ProviderEnabledControl({ provider, targetName = provider.name, deleting = false }: {
  provider: Pick<ProviderConfig, 'id' | 'name' | 'enabled'>; targetName?: string; deleting?: boolean;
}) {
  const zh = useI18n().locale === 'zh-CN';
  const change = useProviderStore(s => s.providerEnabledChanges.get(provider.id));
  const setEnabled = useProviderStore(s => s.setProviderEnabled);
  const feedbackId = useId();
  const switchRef = useRef<HTMLButtonElement>(null);
  const pending = change?.phase === 'pending';
  const failed = change?.phase === 'failed';
  const retryLabel = (zh ? '重试供应商状态：' : 'Retry provider state: ') + targetName;
  return <div className="flex max-w-[118px] flex-col items-end gap-1 sm:max-w-[180px]">
    <Switch ref={switchRef} aria-label={(zh ? '启用供应商：' : 'Enable provider: ') + targetName}
      aria-describedby={change ? feedbackId : undefined} checked={provider.enabled} busy={pending} disabled={deleting}
      onChange={value => void setEnabled(provider.id, value)} />
    {pending && <p id={feedbackId} role="status" className="text-right text-ui-11px text-[var(--text-muted)]">
      {change.value ? (zh ? '正在启用…' : 'Enabling…') : (zh ? '正在禁用…' : 'Disabling…')}
    </p>}
    {failed && <div className="flex min-w-0 flex-col items-end gap-0.5">
      <p id={feedbackId} role="alert" className="min-w-0 break-words text-right text-ui-11px text-rose-600 dark:text-rose-300">
        {(zh ? '无法保存供应商状态：' : 'Could not save provider state: ') + targetName}
      </p>
      <ActionButton label={retryLabel} aria-label={retryLabel} tooltip={false} variant="secondary" size="xs" disabled={deleting}
        onClick={() => { switchRef.current?.focus({ preventScroll: true }); void setEnabled(provider.id, change.value); }}>
        {zh ? '重试' : 'Retry'}
      </ActionButton>
    </div>}
  </div>;
}
