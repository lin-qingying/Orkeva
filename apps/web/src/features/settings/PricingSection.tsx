import { useEffect, useId, useRef, useState } from 'react';
import type { ModelPricing, ProviderConfig, ProviderModelEntry } from '@orkeva/shared';
import { DollarSign, RefreshCw, RotateCcw } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { SectionCard } from '../../components/ui/SectionCard';
import { ModelPricingMutationError } from '../../services/api-client';
import { useProviderStore } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { createPriceCells, editablePriceFields, preparePricingDraft, rebasePriceCells, type EditablePriceField, type PriceCells } from './pricing-draft';

type InlinePriceDraft = {
  key: string;
  occurrence: symbol;
  revision: number;
  opening: ModelPricing | null;
  cells: PriceCells;
  error?: { message: string; field?: EditablePriceField };
};
type NumericDraft = { text: string; badInput: boolean };

const rowKey = (providerId: string, modelId: string) => JSON.stringify([providerId, modelId]);

export function PricingSection() {
  const { locale, formatDateTime, t } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore(s => s.notify);
  const providers = useProviderStore(s => s.providers);
  const catalogStatus = useProviderStore(s => s.catalogStatus);
  const syncing = useProviderStore(s => s.syncingCatalog);
  const syncCatalog = useProviderStore(s => s.syncCatalog);
  const updateProvider = useProviderStore(s => s.updateProvider);
  const patchModelPricing = useProviderStore(s => s.patchModelPricing);

  const headingIds = useId();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const [rateDrafts, setRateDrafts] = useState<Record<string, NumericDraft>>({});
  const ratePending = useRef(new Set<string>());
  const [editingCell, setEditingCell] = useState<InlinePriceDraft | null>(null);
  const liveEditor = useRef<InlinePriceDraft | null>(null);
  const rowPending = useRef(new Set<string>());
  const [pendingRows, setPendingRows] = useState<ReadonlySet<string>>(() => new Set());
  const editButtons = useRef(new Map<string, HTMLButtonElement>());

  const fieldTitles: Record<EditablePriceField, string> = isZh
    ? { input: '输入 / 1M', output: '输出 / 1M', cacheRead: '缓存读 / 1M', cacheWrite: '缓存写 / 1M' }
    : { input: 'Input / 1M', output: 'Output / 1M', cacheRead: 'Cache Read / 1M', cacheWrite: 'Cache Write / 1M' };
  const invalidPrice = isZh ? '请输入非负价格，或留空清除。' : 'Enter a non-negative price or leave it blank to clear.';

  const setEditor = (next: InlinePriceDraft | null) => {
    liveEditor.current = next;
    setEditingCell(next);
  };
  const startRowMutation = (key: string) => {
    if (rowPending.current.has(key)) return false;
    rowPending.current.add(key);
    setPendingRows(new Set(rowPending.current));
    return true;
  };
  const finishRowMutation = (key: string) => {
    rowPending.current.delete(key);
    if (mounted.current) setPendingRows(new Set(rowPending.current));
  };
  const restoreEditFocus = (key: string, from: HTMLElement) => {
    const doc = from.ownerDocument;
    doc.defaultView?.requestAnimationFrame(() => {
      if (!mounted.current || liveEditor.current) return;
      if (doc.activeElement === from || doc.activeElement === doc.body) {
        editButtons.current.get(key)?.focus({ preventScroll: true });
      }
    });
  };
  const closeEditor = (draft: InlinePriceDraft, owner: HTMLElement) => {
    if (liveEditor.current?.occurrence !== draft.occurrence) return;
    const focused = owner.ownerDocument.activeElement;
    const from = focused instanceof HTMLElement && owner.closest('tr')?.contains(focused) ? focused : null;
    setEditor(null);
    if (from) restoreEditFocus(draft.key, from);
  };

  const mutationError = (reason: unknown, reset = false): string => {
    if (reason instanceof ModelPricingMutationError) {
      switch (reason.reason) {
        case 'pricing_conflict':
          return isZh ? '此价格已在别处更新。请取消并重新打开编辑器，查看最新价格。'
            : 'This price changed elsewhere. Cancel and reopen the editor to review the latest rates.';
        case 'catalog_pricing_unavailable':
          return isZh ? '此模型暂无已同步的目录价格。' : 'No synced catalog price is available for this model.';
        case 'model_pricing_not_found':
          return isZh ? '此供应商或模型已不存在。' : 'This provider or model no longer exists.';
        case 'invalid_model_pricing':
          return invalidPrice;
        case 'pricing_in_progress':
          return isZh ? '此模型的价格仍在更新。' : 'This model\'s price is already being updated.';
      }
    }
    return isZh ? (reset ? '恢复目录价格失败。' : '保存价格失败。') : (reset ? 'Could not reset this price.' : 'Could not save this price.');
  };

  const handleSync = async () => {
    try {
      const status = await syncCatalog();
      notify(
        isZh ? `已同步最新目录与定价（${status.modelCount} 个模型）` : `Synced catalog & pricing (${status.modelCount} models)`,
        { kind: 'success' },
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Sync failed', { kind: 'error' });
    }
  };

  const openInlineEditor = (provider: ProviderConfig, model: ProviderModelEntry, trigger: HTMLButtonElement) => {
    const current = useProviderStore.getState().providers
      .find(item => item.id === provider.id)?.models.find(item => item.id === model.id);
    if (!current) return;
    const opening = current.pricing ?? null;
    const next = { key: rowKey(provider.id, model.id), occurrence: Symbol(), revision: 0, opening, cells: createPriceCells(opening) };
    const row = trigger.closest('tr');
    const doc = trigger.ownerDocument;
    const fromKeyboardOrPointerFocus = doc.activeElement === trigger;
    setEditor(next);
    if (fromKeyboardOrPointerFocus) doc.defaultView?.requestAnimationFrame(() => {
      if (mounted.current && liveEditor.current?.occurrence === next.occurrence &&
          (doc.activeElement === doc.body || doc.activeElement === trigger)) {
        row?.querySelector<HTMLInputElement>('input[type="number"]')?.focus({ preventScroll: true });
      }
    });
  };
  const changePriceCell = (draft: InlinePriceDraft, field: EditablePriceField, value: NumericDraft) => {
    const current = liveEditor.current;
    if (current?.occurrence !== draft.occurrence) return;
    setEditor({ ...current, revision: current.revision + 1, cells: { ...current.cells, [field]: value }, error: undefined });
  };

  const saveInlinePrice = async (editor: InlinePriceDraft, providerId: string, modelId: string, owner: HTMLElement) => {
    const draft = liveEditor.current;
    if (draft?.occurrence !== editor.occurrence || draft.key !== rowKey(providerId, modelId) || rowPending.current.has(draft.key)) return;
    const operation = preparePricingDraft(draft.opening, draft.cells);
    if (operation.kind === 'invalid') {
      setEditor({ ...draft, error: { field: operation.field, message: invalidPrice } });
      return;
    }
    if (operation.kind === 'unchanged') {
      closeEditor(draft, owner);
      return;
    }
    if (!startRowMutation(draft.key)) return;
    if (draft.error) setEditor({ ...draft, error: undefined });
    try {
      const result = await patchModelPricing(providerId, { modelId, operation });
      const local = useProviderStore.getState().providers.find(item => item.id === providerId)
        ?.models.find(item => item.id === modelId);
      const pricing = local ? local.pricing ?? null : result.pricing;
      const current = liveEditor.current;
      if (!mounted.current || current?.occurrence !== draft.occurrence) return;
      if (current.revision === draft.revision) closeEditor(current, owner);
      else setEditor({ ...current, opening: pricing, cells: rebasePriceCells(draft.cells, current.cells, pricing), error: undefined });
    } catch (err) {
      const current = liveEditor.current;
      if (mounted.current && current?.occurrence === draft.occurrence) {
        setEditor({ ...current, error: { message: mutationError(err) } });
      }
    } finally {
      finishRowMutation(draft.key);
    }
  };

  const resetModelPrice = async (provider: ProviderConfig, model: ProviderModelEntry, trigger: HTMLElement) => {
    const key = rowKey(provider.id, model.id);
    if (!startRowMutation(key)) return;
    const doc = trigger.ownerDocument;
    const hadFocus = doc.activeElement === trigger;
    try {
      await patchModelPricing(provider.id, { modelId: model.id, operation: { kind: 'reset', expectedPricing: model.pricing ?? null } });
      if (!mounted.current) return;
      notify(isZh ? '已恢复目录同步定价' : 'Reset to synced catalog pricing', { kind: 'info' });
      if (hadFocus && (doc.activeElement === trigger || (!trigger.isConnected && doc.activeElement === doc.body))) {
        restoreEditFocus(key, trigger);
      }
    } catch (err) {
      if (mounted.current) notify(mutationError(err, true), { kind: 'error' });
    } finally {
      finishRowMutation(key);
    }
  };

  const commitRate = async (provider: ProviderConfig, native: HTMLInputElement) => {
    const draft = rateDrafts[provider.id];
    if (!draft || ratePending.current.has(provider.id)) return;
    const rate = Number(draft.text);
    if (native.validity.badInput || draft.badInput || !draft.text.trim() || !Number.isFinite(rate) || rate <= 0 || rate > 1000) {
      notify(isZh ? '请输入大于 0 且不超过 1000 的倍率。' : 'Enter a rate greater than 0 and no more than 1000.', { kind: 'error' });
      return;
    }
    const clearIfUnchanged = () => setRateDrafts(current => {
      if (current[provider.id] !== draft) return current;
      const next = { ...current };
      delete next[provider.id];
      return next;
    });
    if (rate === provider.priceRate) return clearIfUnchanged();
    ratePending.current.add(provider.id);
    try {
      await updateProvider(provider.id, { priceRate: rate });
      if (mounted.current) clearIfUnchanged();
    } catch {
      if (mounted.current) notify(isZh ? '更新倍率失败。' : 'Could not update this provider rate.', { kind: 'error' });
    } finally {
      ratePending.current.delete(provider.id);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
            <DollarSign aria-hidden className="h-4.5 w-4.5" />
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
                : isZh ? '尚未同步远端价格目录' : 'Catalog not synced yet'}
            </div>
          </div>
        </div>

        <Button variant="secondary" size="sm" disabled={syncing} onClick={() => void handleSync()}>
          <RefreshCw aria-hidden className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? (isZh ? '同步中…' : 'Syncing…') : isZh ? '立即同步最新价格' : 'Sync latest pricing'}</span>
        </Button>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] py-12 text-center text-[12.5px] text-[var(--text-muted)]">
          {isZh
            ? '请先在「供应商与模型」中添加供应商并拉取模型，此处将自动匹配并展示每个模型的单价。'
            : 'Add a provider and fetch models first. Official pricing will populate automatically here.'}
        </div>
      ) : providers.map((provider, providerIndex) => {
        const tableId = `${headingIds}-${providerIndex}`;
        const rateId = `${tableId}-rate`;
        return (
          <SectionCard key={provider.id} title={provider.name} action={
            <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
              <label htmlFor={rateId}>{isZh ? '供应商费率倍率' : 'Price rate'}</label>
              <div className="w-20">
                <Input id={rateId} mono type="number" step="any" min={0} max={1000}
                  value={rateDrafts[provider.id]?.text ?? String(provider.priceRate)}
                  onChange={event => {
                    const next = { text: event.target.value, badInput: event.target.validity.badInput };
                    setRateDrafts(current => ({ ...current, [provider.id]: next }));
                  }}
                  onBlur={event => void commitRate(provider, event.currentTarget)}
                  onCommit={event => event.currentTarget.blur()}
                />
              </div>
              <span aria-hidden className="font-mono text-[11px] text-[var(--text-muted)]">×</span>
            </div>
          }>
            {provider.models.length === 0 ? (
              <div className="px-4 py-5 text-[12px] text-[var(--text-muted)]">
                {isZh ? '该供应商下暂无模型。' : 'No models under this provider yet.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-input)] text-[10.5px] text-[var(--text-muted)]">
                      <th scope="col" className="px-4 py-2 font-medium">{isZh ? '模型' : 'Model'}</th>
                      {editablePriceFields.map(field => <th key={field} id={`${tableId}-${field}`} scope="col"
                        className="px-3 py-2 font-medium">{fieldTitles[field]}</th>)}
                      <th scope="col" className="px-3 py-2 font-medium">{isZh ? '来源' : 'Source'}</th>
                      <th scope="col" className="px-4 py-2 text-right font-medium">{isZh ? '操作' : 'Action'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {provider.models.map((model, modelIndex) => {
                      const key = rowKey(provider.id, model.id);
                      const headingId = `${tableId}-model-${modelIndex}`;
                      const draft = editingCell?.key === key ? editingCell : null;
                      const busy = pendingRows.has(key);
                      const p = model.pricing;
                      const sym = p?.currency === 'CNY' ? '¥' : '$';
                      const fmt = (value?: number) => value === undefined
                        ? '—' : `${sym}${(value * provider.priceRate).toFixed(value < 1 ? 3 : 2)}`;
                      return (
                        <tr key={model.id} className="hover:bg-[var(--bg-hover)]">
                          <th scope="row" id={headingId} className="px-4 py-2.5 font-mono text-[11.5px] font-normal text-[var(--text-primary)]">
                            <div>{model.displayName || model.id}</div>
                            {model.displayName && model.displayName !== model.id && (
                              <div className="text-[10px] text-[var(--text-muted)]">{model.id}</div>
                            )}
                          </th>
                          {editablePriceFields.map((field, index) => draft ? (
                            <td key={field} className="px-2 py-2">
                              <Input mono type="number" min={0} step="any" className="min-w-[4.5rem]"
                                aria-labelledby={`${tableId}-${field} ${headingId}`}
                                aria-invalid={draft.error?.field === field || draft.cells[field].badInput || undefined}
                                value={draft.cells[field].text}
                                onChange={event => changePriceCell(draft, field, { text: event.target.value, badInput: event.target.validity.badInput })}
                                onCommit={event => void saveInlinePrice(draft, provider.id, model.id, event.currentTarget)}
                              />
                            </td>
                          ) : (
                            <td key={field} className={`tabular-nums px-3 py-2.5 font-mono text-[11.5px] ${index < 2 ? 'text-[var(--text-secondary)]' : 'text-[var(--text-muted)]'}`}>
                              {fmt(p?.[field])}
                            </td>
                          ))}
                          <td className="px-3 py-2 text-[10.5px] text-[var(--text-muted)]">
                            {draft ? draft.error
                              ? <span role="alert" className="block min-w-[7.5rem] text-rose-500 dark:text-rose-300">{draft.error.message}</span>
                              : isZh ? '编辑中' : 'Editing'
                              : p?.overridden
                                ? <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-500">{isZh ? '自定义' : 'Custom'}</span>
                                : p ? <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5">
                                    {p.source === 'upstream' ? (isZh ? '上游' : 'Upstream') : isZh ? '目录' : 'Catalog'}
                                  </span> : '—'}
                          </td>
                          <td className="px-4 py-2 text-right">
                            <div className="flex justify-end gap-1">
                              {draft ? <>
                                <Button variant="ghost" size="xs" onClick={event => closeEditor(draft, event.currentTarget)}>
                                  {t('common.cancel')}
                                </Button>
                                <Button variant="primary" size="xs" aria-disabled={busy || undefined} aria-busy={busy || undefined}
                                  className="aria-disabled:cursor-wait aria-disabled:opacity-55"
                                  onClick={event => void saveInlinePrice(draft, provider.id, model.id, event.currentTarget)}>
                                  {t('common.save')}
                                </Button>
                              </> : <>
                                {p?.overridden && <IconButton size="xs" touchTarget="comfortable"
                                  label={isZh ? '恢复自动同步价' : 'Reset to synced price'}
                                  aria-disabled={busy || undefined} aria-busy={busy || undefined}
                                  icon={<RotateCcw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />}
                                  onClick={event => void resetModelPrice(provider, model, event.currentTarget)} />}
                                <Button variant="ghost" size="xs" ref={button => {
                                  if (button) editButtons.current.set(key, button);
                                  else editButtons.current.delete(key);
                                }} onClick={event => openInlineEditor(provider, model, event.currentTarget)}>
                                  {isZh ? '编辑' : 'Edit'}
                                </Button>
                              </>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>
        );
      })}
    </div>
  );
}
