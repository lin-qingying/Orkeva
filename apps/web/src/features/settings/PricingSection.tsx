import { useState } from 'react';
import type { ModelPricing, ProviderConfig, ProviderModelEntry } from '@orkeva/shared';
import { DollarSign, RefreshCw, RotateCcw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { SectionCard } from '../../components/ui/SectionCard';
import { Tooltip } from '../../components/ui/Tooltip';
import { apiClient } from '../../services/api-client';
import { useProviderStore } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

function formatPriceCell(val?: number): string {
  if (val === undefined || val === null) return '';
  return String(val);
}

export function PricingSection() {
  const { locale, formatDateTime } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);

  const providers = useProviderStore((s) => s.providers);
  const catalogStatus = useProviderStore((s) => s.catalogStatus);
  const syncing = useProviderStore((s) => s.syncingCatalog);
  const syncCatalog = useProviderStore((s) => s.syncCatalog);
  const updateProvider = useProviderStore((s) => s.updateProvider);

  const [rateDrafts, setRateDrafts] = useState<Record<string, string>>({});
  const [editingCell, setEditingCell] = useState<{
    providerId: string;
    modelId: string;
    input: string;
    output: string;
    cacheRead: string;
    cacheWrite: string;
  } | null>(null);

  const handleSync = async () => {
    try {
      const status = await syncCatalog();
      notify(
        isZh
          ? `已同步最新目录与定价（${status.modelCount} 个模型）`
          : `Synced catalog & pricing (${status.modelCount} models)`,
        { kind: 'success' },
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sync failed', { kind: 'error' });
    }
  };

  const openInlineEditor = (provider: ProviderConfig, model: ProviderModelEntry) => {
    setEditingCell({
      providerId: provider.id,
      modelId: model.id,
      input: formatPriceCell(model.pricing?.input),
      output: formatPriceCell(model.pricing?.output),
      cacheRead: formatPriceCell(model.pricing?.cacheRead),
      cacheWrite: formatPriceCell(model.pricing?.cacheWrite),
    });
  };

  const parseNum = (s: string): number | undefined => {
    const t = s.trim();
    if (!t) return undefined;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const saveInlinePrice = async (provider: ProviderConfig, model: ProviderModelEntry) => {
    if (!editingCell) return;
    const nextPricing: ModelPricing = {
      input: parseNum(editingCell.input),
      output: parseNum(editingCell.output),
      cacheRead: parseNum(editingCell.cacheRead),
      cacheWrite: parseNum(editingCell.cacheWrite),
      currency: model.pricing?.currency ?? 'USD',
      source: 'manual',
      overridden: true,
    };
    const nextModels = provider.models.map((m) =>
      m.id === model.id ? { ...m, pricing: nextPricing } : m,
    );
    try {
      await updateProvider(provider.id, { models: nextModels });
      setEditingCell(null);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Save failed', { kind: 'error' });
    }
  };

  const resetModelPrice = async (provider: ProviderConfig, model: ProviderModelEntry) => {
    try {
      const { fact } = await apiClient.lookupCatalogModel(model.id, provider.presetId);
      const nextModels = provider.models.map((m) =>
        m.id === model.id ? { ...m, pricing: fact?.pricing } : m,
      );
      await updateProvider(provider.id, { models: nextModels });
      notify(isZh ? '已恢复目录同步定价' : 'Reset to synced catalog pricing', { kind: 'info' });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Reset failed', { kind: 'error' });
    }
  };

  return (
    <div className="space-y-5">
      {/* Live Pricing Catalog Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
            <DollarSign className="h-4.5 w-4.5" />
          </span>
          <div>
            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
              {isZh ? '自动模型目录与定价源 (models.dev)' : 'Automatic Model & Pricing Catalog (models.dev)'}
            </div>
            <div className="tabular-nums mt-0.5 text-[11.5px] text-[var(--text-muted)]">
              {catalogStatus?.syncedAt
                ? isZh
                  ? `已索引 ${catalogStatus.modelCount} 个模型 · 上次同步 ${formatDateTime(catalogStatus.syncedAt)}`
                  : `${catalogStatus.modelCount} models indexed · Last synced ${formatDateTime(catalogStatus.syncedAt)}`
                : isZh
                  ? '尚未同步远端价格目录'
                  : 'Catalog not synced yet'}
            </div>
          </div>
        </div>

        <Button variant="secondary" size="sm" disabled={syncing} onClick={() => void handleSync()}>
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>
            {syncing
              ? isZh
                ? '同步中…'
                : 'Syncing…'
              : isZh
                ? '立即同步最新价格'
                : 'Sync latest pricing'}
          </span>
        </Button>
      </div>

      {/* Per-Provider Pricing Tables */}
      {providers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] py-12 text-center text-[12.5px] text-[var(--text-muted)]">
          {isZh
            ? '请先在「供应商与模型」中添加供应商并拉取模型，此处将自动匹配并展示每个模型的单价。'
            : 'Add a provider and fetch models first. Official pricing will populate automatically here.'}
        </div>
      ) : (
        providers.map((provider) => (
          <SectionCard
            key={provider.id}
            title={provider.name}
            action={
              <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                <span>{isZh ? '供应商费率倍率' : 'Price rate'}</span>
                <div className="w-20">
                  <Input
                    mono
                    type="number"
                    step="0.05"
                    min={0.01}
                    max={1000}
                    value={rateDrafts[provider.id] ?? String(provider.priceRate)}
                    onChange={(e) =>
                      setRateDrafts((prev) => ({ ...prev, [provider.id]: e.target.value }))
                    }
                    onBlur={() => {
                      const raw = rateDrafts[provider.id];
                      if (raw === undefined) return;
                      const val = Number(raw);
                      setRateDrafts((prev) => {
                        const next = { ...prev };
                        delete next[provider.id];
                        return next;
                      });
                      if (Number.isFinite(val) && val > 0 && val !== provider.priceRate) {
                        const clamped = Math.min(1000, Math.max(0.001, val));
                        void updateProvider(provider.id, { priceRate: clamped }).catch((err) =>
                          notify(err instanceof Error ? err.message : 'Failed to update rate', {
                            kind: 'error',
                          }),
                        );
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                  />
                </div>
                <span className="font-mono text-[11px] text-[var(--text-muted)]">×</span>
              </div>
            }
          >
            {provider.models.length === 0 ? (
              <div className="px-4 py-5 text-[12px] text-[var(--text-muted)]">
                {isZh ? '该供应商下暂无模型。' : 'No models under this provider yet.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-input)] text-[10.5px] text-[var(--text-muted)]">
                      <th className="px-4 py-2 font-medium">{isZh ? '模型' : 'Model'}</th>
                      <th className="px-3 py-2 font-medium">{isZh ? '输入 / 1M' : 'Input / 1M'}</th>
                      <th className="px-3 py-2 font-medium">{isZh ? '输出 / 1M' : 'Output / 1M'}</th>
                      <th className="px-3 py-2 font-medium">{isZh ? '缓存读 / 1M' : 'Cache Read'}</th>
                      <th className="px-3 py-2 font-medium">{isZh ? '缓存写 / 1M' : 'Cache Write'}</th>
                      <th className="px-3 py-2 font-medium">{isZh ? '来源' : 'Source'}</th>
                      <th className="px-4 py-2 text-right font-medium">{isZh ? '操作' : 'Action'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {provider.models.map((m) => {
                      const isEditing =
                        editingCell?.providerId === provider.id && editingCell?.modelId === m.id;
                      const p = m.pricing;
                      const sym = p?.currency === 'CNY' ? '¥' : '$';
                      const fmt = (v?: number) =>
                        v === undefined ? '—' : `${sym}${(v * provider.priceRate).toFixed(v < 1 ? 3 : 2)}`;

                      return (
                        <tr key={m.id} className="hover:bg-[var(--bg-hover)]">
                          <td className="px-4 py-2.5 font-mono text-[11.5px] text-[var(--text-primary)]">
                            <div>{m.displayName || m.id}</div>
                            {m.displayName && m.displayName !== m.id && (
                              <div className="text-[10px] text-[var(--text-muted)]">{m.id}</div>
                            )}
                          </td>

                          {isEditing ? (
                            <>
                              <td className="px-2 py-2">
                                <Input
                                  mono
                                  type="number"
                                  step="0.01"
                                  value={editingCell.input}
                                  onChange={(e) =>
                                    setEditingCell({ ...editingCell, input: e.target.value })
                                  }
                                />
                              </td>
                              <td className="px-2 py-2">
                                <Input
                                  mono
                                  type="number"
                                  step="0.01"
                                  value={editingCell.output}
                                  onChange={(e) =>
                                    setEditingCell({ ...editingCell, output: e.target.value })
                                  }
                                />
                              </td>
                              <td className="px-2 py-2">
                                <Input
                                  mono
                                  type="number"
                                  step="0.01"
                                  value={editingCell.cacheRead}
                                  onChange={(e) =>
                                    setEditingCell({ ...editingCell, cacheRead: e.target.value })
                                  }
                                />
                              </td>
                              <td className="px-2 py-2">
                                <Input
                                  mono
                                  type="number"
                                  step="0.01"
                                  value={editingCell.cacheWrite}
                                  onChange={(e) =>
                                    setEditingCell({ ...editingCell, cacheWrite: e.target.value })
                                  }
                                />
                              </td>
                              <td className="px-3 py-2 text-[11px] text-[var(--text-muted)]">
                                {isZh ? '编辑中' : 'Editing'}
                              </td>
                              <td className="px-4 py-2 text-right">
                                <div className="flex justify-end gap-1">
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => setEditingCell(null)}
                                  >
                                    {isZh ? '取消' : 'Cancel'}
                                  </Button>
                                  <Button
                                    variant="primary"
                                    size="xs"
                                    onClick={() => void saveInlinePrice(provider, m)}
                                  >
                                    {isZh ? '保存' : 'Save'}
                                  </Button>
                                </div>
                              </td>
                            </>
                          ) : (
                            <>
                              <td className="tabular-nums px-3 py-2.5 font-mono text-[11.5px] text-[var(--text-secondary)]">
                                {fmt(p?.input)}
                              </td>
                              <td className="tabular-nums px-3 py-2.5 font-mono text-[11.5px] text-[var(--text-secondary)]">
                                {fmt(p?.output)}
                              </td>
                              <td className="tabular-nums px-3 py-2.5 font-mono text-[11.5px] text-[var(--text-muted)]">
                                {fmt(p?.cacheRead)}
                              </td>
                              <td className="tabular-nums px-3 py-2.5 font-mono text-[11.5px] text-[var(--text-muted)]">
                                {fmt(p?.cacheWrite)}
                              </td>
                              <td className="px-3 py-2.5 text-[10.5px]">
                                {p?.overridden ? (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-500">
                                    {isZh ? '自定义' : 'Custom'}
                                  </span>
                                ) : p ? (
                                  <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[var(--text-muted)]">
                                    {p.source === 'upstream'
                                      ? isZh
                                        ? '上游'
                                        : 'Upstream'
                                      : isZh
                                        ? '目录'
                                        : 'Catalog'}
                                  </span>
                                ) : (
                                  <span className="text-[var(--text-muted)]">—</span>
                                )}
                              </td>
                              <td className="px-4 py-2.5 text-right">
                                <div className="flex justify-end gap-1">
                                  {p?.overridden && (
                                    <Tooltip content={isZh ? '恢复自动同步价' : 'Reset to synced price'}>
                                      <Button
                                        variant="ghost"
                                        size="xs"
                                        onClick={() => void resetModelPrice(provider, m)}
                                      >
                                        <RotateCcw className="h-3 w-3" />
                                      </Button>
                                    </Tooltip>
                                  )}
                                  <Button
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => openInlineEditor(provider, m)}
                                  >
                                    {isZh ? '编辑' : 'Edit'}
                                  </Button>
                                </div>
                              </td>
                            </>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        ))
      )}
    </div>
  );
}
