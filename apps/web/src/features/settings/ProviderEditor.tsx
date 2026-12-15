import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuthHeaderStrategy,
  KeyRoutingStrategy,
  ProviderConfig,
  ProviderKeyAccount,
  ProviderModelEntry,
  ProviderPreset,
  ProviderProbeResult,
  ProviderProxyMode,
  WireProtocol,
} from '@orkeva/shared';
import {
  ArrowLeft,
  Brain,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Volume2,
  Wrench,
  X,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Input, Textarea } from '../../components/ui/Input';
import { Select } from '../../components/ui/Select';
import { Switch } from '../../components/ui/Switch';
import { Tooltip } from '../../components/ui/Tooltip';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProviderStore } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { ModelBrowserDialog } from './ModelBrowserDialog';
import { ModelConfigDialog } from './ModelConfigDialog';

interface ProviderEditorProps {
  provider: ProviderConfig;
  preset?: ProviderPreset;
  isNew?: boolean;
  onBack: () => void;
  onSaved: (saved: ProviderConfig) => void;
}

const PROTOCOL_OPTIONS: Array<{ value: WireProtocol; label: string }> = [
  { value: 'chat', label: 'OpenAI Chat Completions' },
  { value: 'responses', label: 'OpenAI Responses' },
  { value: 'anthropic', label: 'Anthropic Messages' },
  { value: 'gemini', label: 'Google Gemini' },
];

function formatCompactContext(tokens?: number): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M`;
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K`;
  return String(tokens);
}

