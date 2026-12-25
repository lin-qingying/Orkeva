import { formatModelPrice } from '../../subsystems/providers/model-price-display';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ModelPricing, ProviderConfig, ProviderModelEntry } from '@orkeva/shared';
import { DollarSign, RefreshCw, RotateCcw } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { disambiguateActionTargets } from '../../components/ui/action-target-names';
import { focusWithinSurface, restoreVisibleFocus, revealWithinSurface } from '../../components/ui/focus-visibility';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { SectionCard } from '../../components/ui/SectionCard';
import { ModelPricingMutationError } from '../../services/api-client';
import { modelPricingRowKey, useProviderStore, type ModelPricingIssue } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { ProviderResourceFeedback } from '../../subsystems/providers/ProviderResourceFeedback';
import { ProviderPriceRate } from './ProviderPriceRate';
import { createPriceCells, editablePriceFields, preparePricingDraft, rebasePriceCells, restoreSubmittedPriceCells, type EditablePriceField, type PriceCells } from './pricing-draft';

type InlinePriceDraft = {
  key: string;
  providerId: string;
  modelId: string;
  occurrence: symbol;
  revision: number;
  opening: ModelPricing | null;
  cells: PriceCells;
  error?: { message: string; field?: EditablePriceField };
  restoredIssue?: ModelPricingIssue;
};
type NumericDraft = { text: string; badInput: boolean };
type RowMutation = 'save' | 'reset';

function currentModel(providerId: string, modelId: string) {
  return useProviderStore.getState().providers.find(provider => provider.id === providerId)
    ?.models.find(model => model.id === modelId);
}

