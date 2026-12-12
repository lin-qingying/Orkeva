import { useMemo, useState } from 'react';
import type { ProviderModelEntry, ProviderProbeResult } from '@orkeva/shared';
import {
  Brain,
  Check,
  CheckCircle2,
  Eye,
  FileText,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Volume2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Tooltip } from '../../components/ui/Tooltip';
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
  const [makerFilter, setMakerFilter] = useState<string>('ALL');
  const [capFilters, setCapFilters] = useState<Set<CapFilter>>(new Set());

  const makers = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of catalogModels) {
      const mk = m.maker || 'Other';
      counts.set(mk, (counts.get(mk) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [catalogModels]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalogModels.filter((m) => {
      const isAdded = addedModelIds.has(m.id);
      if (statusFilter === 'added' && !isAdded) return false;
      if (statusFilter === 'unadded' && isAdded) return false;
      if (makerFilter !== 'ALL' && (m.maker || 'Other') !== makerFilter) return false;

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
  }, [addedModelIds, capFilters, catalogModels, makerFilter, query, statusFilter]);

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
      <div className="flex h-[580px] max-h-[78vh] flex-col">
        {/* Top Search & Filters */}
        <div className="space-y-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
              <Input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isZh ? '输入关键字快速搜索模型 ID 或别名…' : 'Search model ID or name…'}
                className="pl-8"
              />
            </div>

            <SegmentedControl<FilterStatus>
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                { value: 'all', label: isZh ? `全部 (${catalogModels.length})` : `All (${catalogModels.length})` },
                { value: 'added', label: isZh ? `已添加 (${addedModelIds.size})` : `Added (${addedModelIds.size})` },
                { value: 'unadded', label: isZh ? '未添加' : 'Available' },
              ]}
            />

            <Button variant="secondary" size="sm" disabled={fetching} onClick={() => void onRefresh()}>
              <RefreshCw className={`h-3.5 w-3.5 ${fetching ? 'animate-spin' : ''}`} />
              <span>{fetching ? (isZh ? '拉取中…' : 'Fetching…') : isZh ? '重新拉取' : 'Refresh'}</span>
            </Button>
          </div>

          {/* Capability & Maker Filter Row */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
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
                  <button
                    key={cap}
                    type="button"
                    onClick={() => toggleCap(cap)}
                    className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-3 w-3" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {makers.length > 1 && (
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setMakerFilter('ALL')}
                  className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] transition ${
                    makerFilter === 'ALL'
                      ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {isZh ? '全部厂商' : 'All'}
                </button>
                {makers.slice(0, 7).map(([mk, cnt]) => (
                  <button
                    key={mk}
                    type="button"
                    onClick={() => setMakerFilter(mk)}
                    className={`tabular-nums cursor-pointer rounded-md px-2 py-0.5 text-[11px] transition ${
                      makerFilter === mk
                        ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {mk} ({cnt})
                  </button>
                ))}
              </div>
            )}
          </div>

          {probeResult && !probeResult.ok && (
            <div className="flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-[11.5px] text-rose-500 dark:text-rose-300">
              <XCircle className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{probeResult.message}</span>
            </div>
          )}

          {probeResult && probeResult.ok && (
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="h-3 w-3" />
                <span>
                  {isZh
                    ? `连接成功（${probeResult.latencyMs}ms）· 匹配到 ${filtered.length} 个模型`
                    : `Connected (${probeResult.latencyMs}ms) · ${filtered.length} matching`}
                </span>
              </span>
              {unaddedInFilter.length > 0 && unaddedInFilter.length <= 50 && (
                <button
                  type="button"
                  onClick={() => onAddBatch(unaddedInFilter)}
                  className="cursor-pointer text-[var(--accent)] hover:underline"
                >
                  {isZh
                    ? `添加当前筛选全部 (${unaddedInFilter.length})`
                    : `Add all filtered (${unaddedInFilter.length})`}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Clean Card-Separated Model Rows */}
        <div className="flex-1 space-y-1.5 overflow-y-auto bg-[var(--bg-sidebar)] p-3">
          {fetching && catalogModels.length === 0 ? (
            <div className="py-16 text-center text-[12.5px] text-[var(--text-muted)]">
              {isZh ? '正在从上游接口拉取可用模型列表…' : 'Fetching upstream models…'}
            </div>
          ) : visibleSlice.length === 0 ? (
            <div className="py-16 text-center text-[12.5px] text-[var(--text-muted)]">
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
                  <button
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
                        <Check className="h-3 w-3 stroke-[3]" />
                      </span>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-mono text-[12px] font-medium text-[var(--text-primary)]">
                            {m.id}
                          </span>
                          {m.displayName && m.displayName !== m.id && (
                            <span className="truncate text-[11px] text-[var(--text-muted)]">
                              {m.displayName}
                            </span>
                          )}
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--text-muted)]">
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
                          {m.modalities.input.includes('image') && (
                            <Tooltip content={isZh ? '图像输入（视觉）' : 'Image input'}>
                              <Eye className="h-3 w-3 text-sky-500" />
                            </Tooltip>
                          )}
                          {m.modalities.input.includes('audio') && (
                            <Tooltip content={isZh ? '音频输入' : 'Audio input'}>
                              <Volume2 className="h-3 w-3 text-emerald-500" />
                            </Tooltip>
                          )}
                          {m.modalities.input.includes('pdf') && (
                            <Tooltip content={isZh ? 'PDF / 文档输入' : 'PDF input'}>
                              <FileText className="h-3 w-3 text-cyan-500" />
                            </Tooltip>
                          )}
                          {m.modalities.output.includes('image') && (
                            <Tooltip content={isZh ? '图像生成' : 'Image generation'}>
                              <ImageIcon className="h-3 w-3 text-violet-500" />
                            </Tooltip>
                          )}
                          {m.capabilities.reasoning && (
                            <Tooltip content={isZh ? '深度思考 / 推理' : 'Reasoning'}>
                              <Brain className="h-3 w-3 text-amber-500" />
                            </Tooltip>
                          )}
                          {m.capabilities.toolCall && (
                            <Tooltip content={isZh ? '工具调用' : 'Tool calling'}>
                              <Wrench className="h-2.5 w-2.5 opacity-65" />
                            </Tooltip>
                          )}
                          {m.pricing?.input !== undefined && m.pricing?.output !== undefined && (
                            <span className="tabular-nums font-mono opacity-85">
                              ${m.pricing.input} / ${m.pricing.output}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>

                    {isAdded && (
                      <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                        {isZh ? '已选' : 'Selected'}
                      </span>
                    )}
                  </button>
                );
              })}

              {filtered.length > visibleSlice.length && (
                <div className="px-5 py-3 text-center text-[11.5px] text-[var(--text-muted)]">
                  {isZh
                    ? `当前仅展示前 ${visibleSlice.length} 条（共匹配 ${filtered.length} 个模型），请输入更精确的关键字缩小范围。`
                    : `Showing first ${visibleSlice.length} of ${filtered.length} matching models. Refine your search to narrow down.`}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-5 py-3">
          <span className="tabular-nums text-[12px] text-[var(--text-secondary)]">
            {isZh ? `当前已添加 ${addedModelIds.size} 个模型` : `${addedModelIds.size} models added`}
          </span>
          <Button variant="primary" size="sm" onClick={onClose}>
            {isZh ? '完成' : 'Done'}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
