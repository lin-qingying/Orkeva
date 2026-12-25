import { ActionButton } from '../../components/ui/ActionButton';
import { useProviderStore, type ProviderResource } from '../../stores/providerStore';
import { useI18n } from '../i18n';

export function providerResourceLabels(resource: ProviderResource, zh: boolean) {
  const labels = {
    providers: zh
      ? { loading: '正在加载已配置供应商…', error: '无法加载已配置供应商。', retry: '重试已配置供应商' }
      : { loading: 'Loading configured providers…', error: 'Could not load configured providers.', retry: 'Retry configured providers' },
    presets: zh
      ? { loading: '正在加载供应商模板…', error: '无法加载供应商模板。', retry: '重试供应商模板' }
      : { loading: 'Loading provider templates…', error: 'Could not load provider templates.', retry: 'Retry provider templates' },
    catalog: zh
      ? { loading: '正在加载价格目录状态…', error: '无法加载价格目录状态。', retry: '重试价格目录状态' }
      : { loading: 'Loading pricing catalog status…', error: 'Could not load the pricing catalog status.', retry: 'Retry pricing catalog status' },
  };
  return labels[resource];
}

/** A failed local resource read is never a confirmed empty list, and retry
 * performs only that GET (not a provider probe or remote catalog sync). */
export function ProviderResourceFeedback({ resource, focusAfterRetry }: {
  resource: ProviderResource; focusAfterRetry?: () => void;
}) {
  const read = useProviderStore(s => s.reads[resource]);
  const retry = useProviderStore(s => s.retryProviderResource);
  const zh = useI18n().locale === 'zh-CN';
  const label = providerResourceLabels(resource, zh);
  if (read.phase === 'ready') return null;
  if (read.phase !== 'error') return <p role="status" className="min-w-0 break-words text-xs text-[var(--text-muted)]">{label.loading}</p>;
  return <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
    <p role="alert" className="min-w-0 break-words text-[var(--text-secondary)]">
      {label.error} {read.confirmed ? (zh ? '当前显示上次确认的数据。' : 'Showing the last confirmed data.') : ''}
    </p>
    <ActionButton label={label.retry} tooltip={false} variant="secondary" size="xs"
      onClick={() => { focusAfterRetry?.(); void retry(resource); }}>{label.retry}</ActionButton>
  </div>;
}