export function PricingSection() {
  const { locale, formatDateTime, t } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore(s => s.notify);
  const providers = useProviderStore(s => s.providers);
  const catalogStatus = useProviderStore(s => s.catalogStatus);
  const providerRead = useProviderStore(s => s.reads.providers);
  const catalogRead = useProviderStore(s => s.reads.catalog);
  const catalogHeading = useRef<HTMLDivElement>(null);
  const syncing = useProviderStore(s => s.syncingCatalog);
  const syncCatalog = useProviderStore(s => s.syncCatalog);
  const patchModelPricing = useProviderStore(s => s.patchModelPricing);
  const pricingIssues = useProviderStore(s => s.modelPricingIssues);
  const discardModelPricingIssue = useProviderStore(s => s.discardModelPricingIssue);

  const headingIds = useId();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const [editingCell, setEditingCell] = useState<InlinePriceDraft | null>(null);
  const liveEditor = useRef<InlinePriceDraft | null>(null);
  const rowPending = useRef(new Map<string, RowMutation>());
  const [pendingRows, setPendingRows] = useState<ReadonlyMap<string, RowMutation>>(() => new Map());
  const editButtons = useRef(new Map<string, HTMLButtonElement>());

  const actionTargets = useMemo(() => {
    const providerNames = disambiguateActionTargets(providers.map(provider => provider.name), {
      unnamed: row => isZh ? `供应商 ${row}` : `Provider ${row}`,
      duplicate: (name, row) => isZh ? `${name}（供应商 ${row}）` : `${name} (provider ${row})`,
    });
    return providers.map((provider, index) => ({
      provider: providerNames[index]!,
      models: disambiguateActionTargets(provider.models.map(model => model.displayName || model.id), {
        unnamed: row => isZh ? `模型 ${row}` : `Model ${row}`,
        duplicate: (name, row) => isZh ? `${name}（模型 ${row}）` : `${name} (model ${row})`,
      }),
    }));
  }, [providers, isZh]);
  const resetLabel = isZh ? '恢复自动同步价' : 'Reset to synced price';

  const fieldTitles: Record<EditablePriceField, string> = isZh
    ? { input: '输入 / 1M', output: '输出 / 1M', cacheRead: '缓存读 / 1M', cacheWrite: '缓存写 / 1M' }
    : { input: 'Input / 1M', output: 'Output / 1M', cacheRead: 'Cache Read / 1M', cacheWrite: 'Cache Write / 1M' };
  const invalidPrice = isZh ? '请输入非负价格，或留空清除。' : 'Enter a non-negative price or leave it blank to clear.';

  const issueCaption = (issue: ModelPricingIssue) => issue.reason === 'pricing_conflict' ? (isZh ? '价格冲突' : 'Price conflict')
    : (isZh ? '价格未保存' : 'Price not saved');
  const differingCurrency = isZh ? '上次提交的币种与当前币种不同。请核对后按当前币种重新输入。'
    : 'The submitted price used a different currency. Review it and enter any new values in the current currency.';

  const setEditor = useCallback((next: InlinePriceDraft | null) => {
    liveEditor.current = next;
    setEditingCell(next);
  }, []);

  useEffect(() => {
    const open = liveEditor.current;
    if (!open || open.revision !== 0 || open.error || pendingRows.has(open.key)) return;
    const issue = pricingIssues.get(open.key);
    if (issue === open.restoredIssue) return;
    const model = currentModel(open.providerId, open.modelId);
    if (!model) return;
    const opening = model.pricing ?? null;
    setEditor({
      ...open, opening, restoredIssue: issue,
      cells: issue ? restoreSubmittedPriceCells(opening, issue.operation) : createPriceCells(opening),
    });
  }, [pricingIssues, pendingRows, setEditor]);
  const startRowMutation = (key: string, kind: RowMutation) => {
    if (rowPending.current.has(key)) return false;
    rowPending.current.set(key, kind);
    setPendingRows(new Map(rowPending.current));
    return true;
  };
  const finishRowMutation = (key: string) => {
    rowPending.current.delete(key);
    if (mounted.current) setPendingRows(new Map(rowPending.current));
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
          return isZh ? '此价格已在别处更新。' : 'This price changed elsewhere.';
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
    const current = currentModel(provider.id, model.id);
    if (!current) return;
    const opening = current.pricing ?? null;
    const key = modelPricingRowKey(provider.id, model.id);
    const restoredIssue = useProviderStore.getState().modelPricingIssues.get(key);
    const next: InlinePriceDraft = {
      key, providerId: provider.id, modelId: model.id, occurrence: Symbol(), revision: 0, opening, restoredIssue,
      cells: restoredIssue ? restoreSubmittedPriceCells(opening, restoredIssue.operation) : createPriceCells(opening),
    };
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
    if (draft?.occurrence !== editor.occurrence || draft.key !== modelPricingRowKey(providerId, modelId) || rowPending.current.has(draft.key)) return;
    const operation = preparePricingDraft(draft.opening, draft.cells);
    if (operation.kind === 'invalid') {
      setEditor({ ...draft, error: { field: operation.field, message: invalidPrice } });
      return;
    }
    if (operation.kind === 'unchanged') {
      if (draft.restoredIssue && draft.restoredIssue.operation.expectedCurrency !== (draft.opening?.currency ?? 'USD')) {
        setEditor({ ...draft, error: { message: differingCurrency } });
        return;
      }
      discardModelPricingIssue(providerId, modelId);
      closeEditor(draft, owner);
      return;
    }
    if (!startRowMutation(draft.key, 'save')) return;
    if (draft.error || draft.restoredIssue) setEditor({ ...draft, error: undefined, restoredIssue: undefined });
    try {
      const result = await patchModelPricing(providerId, { modelId, operation });
      const local = currentModel(providerId, modelId);
      const pricing = local ? local.pricing ?? null : result.pricing;
      const current = liveEditor.current;
      if (!mounted.current || current?.occurrence !== draft.occurrence) return;
      if (current.revision === draft.revision) closeEditor(current, owner);
      else setEditor({ ...current, opening: pricing, cells: rebasePriceCells(draft.cells, current.cells, pricing), error: undefined });
    } catch (err) {
      const current = liveEditor.current;
      if (mounted.current && current?.occurrence === draft.occurrence) {
        const unchanged = current.revision === draft.revision;
        const message = unchanged ? mutationError(err)
          : isZh ? '上一次保存失败。你的新编辑仍保留在此处。' : 'The earlier save failed. Your newer edits are still here.';
        const issue = useProviderStore.getState().modelPricingIssues.get(draft.key);
        const model = currentModel(providerId, modelId);
        if (unchanged && issue && model) {
          const opening = model.pricing ?? null;
          const cells = restoreSubmittedPriceCells(opening, issue.operation);
          if ((opening?.currency ?? 'USD') === issue.operation.expectedCurrency) {
            // The mounted editor can retain exact formatting for committed
            // fields. Only the normalized numbers are retained on navigation.
            for (const field of editablePriceFields) {
              if (issue.operation.changes[field]) cells[field] = current.cells[field];
            }
          }
          setEditor({ ...current, opening, cells, restoredIssue: issue, error: { message } });
        } else {
          setEditor({ ...current, error: { message } });
        }
      }
    } finally {
      finishRowMutation(draft.key);
    }
  };

  const resetModelPrice = async (provider: ProviderConfig, model: ProviderModelEntry, trigger: HTMLButtonElement) => {
    const key = modelPricingRowKey(provider.id, model.id);
    if (!startRowMutation(key, 'reset')) return;
    try {
      await patchModelPricing(provider.id, { modelId: model.id, operation: { kind: 'reset', expectedPricing: model.pricing ?? null } });
      if (!mounted.current) return;
      notify(isZh ? '已恢复目录同步定价' : 'Reset to synced catalog pricing', { kind: 'info' });
    } catch (err) {
      if (mounted.current) notify(mutationError(err, true), { kind: 'error' });
    } finally {
      // A successful reset, or conflict saying another client already reset
      // it, can remove the exact focused launcher. Hand off before that
      // pending control unmounts; an available Reset retains its own focus.
      if (mounted.current && !currentModel(provider.id, model.id)?.pricing?.overridden &&
          trigger.isConnected && trigger.ownerDocument.activeElement === trigger) {
        const edit = editButtons.current.get(key);
        const surface = trigger.closest<HTMLElement>('[role="dialog"]') ?? edit?.closest('table')?.parentElement;
        if (edit && surface) {
          focusWithinSurface(edit, surface);
          // The table may reflow when Reset disappears. Reveal the exact
          // already-focused Edit after that paint, but never refocus it.
          edit.ownerDocument.defaultView?.requestAnimationFrame(() => {
            if (mounted.current && edit.ownerDocument.activeElement === edit) revealWithinSurface(edit, surface);
          });
        } else {
          restoreVisibleFocus(edit);
        }
      }
      finishRowMutation(key);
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
            <div ref={catalogHeading} tabIndex={-1} className="text-[13px] font-semibold text-[var(--text-primary)]">
              {isZh ? '自动模型目录与定价源 (models.dev)' : 'Automatic Model & Pricing Catalog (models.dev)'}
            </div>
            <div className="tabular-nums mt-0.5 text-[11.5px] text-[var(--text-muted)]">
              {!catalogRead.confirmed ? (isZh ? '目录状态尚未确认' : 'Catalog status not confirmed') : catalogStatus?.syncedAt
                ? isZh
                  ? `已索引 ${catalogStatus.modelCount} 个模型 · 上次同步 ${formatDateTime(catalogStatus.syncedAt)}`
                  : `${catalogStatus.modelCount} models indexed · Last synced ${formatDateTime(catalogStatus.syncedAt)}`
                : isZh ? '尚未同步远端价格目录' : 'Catalog not synced yet'}
            </div>
          </div>
        </div>

        <ActionButton label={syncing ? (isZh ? '同步中…' : 'Syncing…') : isZh ? '立即同步最新价格' : 'Sync latest pricing'} icon={<RefreshCw aria-hidden className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />} variant="secondary" size="sm" disabled={syncing} onClick={() => void handleSync()} />
      </div>

      <div className="space-y-2 empty:hidden">
        <ProviderResourceFeedback resource="providers" focusAfterRetry={() => catalogHeading.current?.focus({ preventScroll: true })} />
        <ProviderResourceFeedback resource="catalog" focusAfterRetry={() => catalogHeading.current?.focus({ preventScroll: true })} />
      </div>
      {providers.length === 0 && !providerRead.confirmed ? null : providers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] py-12 text-center text-[12.5px] text-[var(--text-muted)]">
          {isZh
            ? '请先在「供应商与模型」中添加供应商并拉取模型，此处将自动匹配并展示每个模型的单价。'
            : 'Add a provider and fetch models first. Official pricing will populate automatically here.'}
        </div>
      ) : providers.map((provider, providerIndex) => {
        const tableId = `${headingIds}-${providerIndex}`;
        const rateId = `${tableId}-rate`;
        const target = actionTargets[providerIndex]!;
        return (
          <SectionCard key={provider.id} title={provider.name} action={
            <ProviderPriceRate id={rateId} providerId={provider.id} confirmedRate={provider.priceRate} />
          }>
            {provider.models.length === 0 ? (
              <div className="px-4 py-5 text-[12px] text-[var(--text-muted)]">
                {isZh ? '该供应商下暂无模型。' : 'No models under this provider yet.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table aria-label={isZh ? `模型定价：${target.provider}` : `Model pricing: ${target.provider}`}
                  className="w-full text-left text-[12px]">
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
                      const key = modelPricingRowKey(provider.id, model.id);
                      const headingId = `${tableId}-model-${modelIndex}`;
                      const draft = editingCell?.key === key ? editingCell : null;
                      const issue = pricingIssues.get(key);
                      const restored = draft?.restoredIssue;
                      const authorityCurrency = model.pricing?.currency ?? 'USD';
                      const currencyChanged = restored && restored.operation.expectedCurrency !== authorityCurrency;
                      const busy = pendingRows.has(key);
                      const p = model.pricing;
                      const fmt = (value?: number) => formatModelPrice(
                        value === undefined ? undefined : value * provider.priceRate, p?.currency,
                        value !== undefined && value < 1 ? 3 : 2,
                      );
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
                            {draft?.error
                              ? <span role="alert" className="block min-w-[7.5rem] text-rose-500 dark:text-rose-300">{draft.error.message}</span>
                              : draft && !restored ? (isZh ? '编辑中' : 'Editing')
                                : !draft && (p?.overridden
                                  ? <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-500">{isZh ? '自定义' : 'Custom'}</span>
                                  : p ? <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5">
                                      {p.source === 'upstream' ? (isZh ? '上游' : 'Upstream') : isZh ? '目录' : 'Catalog'}
                                    </span> : '—')}
                            {issue && !restored && !draft?.error && (
                              <span role="status" className="mt-0.5 block whitespace-nowrap text-rose-500 dark:text-rose-300">
                                <span className="sr-only">{provider.name} · {model.displayName || model.id}: </span>
                                <span>{issueCaption(issue)}</span>
                              </span>
                            )}
                            {restored && (
                              <div className="mt-1 min-w-[9rem] space-y-1">
                                {!draft?.error && <span className="block font-medium text-rose-500 dark:text-rose-300">{issueCaption(restored)}</span>}
                                <span role="status" className="block text-[var(--text-secondary)]">
                                  {currencyChanged ? differingCurrency : isZh
                                    ? '已保留上次提交的更改。核对当前价格后，点击保存重试。'
                                    : 'Your submitted edits were kept. Review the current prices and choose Save to retry.'}
                                </span>
                                {editablePriceFields.map(field => {
                                  const change = restored.operation.changes[field];
                                  if (!change) return null;
                                  const authoritative = model.pricing?.[field];
                                  return (
                                    <div key={field}>
                                      {isZh ? '当前' : 'Current'} · {fieldTitles[field]}: {authoritative === undefined ? '—' : `${authorityCurrency} ${authoritative}`}
                                      {currencyChanged && <div>{isZh ? '上次提交' : 'Submitted'}: {change.value === null ? '—' : `${restored.operation.expectedCurrency} ${change.value}`}</div>}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2 text-right">
                            <div className="flex justify-end gap-1">
                              {draft ? <>
                                <Button variant="ghost" size="xs" onClick={event => {
                                  if (liveEditor.current?.occurrence !== draft.occurrence) return;
                                  discardModelPricingIssue(provider.id, model.id);
                                  closeEditor(draft, event.currentTarget);
                                }}>
                                  {t('common.cancel')}
                                </Button>
                                <Button variant="primary" size="xs" aria-disabled={busy || undefined} aria-busy={busy || undefined}
                                  className="aria-disabled:cursor-wait aria-disabled:opacity-55"
                                  onClick={event => void saveInlinePrice(draft, provider.id, model.id, event.currentTarget)}>
                                  {t('common.save')}
                                </Button>
                              </> : <>
                                {(p?.overridden || pendingRows.get(key) === 'reset') && <IconButton size="xs" touchTarget="comfortable"
                                  label={resetLabel}
                                  aria-label={`${resetLabel}${isZh ? '：' : ': '}${target.provider} · ${target.models[modelIndex]}`}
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
