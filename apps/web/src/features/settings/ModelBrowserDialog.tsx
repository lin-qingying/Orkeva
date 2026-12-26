import { formatModelPrice } from '../../subsystems/providers/model-price-display';
import { ActionButton } from '../../components/ui/ActionButton';
import { useEffect, useMemo, useState } from 'react';
import type { ProviderModelEntry, ProviderProbeResult } from '@orkeva/shared';
import {
  Brain,
  Check,
  CheckCircle2,
  Eye,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Wrench,
  XCircle,
} from 'lucide-react';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Tooltip } from '../../components/ui/Tooltip';
import { ModelCapabilityBadges } from './ModelCapabilityBadges';
import { useI18n } from '../../subsystems/i18n';

interface ModelBrowserDialogProps {
  open: boolean;
  providerName: string;
  catalogModels: ProviderModelEntry[];
  addedModelIds: Set<string>;
  fetching: boolean;
  probeResult: ProviderProbeResult | null;
  onRefresh: () => Promise<void>;
  onAddModel: (model: ProviderModelEntry) => void;
  onRemoveModel: (modelId: string) => void;
  onAddBatch: (models: ProviderModelEntry[]) => void;
  onClose: () => void;
}

type FilterStatus = 'all' | 'added' | 'unadded';
type CapFilter = 'vision' | 'reasoning' | 'imageGen' | 'toolCall';

function formatCtx(tokens?: number): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