export function ProviderEditor({
  provider,
  preset,
  isNew = false,
  onBack,
  onSaved,
}: ProviderEditorProps) {
  const { t, locale } = useI18n();
  const createProvider = useProviderStore((s) => s.createProvider);
  const updateProvider = useProviderStore((s) => s.updateProvider);
  const fetchModels = useProviderStore((s) => s.fetchModels);
  const setHasUnsavedSettingsDraft = useLayoutStore((s) => s.setHasUnsavedSettingsDraft);
  const notify = useNotificationStore((s) => s.notify);

  const [draft, setDraft] = useState<ProviderConfig>(() => structuredClone(provider));
  const initialJsonRef = useRef(JSON.stringify(provider));
  const [timeoutInput, setTimeoutInput] = useState(String(provider.timeoutMs));
  const [concurrencyInput, setConcurrencyInput] = useState(String(provider.maxConcurrency));
  const [retriesInput, setRetriesInput] = useState(String(provider.maxRetries));
  const [weightInputs, setWeightInputs] = useState<Record<string, string>>({});

  useEffect(() => {
    const dirty = isNew || JSON.stringify(draft) !== initialJsonRef.current;
    setHasUnsavedSettingsDraft(dirty);
  }, [draft, isNew, setHasUnsavedSettingsDraft]);

  useEffect(() => {
    return () => setHasUnsavedSettingsDraft(false);
  }, [setHasUnsavedSettingsDraft]);
  const [saving, setSaving] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [probeResult, setProbeResult] = useState<ProviderProbeResult | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [discoveredCatalog, setDiscoveredCatalog] = useState<ProviderModelEntry[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [moreEndpointsOpen, setMoreEndpointsOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [manualModelId, setManualModelId] = useState('');
  const [editingModel, setEditingModel] = useState<ProviderModelEntry | null>(null);
  const [newHeaderKey, setNewHeaderKey] = useState('');
  const [newHeaderVal, setNewHeaderVal] = useState('');
  const [confirmDiscardBack, setConfirmDiscardBack] = useState(false);

  const isDirty = isNew || JSON.stringify(draft) !== initialJsonRef.current;

  const requestBack = () => {
    if (isDirty) {
      setConfirmDiscardBack(true);
    } else {
      onBack();
    }
  };

  const addKeyAccount = () => {
    const next: ProviderKeyAccount = {
      id: `key_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 4)}`,
      label: draft.keys.length === 0 ? 'Primary' : `Key ${draft.keys.length + 1}`,
      apiKey: '',
      enabled: true,
      weight: 10,
    };
    setDraft((d) => ({ ...d, keys: [...d.keys, next] }));
  };

  const updateKey = (id: string, patch: Partial<ProviderKeyAccount>) => {
    setDraft((d) => ({
      ...d,
      keys: d.keys.map((k) => (k.id === id ? { ...k, ...patch } : k)),
    }));
  };

  const removeKey = (id: string) => {
    setDraft((d) => ({ ...d, keys: d.keys.filter((k) => k.id !== id) }));
  };

  const handleApplyRegion = (regionId: string) => {
    const region = preset?.regions.find((r) => r.id === regionId);
    if (!region) return;
    setDraft((d) => ({ ...d, endpoints: { ...region.endpoints } }));
  };

  const handleSave = async () => {
    if (!draft.name.trim()) return;
    // Merge any uncommitted numeric inputs so clicking Save right after editing never uses stale state
    const parsedTimeout = Number(timeoutInput);
    const parsedConcurrency = Number(concurrencyInput);
    const parsedRetries = Number(retriesInput);
    const mergedDraft: ProviderConfig = {
      ...draft,
      timeoutMs: Number.isFinite(parsedTimeout)
        ? Math.max(5000, Math.min(300000, Math.round(parsedTimeout)))
        : draft.timeoutMs,
      maxConcurrency: Number.isFinite(parsedConcurrency)
        ? Math.max(1, Math.min(64, Math.round(parsedConcurrency)))
        : draft.maxConcurrency,
      maxRetries: Number.isFinite(parsedRetries)
        ? Math.max(0, Math.min(5, Math.round(parsedRetries)))
        : draft.maxRetries,
      keys: draft.keys.map((k) => {
        const rawW = weightInputs[k.id];
        if (rawW === undefined) return k;
        const parsedW = Number(rawW);
        return Number.isFinite(parsedW)
          ? { ...k, weight: Math.max(1, Math.min(100, Math.round(parsedW))) }
          : k;
      }),
    };

    setSaving(true);
    try {
      const saved = isNew
        ? await createProvider(mergedDraft)
        : await updateProvider(mergedDraft.id, mergedDraft);
      initialJsonRef.current = JSON.stringify(saved);
      setHasUnsavedSettingsDraft(false);
      setDraft(structuredClone(saved));
      setTimeoutInput(String(saved.timeoutMs));
      setConcurrencyInput(String(saved.maxConcurrency));
      setRetriesInput(String(saved.maxRetries));
      setWeightInputs({});
      notify(t('settings.saved'), { kind: 'success' });
      onSaved(saved);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Save failed', { kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleFetchModels = async (openBrowser = true) => {
    if (openBrowser) setBrowserOpen(true);
    setFetching(true);
    try {
      const res = await fetchModels(draft.id, draft);
      setProbeResult(res.result);
      if (res.result.ok && res.result.fetchedModels) {
        setDiscoveredCatalog(res.result.fetchedModels);
        const byId = new Map(res.result.fetchedModels.map((m) => [m.id, m]));
        setDraft((d) => ({
          ...d,
          models: d.models.map((m) => {
            const fresh = byId.get(m.id);
            if (!fresh) return m;
            // Always preserve user's picked toggle and any user-edited overrides
            if (m.userEdited) {
              return { ...fresh, ...m, picked: m.picked };
            }
            return {
              ...fresh,
              picked: m.picked,
              displayName: m.displayName || fresh.displayName,
              protocolOverride: m.protocolOverride ?? fresh.protocolOverride,
              temperatureOverride: m.temperatureOverride ?? fresh.temperatureOverride,
            };
          }),
          lastFetchedAt: Date.now(),
          lastError: undefined,
        }));
      } else {
        notify(res.result.message, { kind: 'error' });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Fetch models failed';
      setProbeResult({
        ok: false,
        protocol: draft.primaryProtocol,
        endpointTested: draft.endpoints[draft.primaryProtocol] || '',
        latencyMs: 0,
        message,
      });
      notify(message, { kind: 'error' });
    } finally {
      setFetching(false);
    }
  };

  const handleAddFromBrowser = (model: ProviderModelEntry) => {
    setDraft((d) => {
      if (d.models.some((x) => x.id === model.id)) return d;
      return { ...d, models: [...d.models, { ...model, picked: true }] };
    });
  };

  const handleAddBatchFromBrowser = (models: ProviderModelEntry[]) => {
    setDraft((d) => {
      const existing = new Set(d.models.map((x) => x.id));
      const toAdd = models.filter((m) => !existing.has(m.id)).map((m) => ({ ...m, picked: true }));
      return { ...d, models: [...d.models, ...toAdd] };
    });
  };

  const handleRemoveModel = (modelId: string) => {
    setDraft((d) => ({ ...d, models: d.models.filter((m) => m.id !== modelId) }));
  };

  const handleAddManualModel = async () => {
    const id = manualModelId.trim();
    if (!id || draft.models.some((m) => m.id === id)) return;
    const lookup = await apiClient.lookupCatalogModel(id, preset?.id).catch(() => ({ fact: null }));
    const fact = lookup.fact;
    const entry: ProviderModelEntry = {
      id,
      displayName: fact?.displayName || id,
      maker: fact ? fact.family || 'Catalog' : 'Manual',
      family: fact?.family,
      releaseDate: fact?.releaseDate,
      modalities: fact?.modalities ?? { input: ['text'], output: ['text'] },
      capabilities: fact?.capabilities ?? {
        reasoning: false,
        toolCall: true,
        structuredOutput: false,
        attachment: false,
        promptCache: false,
        webSearch: false,
        temperature: true,
      },
      reasoningConfig: fact?.reasoningConfig ?? { supportedEfforts: [], defaultEffort: '' },
      limit: fact?.limit ?? {},
      pricing: fact?.pricing,
      metadataSource: fact ? 'catalog' : 'manual',
      userEdited: false,
      picked: true,
      source: 'manual',
    };
    setDraft((d) => ({ ...d, models: [...d.models, entry] }));
    setManualModelId('');
    setEditingModel(entry);
  };

  const toggleModelPicked = (modelId: string) => {
    setDraft((d) => ({
      ...d,
      models: d.models.map((m) => (m.id === modelId ? { ...m, picked: !m.picked } : m)),
    }));
  };

  const handleApplyModelConfig = (updated: ProviderModelEntry) => {
    setDraft((d) => ({
      ...d,
      models: d.models.map((m) => (m.id === updated.id ? updated : m)),
    }));
  };

  const groupedModels = useMemo(() => {
    const q = modelSearch.trim().toLowerCase();
    const filtered = q
      ? draft.models.filter(
          (m) =>
            m.id.toLowerCase().includes(q) ||
            (m.displayName?.toLowerCase().includes(q) ?? false) ||
            (m.maker?.toLowerCase().includes(q) ?? false),
        )
      : draft.models;

    const groups = new Map<string, typeof filtered>();
    for (const m of filtered) {
      const key = m.maker || 'Other';
      const arr = groups.get(key) ?? [];
      arr.push(m);
      groups.set(key, arr);
    }
    return Array.from(groups.entries());
  }, [draft.models, modelSearch]);

  const displayNameCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of draft.models) {
      if (m.displayName) {
        counts.set(m.displayName, (counts.get(m.displayName) ?? 0) + 1);
      }
    }
    return counts;
  }, [draft.models]);

  const addedModelIds = useMemo(() => new Set(draft.models.map((m) => m.id)), [draft.models]);
  const isZh = locale === 'zh-CN';
  const presetNote = locale === 'zh-CN' ? preset?.noteZh || preset?.note : preset?.note;

  return (
    <div className="space-y-5">
      {/* Sticky Top Bar — stays pinned while scrolling long provider forms */}
      <div className="sticky -top-5 z-20 -mx-6 -mt-5 flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-app)]/95 px-6 py-3 backdrop-blur-md">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={requestBack}
            className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <h3 className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
              {isNew ? t('provider.editor.newTitle') : draft.name}
            </h3>
            {presetNote && (
              <p className="truncate text-[11.5px] text-[var(--text-muted)]">{presetNote}</p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <Button variant="ghost" size="sm" onClick={requestBack}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={saving || !draft.name.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? t('common.saving') : t('provider.editor.saveBtn')}
          </Button>
        </div>
      </div>

      {/* 1. Endpoints */}
      <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {t('provider.editor.displayName')}
            </label>
            <Input
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder={t('provider.editor.displayNamePlaceholder')}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {t('provider.editor.primaryProtocol')}
            </label>
            <Select
              value={draft.primaryProtocol}
              options={PROTOCOL_OPTIONS}
              onChange={(val) => setDraft((d) => ({ ...d, primaryProtocol: val as WireProtocol }))}
              className="w-full"
            />
          </div>
        </div>

        {preset && preset.regions.length > 0 && (
          <div>
            <label className="mb-1.5 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {t('provider.editor.region')}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {preset.regions.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => handleApplyRegion(r.id)}
                  className="cursor-pointer rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                >
                  {r.name}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <label className="mb-1 block text-[11.5px] font-medium text-[var(--text-secondary)]">
            {PROTOCOL_OPTIONS.find((o) => o.value === draft.primaryProtocol)?.label} URL
          </label>
          <Input
            mono
            value={draft.endpoints[draft.primaryProtocol]}
            onChange={(e) =>
              setDraft((d) => ({
                ...d,
                endpoints: { ...d.endpoints, [d.primaryProtocol]: e.target.value },
              }))
            }
            placeholder="https://api.example.com/v1"
          />
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">{t('provider.editor.urlHint')}</p>
        </div>

        <div>
          <button
            type="button"
            onClick={() => setMoreEndpointsOpen((v) => !v)}
            className="flex cursor-pointer items-center gap-1 text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            {moreEndpointsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span>{t('provider.editor.moreEndpoints')}</span>
          </button>

          {moreEndpointsOpen && (
            <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {PROTOCOL_OPTIONS.filter((o) => o.value !== draft.primaryProtocol).map((o) => (
                <div key={o.value}>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">{o.label}</label>
                  <Input
                    mono
                    value={draft.endpoints[o.value]}
                    onChange={(e) =>
                      setDraft((d) => ({
                        ...d,
                        endpoints: { ...d.endpoints, [o.value]: e.target.value },
                      }))
                    }
                    placeholder={t('provider.editor.optionalEndpoint')}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 2. API Key Pool & Routing */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span className="text-[12.5px] font-medium text-[var(--text-primary)]">
              {t('provider.editor.keyPool')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {draft.keys.length > 1 && (
              <Select
                size="xs"
                align="right"
                value={draft.keyRoutingStrategy}
                onChange={(val) =>
                  setDraft((d) => ({ ...d, keyRoutingStrategy: val as KeyRoutingStrategy }))
                }
                options={[
                  { value: 'priority', label: t('provider.editor.routingPriority') },
                  { value: 'round_robin', label: t('provider.editor.routingRoundRobin') },
                  { value: 'weighted', label: t('provider.editor.routingWeighted') },
                ]}
              />
            )}
            <Button variant="secondary" size="xs" onClick={addKeyAccount}>
              <Plus className="h-3 w-3" />
              <span>{t('provider.editor.addKey')}</span>
            </Button>
          </div>
        </div>

        {draft.keys.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--border-default)] py-4 text-center text-[11.5px] text-[var(--text-muted)]">
            {preset?.noKeyRequired ? t('provider.editor.noKeyLocal') : t('provider.editor.noKeyEmpty')}
          </div>
        ) : (
          <div className="space-y-2">
            {draft.keys.map((k) => (
              <div
                key={k.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2"
              >
                <div className="w-28">
                  <Input
                    value={k.label}
                    onChange={(e) => updateKey(k.id, { label: e.target.value })}
                    placeholder={t('provider.editor.keyLabel')}
                  />
                </div>
                <div className="min-w-[180px] flex-1">
                  <Input
                    mono
                    type="password"
                    value={k.apiKey}
                    onChange={(e) => updateKey(k.id, { apiKey: e.target.value })}
                    placeholder="sk-..."
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[10.5px] text-[var(--text-muted)]">
                    {t('provider.editor.keyWeight')}
                  </span>
                  <div className="w-14">
                    <Input
                      mono
                      type="number"
                      min={1}
                      max={100}
                      value={weightInputs[k.id] ?? String(k.weight)}
                      onChange={(e) =>
                        setWeightInputs((prev) => ({ ...prev, [k.id]: e.target.value }))
                      }
                      onBlur={() => {
                        const raw = weightInputs[k.id];
                        if (raw === undefined) return;
                        const parsed = Number(raw);
                        const next = Number.isFinite(parsed)
                          ? Math.max(1, Math.min(100, Math.round(parsed)))
                          : k.weight;
                        setWeightInputs((prev) => {
                          const copy = { ...prev };
                          delete copy[k.id];
                          return copy;
                        });
                        updateKey(k.id, { weight: next });
                      }}
                    />
                  </div>
                </div>
                <Switch checked={k.enabled} onChange={(enabled) => updateKey(k.id, { enabled })} />
                <button
                  type="button"
                  onClick={() => removeKey(k.id)}
                  className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Added Models & Upstream Model Browser */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
              {isZh
                ? `已添加的模型（${draft.models.filter((m) => m.picked).length} 启用 / 共 ${draft.models.length}）`
                : `Added Models (${draft.models.filter((m) => m.picked).length} enabled / ${draft.models.length})`}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              {isZh
                ? '仅展示你已添加的模型；点击右侧按钮可在数百个上游模型中搜索、筛选并精确勾选。'
                : 'Only models you add appear here. Browse upstream models to search and pick exactly what you need.'}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {draft.models.length > 0 && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setDraft((d) => ({ ...d, models: [] }))}
              >
                {t('common.clear')}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              disabled={fetching}
              onClick={() => {
                if (discoveredCatalog.length > 0) setBrowserOpen(true);
                else void handleFetchModels(true);
              }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${fetching ? 'animate-spin' : ''}`} />
              <span>
                {fetching
                  ? t('provider.editor.fetching')
                  : discoveredCatalog.length > 0
                    ? isZh
                      ? `浏览上游模型 (${discoveredCatalog.length})`
                      : `Browse models (${discoveredCatalog.length})`
                    : isZh
                      ? '拉取并选择上游模型'
                      : 'Fetch & pick models'}
              </span>
            </Button>
          </div>
        </div>

        {draft.models.length > 4 && (
          <div className="relative">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <Input
              value={modelSearch}
              onChange={(e) => setModelSearch(e.target.value)}
              placeholder={t('provider.editor.searchModels')}
              className="pl-8"
            />
          </div>
        )}

        {draft.models.length === 0 && (
          <div className="rounded-lg border border-dashed border-[var(--border-default)] px-4 py-5 text-center text-[11.5px] text-[var(--text-muted)]">
            {isZh
              ? '尚未添加模型。点击右上角「拉取并选择上游模型」检索挑选，或在下方直接手动输入模型 ID。'
              : 'No models added yet. Click "Fetch & pick models" above or add a model ID manually below.'}
          </div>
        )}

        {groupedModels.length > 0 && (
          <div className="max-h-[260px] space-y-3 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3">
            {groupedModels.map(([maker, models]) => (
              <div key={maker}>
                {groupedModels.length > 1 && (
                  <div className="mb-1.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                    {maker}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {models.map((m) => {
                    const ctxBadge = formatCompactContext(m.limit.context);
                    const hasImageIn = m.modalities.input.includes('image');
                    const hasAudioIn = m.modalities.input.includes('audio');
                    const hasPdfIn = m.modalities.input.includes('pdf');
                    const hasImageOut = m.modalities.output.includes('image');
                    const nameCollides =
                      Boolean(m.displayName) && (displayNameCounts.get(m.displayName!) ?? 0) > 1;
                    const primaryLabel = nameCollides ? m.id : m.displayName || m.id;

                    const isZh = locale === 'zh-CN';
                    const ctxTooltip = m.limit.context
                      ? isZh
                        ? `上下文窗口：${m.limit.context.toLocaleString()} tokens${
                            m.limit.output ? ` · 最大输出 ${m.limit.output.toLocaleString()}` : ''
                          }`
                        : `Context: ${m.limit.context.toLocaleString()} tokens${
                            m.limit.output ? ` · Max output ${m.limit.output.toLocaleString()}` : ''
                          }`
                      : '';
                    const reasoningTooltip =
                      m.reasoningConfig.supportedEfforts.length > 0
                        ? isZh
                          ? `深度思考 / 推理 · 强度档位：${m.reasoningConfig.supportedEfforts.join(' / ')}`
                          : `Reasoning · Efforts: ${m.reasoningConfig.supportedEfforts.join(' / ')}`
                        : isZh
                          ? '支持深度思考 / 推理'
                          : 'Supports reasoning / thinking';

                    return (
                      <div
                        key={m.id}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[11px] transition ${
                          m.picked
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => toggleModelPicked(m.id)}
                          className="flex cursor-pointer items-center gap-1.5"
                        >
                          <Tooltip
                            content={
                              m.picked
                                ? isZh
                                  ? '已启用（点击隐藏）'
                                  : 'Enabled (click to hide)'
                                : isZh
                                  ? '未启用（点击勾选）'
                                  : 'Hidden (click to enable)'
                            }
                          >
                            <span
                              className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
                                m.picked
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                                  : 'border-[var(--border-strong)] bg-transparent text-transparent'
                              }`}
                            >
                              <Check className="h-2.5 w-2.5 stroke-[3]" />
                            </span>
                          </Tooltip>

                          <Tooltip content={m.id}>
                            <span>{primaryLabel}</span>
                          </Tooltip>

                          {ctxBadge && (
                            <Tooltip content={ctxTooltip}>
                              <span className="rounded bg-[var(--bg-elevated)] px-1 text-[9.5px] text-[var(--text-secondary)]">
                                {ctxBadge}
                              </span>
                            </Tooltip>
                          )}
                          {hasImageIn && (
                            <Tooltip content={isZh ? '支持图像输入（视觉理解）' : 'Image input (Vision)'}>
                              <Eye className="h-3 w-3 text-sky-400" />
                            </Tooltip>
                          )}
                          {hasAudioIn && (
                            <Tooltip content={isZh ? '支持音频输入' : 'Audio input'}>
                              <Volume2 className="h-3 w-3 text-emerald-400" />
                            </Tooltip>
                          )}
                          {hasPdfIn && (
                            <Tooltip content={isZh ? '支持 PDF / 文档输入' : 'PDF / Document input'}>
                              <FileText className="h-3 w-3 text-cyan-400" />
                            </Tooltip>
                          )}
                          {hasImageOut && (
                            <Tooltip content={isZh ? '支持图像生成（生图）' : 'Image generation'}>
                              <ImageIcon className="h-3 w-3 text-violet-400" />
                            </Tooltip>
                          )}
                          {m.capabilities.reasoning && (
                            <Tooltip content={reasoningTooltip}>
                              <Brain className="h-3 w-3 text-amber-400" />
                            </Tooltip>
                          )}
                          {m.capabilities.toolCall && (
                            <Tooltip content={isZh ? '支持工具调用（Function Calling）' : 'Tool / Function calling'}>
                              <Wrench className="h-2.5 w-2.5 opacity-65" />
                            </Tooltip>
                          )}
                        </button>

                        {/* Per-Model Deep Config Trigger */}
                        <Tooltip content={t('model.config.title')}>
                          <button
                            type="button"
                            onClick={() => setEditingModel(m)}
                            aria-label={t('model.config.title')}
                            className="ml-0.5 cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            <SlidersHorizontal className="h-3 w-3" />
                          </button>
                        </Tooltip>

                        <Tooltip content={isZh ? '从此供应商移除' : 'Remove from provider'}>
                          <button
                            type="button"
                            onClick={() => handleRemoveModel(m.id)}
                            className="cursor-pointer rounded p-0.5 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </Tooltip>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="flex gap-2">
          <Input
            mono
            value={manualModelId}
            onChange={(e) => setManualModelId(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleAddManualModel();
              }
            }}
            placeholder={t('provider.editor.manualModelPlaceholder')}
          />
          <Button variant="secondary" size="sm" onClick={() => void handleAddManualModel()}>
            {t('common.add')}
          </Button>
        </div>
      </div>

      {/* 4. Advanced Proxy, Concurrency, Extra Body & Headers */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-[12.5px] font-medium text-[var(--text-primary)]"
        >
          <span>{t('provider.editor.advanced')}</span>
          {advancedOpen ? (
            <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
          )}
        </button>

        {advancedOpen && (
          <div className="space-y-3.5 border-t border-[var(--border-subtle)] p-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {t('provider.editor.proxyMode')}
                </label>
                <Select
                  value={draft.proxyMode}
                  onChange={(val) => setDraft((d) => ({ ...d, proxyMode: val as ProviderProxyMode }))}
                  options={[
                    { value: 'inherit_global', label: t('provider.editor.proxyInherit') },
                    { value: 'direct', label: t('provider.editor.proxyDirect') },
                    { value: 'custom', label: t('provider.editor.proxyCustom') },
                  ]}
                  className="w-full"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {t('provider.editor.authHeader')}
                </label>
                <Select
                  value={draft.authHeader}
                  onChange={(val) =>
                    setDraft((d) => ({ ...d, authHeader: val as AuthHeaderStrategy }))
                  }
                  options={[
                    { value: 'auto', label: t('provider.editor.authAuto') },
                    { value: 'bearer', label: 'Authorization: Bearer' },
                    { value: 'x-api-key', label: 'x-api-key' },
                  ]}
                  className="w-full"
                />
              </div>
            </div>

            {draft.proxyMode === 'custom' && (
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {t('provider.editor.customProxyUrl')}
                </label>
                <Input
                  mono
                  value={draft.proxyUrl}
                  onChange={(e) => setDraft((d) => ({ ...d, proxyUrl: e.target.value }))}
                  placeholder="http://127.0.0.1:7890"
                />
              </div>
            )}

            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {t('provider.editor.timeout')}
                </label>
                <Input
                  mono
                  type="number"
                  min={5000}
                  max={300000}
                  value={timeoutInput}
                  onChange={(e) => setTimeoutInput(e.target.value)}
                  onBlur={() => {
                    const parsed = Number(timeoutInput);
                    const next = Number.isFinite(parsed)
                      ? Math.max(5000, Math.min(300000, Math.round(parsed)))
                      : draft.timeoutMs;
                    setTimeoutInput(String(next));
                    setDraft((d) => ({ ...d, timeoutMs: next }));
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {t('provider.editor.concurrency')}
                </label>
                <Input
                  mono
                  type="number"
                  min={1}
                  max={64}
                  value={concurrencyInput}
                  onChange={(e) => setConcurrencyInput(e.target.value)}
                  onBlur={() => {
                    const parsed = Number(concurrencyInput);
                    const next = Number.isFinite(parsed)
                      ? Math.max(1, Math.min(64, Math.round(parsed)))
                      : draft.maxConcurrency;
                    setConcurrencyInput(String(next));
                    setDraft((d) => ({ ...d, maxConcurrency: next }));
                  }}
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  {t('provider.editor.retries')}
                </label>
                <Input
                  mono
                  type="number"
                  min={0}
                  max={5}
                  value={retriesInput}
                  onChange={(e) => setRetriesInput(e.target.value)}
                  onBlur={() => {
                    const parsed = Number(retriesInput);
                    const next = Number.isFinite(parsed)
                      ? Math.max(0, Math.min(5, Math.round(parsed)))
                      : draft.maxRetries;
                    setRetriesInput(String(next));
                    setDraft((d) => ({ ...d, maxRetries: next }));
                  }}
                />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2">
              <span className="text-[12px] text-[var(--text-secondary)]">
                {t('provider.editor.stream')}
              </span>
              <Switch
                checked={draft.streamEnabled}
                onChange={(streamEnabled) => setDraft((d) => ({ ...d, streamEnabled }))}
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                {t('provider.editor.extraBody')}
              </label>
              <Textarea
                mono
                rows={2}
                value={draft.extraBody}
                onChange={(e) => setDraft((d) => ({ ...d, extraBody: e.target.value }))}
                placeholder='{"reasoning": {"effort": "high"}}'
              />
            </div>

            <div>
              <label className="mb-1.5 block text-[11px] text-[var(--text-muted)]">
                {t('provider.editor.customHeaders')}
              </label>
              <div className="space-y-1.5">
                {Object.entries(draft.customHeaders).map(([hk, hv]) => (
                  <div
                    key={hk}
                    className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-[11px]"
                  >
                    <span className="truncate text-[var(--text-primary)]">
                      {hk}: {hv}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const next = { ...draft.customHeaders };
                        delete next[hk];
                        setDraft((d) => ({ ...d, customHeaders: next }));
                      }}
                      className="cursor-pointer text-[var(--text-muted)] hover:text-rose-500"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ))}
                <div className="flex gap-2">
                  <Input
                    mono
                    value={newHeaderKey}
                    onChange={(e) => setNewHeaderKey(e.target.value)}
                    placeholder={t('provider.editor.headerKey')}
                  />
                  <Input
                    mono
                    value={newHeaderVal}
                    onChange={(e) => setNewHeaderVal(e.target.value)}
                    placeholder={t('provider.editor.headerValue')}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (!newHeaderKey.trim()) return;
                      setDraft((d) => ({
                        ...d,
                        customHeaders: {
                          ...d.customHeaders,
                          [newHeaderKey.trim()]: newHeaderVal.trim(),
                        },
                      }));
                      setNewHeaderKey('');
                      setNewHeaderVal('');
                    }}
                  >
                    {t('common.add')}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Dedicated Searchable Upstream Model Browser (Built for 500+ model providers) */}
      <ModelBrowserDialog
        open={browserOpen}
        providerName={draft.name}
        catalogModels={discoveredCatalog}
        addedModelIds={addedModelIds}
        fetching={fetching}
        probeResult={probeResult}
        onRefresh={() => handleFetchModels(false)}
        onAddModel={handleAddFromBrowser}
        onRemoveModel={handleRemoveModel}
        onAddBatch={handleAddBatchFromBrowser}
        onClose={() => setBrowserOpen(false)}
      />

      {/* Per-Model Detailed Parameter & Capability Dialog */}
      <ModelConfigDialog
        open={Boolean(editingModel)}
        provider={draft}
        model={editingModel}
        onClose={() => setEditingModel(null)}
        onApply={handleApplyModelConfig}
      />

      <ConfirmDialog
        open={confirmDiscardBack}
        title={isZh ? '放弃未保存的供应商修改？' : 'Discard unsaved provider changes?'}
        description={
          isZh
            ? '当前有未保存的配置更改，返回列表后这些修改将会丢失。'
            : 'You have unsaved changes to this provider. Returning now will discard them.'
        }
        confirmLabel={isZh ? '放弃并返回' : 'Discard & go back'}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setConfirmDiscardBack(false)}
        onConfirm={() => {
          setConfirmDiscardBack(false);
          setHasUnsavedSettingsDraft(false);
          onBack();
        }}
      />
    </div>
  );
}