export function ModelBrowserDialog({
  open,
  providerName,
  catalogModels,
  addedModelIds,
  fetching,
  probeResult,
  onRefresh,
  onAddModel,
  onRemoveModel,
  onAddBatch,
  onClose,
}: ModelBrowserDialogProps) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<FilterStatus>('all');
  const [makerFilter, setMakerFilter] = useState<string | null>(null);
  const [capFilters, setCapFilters] = useState<Set<CapFilter>>(new Set());

  const makers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of catalogModels) {
      const mk = m.maker || 'Other';
      counts.set(mk, (counts.get(mk) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [catalogModels]);

  const activeMaker = makers.length > 1 && makerFilter !== null && makers.some(([maker]) => maker === makerFilter)
    ? makerFilter : null;
  useEffect(() => {
    if (!fetching && makerFilter !== null && activeMaker === null) setMakerFilter(null);
  }, [fetching, makerFilter, activeMaker]);
  // A selected maker remains representable even if a refresh changes its
  // rank. The unfiltered option is a distinct key, never a real maker name.
  const visibleMakers = makers.slice(0, 7);
  if (activeMaker !== null && !visibleMakers.some(([maker]) => maker === activeMaker)) {
    visibleMakers.splice(6, 1, makers.find(([maker]) => maker === activeMaker)!);
  }
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalogModels.filter((m) => {
      const isAdded = addedModelIds.has(m.id);
      if (statusFilter === 'added' && !isAdded) return false;
      if (statusFilter === 'unadded' && isAdded) return false;
      if (activeMaker !== null && (m.maker || 'Other') !== activeMaker) return false;

      if (capFilters.has('vision') && !m.modalities.input.includes('image')) return false;
      if (capFilters.has('imageGen') && !m.modalities.output.includes('image')) return false;
      if (capFilters.has('reasoning') && !m.capabilities.reasoning) return false;
      if (capFilters.has('toolCall') && !m.capabilities.toolCall) return false;

      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        (m.displayName?.toLowerCase().includes(q) ?? false) ||
        (m.maker?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [addedModelIds, capFilters, catalogModels, activeMaker, query, statusFilter]);

  const toggleCap = (cap: CapFilter) => {
    setCapFilters((prev) => {
      const next = new Set(prev);
      if (next.has(cap)) next.delete(cap);
      else next.add(cap);
      return next;
    });
  };

  const unaddedInFilter = filtered.filter((m) => !addedModelIds.has(m.id));
  const visibleSlice = filtered.slice(0, 120);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={isZh ? `选择上游模型 · ${providerName || '当前供应商'}` : `Browse Models · ${providerName}`}
      description={
        isZh
          ? `共发现 ${catalogModels.length} 个上游模型，已添加 ${addedModelIds.size} 个。搜索并仅勾选你实际需要的模型。`
          : `${catalogModels.length} upstream models discovered, ${addedModelIds.size} added.`
      }
      maxWidthClass="max-w-[780px]"
    >
      <div className="flex h-[580px] min-h-0 max-h-[min(78dvh,calc(100dvh-7rem))] flex-col">
        {/* Small or short viewports scroll the entire filter/results surface.
            A roomy desktop keeps the filters in place while browsing results. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg-sidebar)]">
        {/* Top Search & Filters */}
        <div className="min-w-0 shrink-0 space-y-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-[1_1_16rem]">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 z-10 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <Input
                data-dialog-initial-focus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isZh ? '输入关键字快速搜索模型 ID 或别名…' : 'Search model ID or name…'}
                aria-label={isZh ? '搜索模型' : 'Search models'}
                className="min-w-0 pl-8 [@media(any-pointer:coarse)]:min-h-[32px]"
              />
            </div>

            <SegmentedControl<FilterStatus> wrap touchTarget="comfortable"
              ariaLabel={isZh ? '模型添加状态筛选' : 'Model addition status filter'}
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: isZh ? `全部 (${catalogModels.length})` : `All (${catalogModels.length})` },
                { value: 'added', label: isZh ? `已添加 (${addedModelIds.size})` : `Added (${addedModelIds.size})` },
                { value: 'unadded', label: isZh ? '未添加' : 'Available' },
              ]}
            />

            <ActionButton label={fetching ? (isZh ? '拉取中…' : 'Fetching…') : isZh ? '重新拉取' : 'Refresh'} icon={<RefreshCw className={`h-3.5 w-3.5 ${fetching ? 'animate-spin' : ''}`} />} variant="secondary" size="sm" touchTarget="comfortable" disabled={fetching} onClick={() => void onRefresh()} />
          </div>

          {/* Capability & Maker Filter Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div role="group" aria-label={isZh ? '模型能力筛选' : 'Model capability filter'} className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
              {(
                [
                  ['reasoning', isZh ? '深度思考' : 'Reasoning', Brain],
                  ['vision', isZh ? '视觉' : 'Vision', Eye],
                  ['imageGen', isZh ? '生图' : 'Image Gen', ImageIcon],
                  ['toolCall', isZh ? '工具调用' : 'Tools', Wrench],
                ] as const
              ).map(([cap, label, Icon]) => {
                const active = capFilters.has(cap);
                return (
                  <ActionButton label={label} variant="plain" aria-pressed={active} touchTarget="comfortable" icon={<Icon className="h-3 w-3" />}
                    key={cap}
                    type="button"
                    onClick={() => toggleCap(cap)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-ui-11px transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  />
                );
              })}
            </div>

            {makers.length > 1 && (
              <SegmentedControl appearance="chips" wrap touchTarget="comfortable"
                ariaLabel={isZh ? '模型厂商筛选' : 'Model maker filter'}
                value={activeMaker === null ? 'all' : 'maker:' + activeMaker}
                onChange={value => setMakerFilter(value === 'all' ? null : value.slice('maker:'.length))}
                options={[
                  { value: 'all', label: isZh ? '全部厂商' : 'All' },
                  ...visibleMakers.map(([maker, count]) => ({ value: 'maker:' + maker, label: `${maker} (${count})` })),
                ]} />
            )}
          </div>

          {probeResult && !probeResult.ok && (
            <div role="alert" className="flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-ui-11-5px text-rose-500 dark:text-rose-300">
              <XCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 break-words">{probeResult.message}</span>
            </div>
          )}

          {probeResult && probeResult.ok && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-ui-11px text-[var(--text-muted)]">
              <span role="status" className="inline-flex min-w-0 items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 aria-hidden="true" className="h-3 w-3 shrink-0" />
                <span>
                  {isZh
                    ? `连接成功（${probeResult.latencyMs}ms）· 匹配到 ${filtered.length} 个模型`
                    : `Connected (${probeResult.latencyMs}ms) · ${filtered.length} matching`}
                </span>
              </span>
              {unaddedInFilter.length > 0 && unaddedInFilter.length <= 50 && (
                <ActionButton variant="plain" size="auto" tooltip={false} touchTarget="comfortable"
                  label={isZh ? `添加当前筛选全部 (${unaddedInFilter.length})` : `Add all filtered (${unaddedInFilter.length})`}
                  onClick={() => onAddBatch(unaddedInFilter)}
                  className="cursor-pointer text-[var(--accent)] hover:underline" />
              )}
            </div>
          )}
        </div>

        {/* Clean Card-Separated Model Rows */}
        <div className="min-w-0 shrink-0 space-y-1.5 p-3 [@media(min-width:640px)_and_(min-height:640px)]:min-h-32 [@media(min-width:640px)_and_(min-height:640px)]:flex-1 [@media(min-width:640px)_and_(min-height:640px)]:overflow-y-auto">
          {fetching && catalogModels.length === 0 ? (
            <div role="status" className="py-16 text-center text-ui-12-5px text-[var(--text-muted)]">
              {isZh ? '正在从上游接口拉取可用模型列表…' : 'Fetching upstream models…'}
            </div>
          ) : visibleSlice.length === 0 ? (
            <div className="py-16 text-center text-ui-12-5px text-[var(--text-muted)]">
              {catalogModels.length === 0
                ? isZh
                  ? '暂未获取到模型列表，请检查端点与密钥后点击「重新拉取」。'
                  : 'No models fetched yet. Check endpoint and key, then click Refresh.'
                : isZh
                  ? '没有匹配当前搜索或筛选条件的模型。'
                  : 'No models match your search or filters.'}
            </div>
          ) : (
            <>
              {visibleSlice.map((m) => {
                const isAdded = addedModelIds.has(m.id);
                const ctx = formatCtx(m.limit.context);
                return (
                  <ActionButton label={m.id} variant="plain" aria-pressed={isAdded} tooltip={false}
                    key={m.id}
                    type="button"
                    onClick={() =>
                      isAdded ? onRemoveModel(m.id) : onAddModel({ ...m, picked: true })
                    }
                    className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left transition-all duration-120 ${
                      isAdded
                        ? 'border-[var(--accent)] bg-[var(--bg-panel)] ring-1 ring-[var(--accent)]/25 shadow-xs'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <span
                        className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors ${
                          isAdded
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                            : 'border-[var(--border-strong)] bg-[var(--bg-input)] text-transparent'
                        }`}
                      >
                        <Check aria-hidden="true" className="h-3 w-3 stroke-[3]" />
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-mono text-ui-12px font-medium text-[var(--text-primary)]">
                            {m.id}
                          </span>
                          {m.displayName && m.displayName !== m.id && (
                            <span className="truncate text-ui-11px text-[var(--text-muted)]">
                              {m.displayName}
                            </span>
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-2 text-ui-10-5px text-[var(--text-muted)]">
                          {m.maker && (
                            <span className="rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.2">
                              {m.maker}
                            </span>
                          )}
                          {ctx && (
                            <Tooltip
                              content={
                                isZh
                                  ? `上下文窗口：${m.limit.context?.toLocaleString()} tokens`
                                  : `Context: ${m.limit.context?.toLocaleString()} tokens`
                              }
                            >
                              <span className="tabular-nums font-mono">{ctx}</span>
                            </Tooltip>
                          )}
                          <ModelCapabilityBadges model={m} chinese={isZh} />
                          {m.pricing?.input !== undefined && m.pricing?.output !== undefined && (
                            <span className="tabular-nums font-mono opacity-85">
                              {formatModelPrice(m.pricing.input, m.pricing.currency)} / {formatModelPrice(m.pricing.output, m.pricing.currency)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {isAdded && (
                      <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-ui-10-5px font-medium text-[var(--accent)]">
                        {isZh ? '已选' : 'Selected'}
                      </span>
                    )}
                  </ActionButton>
                );
              })}

              {filtered.length > visibleSlice.length && (
                <div className="px-5 py-3 text-center text-ui-11-5px text-[var(--text-muted)]">
                  {isZh
                    ? `当前仅展示前 ${visibleSlice.length} 条（共匹配 ${filtered.length} 个模型），请输入更精确的关键字缩小范围。`
                    : `Showing first ${visibleSlice.length} of ${filtered.length} matching models. Refine your search to narrow down.`}
                </div>
              )}
            </>
          )}
        </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-5 py-3">
          <span className="tabular-nums text-ui-12px text-[var(--text-secondary)]">
            {isZh ? `当前已添加 ${addedModelIds.size} 个模型` : `${addedModelIds.size} models added`}
          </span>
          <ActionButton label={isZh ? '完成' : 'Done'} variant="primary" size="sm" touchTarget="comfortable" tooltip={false} onClick={onClose} />
        </div>
      </div>
    </Dialog>
  );
}
