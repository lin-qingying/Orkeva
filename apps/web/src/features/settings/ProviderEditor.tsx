import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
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
  Check,
  ChevronDown,
  ChevronRight,
  KeyRound,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { useTrackedState } from '../../components/ui/use-tracked-state';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Input, Textarea } from '../../components/ui/Input';
import { Select } from '../../components/ui/Select';
import { FieldRow } from '../../components/ui/SectionCard';
import { Switch } from '../../components/ui/Switch';
import { Tooltip } from '../../components/ui/Tooltip';
import { describeModelCapabilities, ModelCapabilityBadges } from './ModelCapabilityBadges';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProviderStore } from '../../stores/providerStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { ModelBrowserDialog } from './ModelBrowserDialog';
import { ModelConfigDialog } from './ModelConfigDialog';
import { ProviderChatStreamingSetting } from './ProviderChatStreamingSetting';
import { createProviderDiscoveryAuthority } from './provider-discovery-authority';
import { boundedProviderInt, equalProviderDraft, hasInvalidProviderNumbers, isCompleteProviderNumber, prepareProviderDraft, rebaseProviderDraft } from './provider-editor-draft';

interface ProviderEditorProps {
  provider: ProviderConfig;
  preset?: ProviderPreset;
  isNew?: boolean;
  targetName?: string;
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
  targetName,
  onBack,
  onSaved,
}: ProviderEditorProps) {
  const { t, locale } = useI18n();
  const fieldGroup = useId();
  const createProvider = useProviderStore((s) => s.createProvider);
  const updateProvider = useProviderStore((s) => s.updateProvider);
  const fetchModels = useProviderStore((s) => s.fetchModels);
  const setHasUnsavedSettingsDraft = useLayoutStore((s) => s.setHasUnsavedSettingsDraft);
  const notify = useNotificationStore((s) => s.notify);

  const [draft, writeDraft, liveDraft] = useTrackedState(() => structuredClone(provider));
  const [savedProvider, setSavedProvider, liveSavedProvider] = useTrackedState<ProviderConfig | null>(() => isNew ? null : provider);
  const [timeoutInput, writeTimeoutInput, liveTimeout] = useTrackedState(String(provider.timeoutMs));
  const [concurrencyInput, setConcurrencyInput, liveConcurrency] = useTrackedState(String(provider.maxConcurrency));
  const [retriesInput, setRetriesInput, liveRetries] = useTrackedState(String(provider.maxRetries));
  const [weightInputs, setWeightInputs, liveWeights] = useTrackedState<Record<string, string>>({});

  const [saving, setSaving] = useState(false);
  const lifetime = useRef<symbol | null>(null);
  const inFlightSave = useRef<symbol | null>(null);
  const [authority] = useState(() => createProviderDiscoveryAuthority(provider, String(provider.timeoutMs)));
  const [discovery, setDiscovery, liveDiscovery] = useTrackedState<{
    generation: number;
    fetching: boolean;
    probeResult: ProviderProbeResult | null;
    catalog: ProviderModelEntry[];
  }>({ generation: 0, fetching: false, probeResult: null, catalog: [] });
  const { fetching, probeResult, catalog: discoveredCatalog } = discovery;
  const [browserOpen, setBrowserOpen, liveBrowserOpen] = useTrackedState(false);

  const clearDiscovery = useCallback(() => {
    setDiscovery({ generation: authority.generation, fetching: false, probeResult: null, catalog: [] });
  }, [authority, setDiscovery]);
  const setDraft = useCallback((update: SetStateAction<ProviderConfig>) => {
    let next = typeof update === 'function' ? update(liveDraft.current) : update;
    if (authority.synchronize(next, liveTimeout.current)) {
      clearDiscovery();
      next = { ...next, lastFetchedAt: undefined, lastError: undefined };
    }
    writeDraft(next);
  }, [authority, clearDiscovery, liveDraft, liveTimeout, writeDraft]);
  const setTimeoutInput = useCallback((update: SetStateAction<string>) => {
    const next = typeof update === 'function' ? update(liveTimeout.current) : update;
    if (authority.synchronize(liveDraft.current, next)) {
      clearDiscovery();
      writeDraft(current => ({ ...current, lastFetchedAt: undefined, lastError: undefined }));
    }
    writeTimeoutInput(next);
  }, [authority, clearDiscovery, liveDraft, liveTimeout, writeDraft, writeTimeoutInput]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [moreEndpointsOpen, setMoreEndpointsOpen] = useState(false);
  const [modelSearch, setModelSearch] = useState('');
  const [manualModelId, setManualModelId] = useState('');
  const manualModelDraft = useRef('');
  const manualLookup = useRef(false);
  const [lookingUpManualModel, setLookingUpManualModel] = useState(false);
  const [editingModel, setEditingModel, liveEditingModel] = useTrackedState<ProviderModelEntry | null>(null);
  const [newHeaderKey, setNewHeaderKey, liveHeaderKey] = useTrackedState('');
  const [newHeaderVal, setNewHeaderVal, liveHeaderValue] = useTrackedState('');
  const [confirmDiscardBack, setConfirmDiscardBack] = useState(false);

  const creating = savedProvider === null;
  const auxiliaryDraft = manualModelId.trim() || newHeaderKey.trim() || newHeaderVal.trim();
  const isDirty = !savedProvider || !equalProviderDraft(draft, savedProvider) ||
    timeoutInput !== String(savedProvider.timeoutMs) || concurrencyInput !== String(savedProvider.maxConcurrency) ||
    retriesInput !== String(savedProvider.maxRetries) || Object.keys(weightInputs).length > 0 || Boolean(auxiliaryDraft);

  useLayoutEffect(() => {
    lifetime.current = Symbol('provider editor');
    return () => {
      lifetime.current = null;
      inFlightSave.current = null;
      authority.revoke();
      setHasUnsavedSettingsDraft(false);
    };
  }, [authority, setHasUnsavedSettingsDraft]);

  useLayoutEffect(() => {
    setHasUnsavedSettingsDraft(isDirty);
  }, [isDirty, setHasUnsavedSettingsDraft]);

  const readDraft = () => ({
    draft: liveDraft.current,
    raw: {
      timeoutInput: liveTimeout.current, concurrencyInput: liveConcurrency.current,
      retriesInput: liveRetries.current, weightInputs: liveWeights.current,
    },
  });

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
    setWeightInputs(current => {
      if (!Object.hasOwn(current, id)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const handleApplyRegion = (regionId: string) => {
    const region = preset?.regions.find((r) => r.id === regionId);
    if (!region) return;
    setDraft((d) => ({ ...d, endpoints: { ...region.endpoints } }));
  };

  const handleSave = async (trigger: HTMLButtonElement) => {
    const owner = lifetime.current;
    if (!owner || inFlightSave.current) return;
    const submitted = readDraft();
    if (!submitted.draft.name.trim()) return;
    if (hasInvalidProviderNumbers(submitted.draft, submitted.raw)) {
      const editor = trigger.closest('section');
      const findInvalid = () => editor?.querySelector<HTMLInputElement>('input[aria-invalid="true"]');
      const invalid = findInvalid();
      if (invalid) invalid.focus();
      else {
        setAdvancedOpen(true);
        const doc = trigger.ownerDocument;
        doc.defaultView?.requestAnimationFrame(() => {
          if (lifetime.current === owner && (doc.activeElement === trigger || doc.activeElement === doc.body)) findInvalid()?.focus();
        });
      }
      notify(locale === 'zh-CN' ? '请填写完整的数字后再保存。' : 'Enter a complete number before saving.', { kind: 'error' });
      return;
    }
    const baseline = liveSavedProvider.current;
    const merged = prepareProviderDraft(submitted.draft, submitted.raw);
    const request = Symbol('provider save');
    inFlightSave.current = request;
    setSaving(true);
    try {
      // Existing rates and enabled state belong to their dedicated controls,
      // not this editor's opening snapshot (which may predate a row change).
      const configuration: Partial<ProviderConfig> = { ...merged };
      delete configuration.priceRate;
      delete configuration.enabled;
      const modelsChanged = !equalProviderDraft(merged.models, baseline?.models);
      if (!modelsChanged) delete configuration.models;
      const saved = baseline
        ? await updateProvider(baseline.id, configuration, modelsChanged ? true : undefined)
        : await createProvider(merged);
      if (lifetime.current !== owner || inFlightSave.current !== request) return;
      const latest = readDraft();
      const hasUnsubmittedWork = !equalProviderDraft(submitted, latest) || liveEditingModel.current !== null ||
        liveBrowserOpen.current || Boolean(manualModelDraft.current.trim() || liveHeaderKey.current.trim() || liveHeaderValue.current.trim());
      if (!hasUnsubmittedWork) {
        setHasUnsavedSettingsDraft(false);
        notify(t('settings.saved'), { kind: 'success' });
        onSaved(saved);
        return;
      }

      // The response becomes the new saved baseline (and ID after the first
      // create). Keep newer edits, but do not retain a submitted secret that
      // the acknowledgement deliberately returned redacted.
      setSavedProvider(saved);
      setDraft(rebaseProviderDraft(merged, prepareProviderDraft(latest.draft, latest.raw), saved));
      if (latest.raw.timeoutInput === submitted.raw.timeoutInput) setTimeoutInput(String(saved.timeoutMs));
      if (latest.raw.concurrencyInput === submitted.raw.concurrencyInput) setConcurrencyInput(String(saved.maxConcurrency));
      if (latest.raw.retriesInput === submitted.raw.retriesInput) setRetriesInput(String(saved.maxRetries));
      setWeightInputs(Object.fromEntries(Object.entries(latest.raw.weightInputs)
        .filter(([id, raw]) => raw !== submitted.raw.weightInputs[id])));
      notify(locale === 'zh-CN' ? '先前的更改已保存，新的编辑仍保留在此处。'
        : 'Earlier changes were saved. Your newer edits are still here.', { kind: 'success' });
    } catch (err) {
      if (lifetime.current === owner && inFlightSave.current === request) {
        notify(err instanceof Error ? err.message : 'Save failed', { kind: 'error' });
      }
    } finally {
      if (lifetime.current === owner && inFlightSave.current === request) {
        inFlightSave.current = null;
        setSaving(false);
      }
    }
  };

  const handleFetchModels = async (openBrowser = true) => {
    const owner = lifetime.current;
    if (!owner) return;
    const request = authority.begin();
    if (!request) return; // Single-flight for this connection configuration.
    if (openBrowser) setBrowserOpen(true);
    const snapshot = readDraft();
    const submitted = prepareProviderDraft(snapshot.draft, snapshot.raw);
    const stillOwns = () => lifetime.current === owner && authority.owns(request);
    const fail = (message: string, result?: ProviderProbeResult) => {
      if (!stillOwns()) return;
      setDiscovery({
        generation: authority.generation, fetching: false, catalog: [],
        probeResult: result ?? { ok: false, protocol: submitted.primaryProtocol, endpointTested: '', latencyMs: 0, message },
      });
      notify(message, { kind: 'error' });
    };
    // Clear old success and its selection surface before the new request;
    // no further model can be picked from a stale or pending result.
    setDiscovery({ generation: authority.generation, fetching: true, probeResult: null, catalog: [] });
    const genericFailure = locale === 'zh-CN' ? '拉取模型失败。' : 'Fetch models failed.';
    try {
      if (!isCompleteProviderNumber(snapshot.raw.timeoutInput)) {
        fail(locale === 'zh-CN' ? '请先填写完整的超时时间。' : 'Enter a complete timeout before fetching models.');
        return;
      }
      const res = await fetchModels(submitted.id, submitted);
      if (!stillOwns()) return;
      if (res.result.ok && res.result.fetchedModels) {
        const catalog = res.result.fetchedModels;
        setDiscovery({ generation: authority.generation, fetching: false, probeResult: res.result, catalog });
        const byId = new Map(catalog.map(model => [model.id, model]));
        setDraft(current => ({
          ...current,
          models: current.models.map(model => {
            const fresh = byId.get(model.id);
            if (!fresh) return model;
            // Keep the user's current selections and edits; discovery only
            // enriches matching existing rows and never silently adds models.
            if (model.userEdited) return { ...fresh, ...model, picked: model.picked };
            return {
              ...fresh, picked: model.picked,
              displayName: model.displayName || fresh.displayName,
              protocolOverride: model.protocolOverride ?? fresh.protocolOverride,
              temperatureOverride: model.temperatureOverride ?? fresh.temperatureOverride,
            };
          }),
          lastFetchedAt: Date.now(),
          lastError: undefined,
        }));
      } else {
        fail(res.result.ok ? genericFailure : res.result.message, res.result.ok ? undefined : res.result);
      }
    } catch {
      fail(genericFailure);
    } finally {
      authority.finish(request);
    }
  };

  // An old DOM event must not add a model by ID from a retired catalog (even
  // when a replacement catalog contains a row with the same ID).
  const readyCatalog = () => lifetime.current && liveDiscovery.current === discovery &&
    !discovery.fetching && discovery.probeResult?.ok ? discovery.catalog : null;

  const handleAddFromBrowser = (model: ProviderModelEntry) => {
    const fresh = readyCatalog()?.find(row => row.id === model.id);
    if (!fresh) return;
    setDraft(current => current.models.some(row => row.id === fresh.id) ? current
      : { ...current, models: [...current.models, { ...fresh, picked: true }] });
  };

  const handleAddBatchFromBrowser = (models: ProviderModelEntry[]) => {
    const catalog = readyCatalog();
    if (!catalog) return;
    const selected = new Set(models.map(row => row.id));
    setDraft(current => {
      const existing = new Set(current.models.map(row => row.id));
      const toAdd = catalog.filter(row => selected.has(row.id) && !existing.has(row.id)).map(row => ({ ...row, picked: true }));
      return { ...current, models: [...current.models, ...toAdd] };
    });
  };

  const handleRemoveModel = (modelId: string) => {
    setDraft((d) => ({ ...d, models: d.models.filter((m) => m.id !== modelId) }));
  };

  const handleAddManualModel = async () => {
    const submitted = manualModelDraft.current;
    const id = submitted.trim();
    if (manualLookup.current || !id || draft.models.some((m) => m.id === id)) return;
    // Enter and the pointer enter the same action, even before React has
    // painted the busy Add button. A failed lookup still allows a manual ID.
    manualLookup.current = true;
    setLookingUpManualModel(true);
    try {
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
      // The catalog browser may also have supplied this ID while we awaited.
      setDraft(current => current.models.some(model => model.id === id)
        ? current : { ...current, models: [...current.models, entry] });
      if (manualModelDraft.current === submitted) {
        manualModelDraft.current = '';
        setManualModelId('');
        setEditingModel(current => current ?? entry);
      }
    } finally {
      manualLookup.current = false;
      setLookingUpManualModel(false);
    }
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
      const alias = m.displayName?.trim();
      if (alias) counts.set(alias, (counts.get(alias) ?? 0) + 1);
    }
    return counts;
  }, [draft.models]);

  const addedModelIds = useMemo(() => new Set(draft.models.map((m) => m.id)), [draft.models]);
  const isZh = locale === 'zh-CN';
  const presetNote = locale === 'zh-CN' ? preset?.noteZh || preset?.note : preset?.note;

  const numericFields = [
    { key: 'timeoutMs', label: t('provider.editor.timeout'), value: timeoutInput, set: setTimeoutInput, min: 5000, max: 300000 },
    { key: 'maxConcurrency', label: t('provider.editor.concurrency'), value: concurrencyInput, set: setConcurrencyInput, min: 1, max: 64 },
    { key: 'maxRetries', label: t('provider.editor.retries'), value: retriesInput, set: setRetriesInput, min: 0, max: 5 },
  ] as const;

  const form = (
    <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto px-3 py-5 sm:px-6">
      {/* 1. Endpoints */}
      <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="grid grid-cols-2 gap-3">
          <FieldRow layout="stacked" label={t('provider.editor.displayName')} control={id =>
            <Input id={id}
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder={t('provider.editor.displayNamePlaceholder')}
            />
          } />
          <FieldRow layout="stacked" label={t('provider.editor.primaryProtocol')} control={
            <Select
              value={draft.primaryProtocol}
              options={PROTOCOL_OPTIONS}
              onChange={(val) => setDraft((d) => ({ ...d, primaryProtocol: val as WireProtocol }))}
              className="w-full"
            />
          } />
        </div>

        {preset && preset.regions.length > 0 && (
          <div>
            <label className="mb-1.5 block text-ui-11-5px font-medium text-[var(--text-secondary)]">
              {t('provider.editor.region')}
            </label>
            <div className="flex flex-wrap gap-1.5">
              {preset.regions.map((r) => (
                <ActionButton key={r.id} label={r.name} variant="plain" size="auto" tooltip={false}
                  onClick={() => handleApplyRegion(r.id)}
                  className="cursor-pointer rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1 text-ui-11-5px text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]" />
              ))}
            </div>
          </div>
        )}

        <FieldRow layout="stacked"
          label={`${PROTOCOL_OPTIONS.find(o => o.value === draft.primaryProtocol)?.label ?? draft.primaryProtocol} URL`}
          description={t('provider.editor.urlHint')} control={id =>
            <Input id={id} mono
              value={draft.endpoints[draft.primaryProtocol]}
              onChange={e => setDraft(d => ({ ...d, endpoints: { ...d.endpoints, [d.primaryProtocol]: e.target.value } }))}
              placeholder="https://api.example.com/v1"
            />
          } />

        <div>
          <ActionButton label={t('provider.editor.moreEndpoints')} variant="plain" aria-expanded={moreEndpointsOpen} icon={moreEndpointsOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            type="button"
            onClick={() => setMoreEndpointsOpen((v) => !v)}
            className="flex cursor-pointer items-center gap-1 text-ui-11-5px text-[var(--text-secondary)] hover:text-[var(--text-primary)]" />

          {moreEndpointsOpen && (
            <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {PROTOCOL_OPTIONS.filter((o) => o.value !== draft.primaryProtocol).map((o) => (
                <FieldRow key={o.value} layout="stacked" label={`${o.label} URL`} control={id =>
                  <Input id={id} mono
                    value={draft.endpoints[o.value]}
                    onChange={e => setDraft(d => ({ ...d, endpoints: { ...d.endpoints, [o.value]: e.target.value } }))}
                    placeholder={t('provider.editor.optionalEndpoint')}
                  />
                } />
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
            <span className="text-ui-12-5px font-medium text-[var(--text-primary)]">
              {t('provider.editor.keyPool')}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {draft.keys.length > 1 && (
              <Select
                size="xs"
                align="right"
                ariaLabel={t('provider.editor.keyRouting')}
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
            <ActionButton label={t('provider.editor.addKey')} icon={<Plus className="h-3 w-3" />} variant="secondary" size="xs" onClick={addKeyAccount} />
          </div>
        </div>

        {draft.keys.length > 1 && draft.keyRoutingStrategy === 'weighted' && (
          <p className="text-ui-11px text-[var(--text-muted)]">{t('provider.editor.routingWeightedHint')}</p>
        )}

        {draft.keys.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[var(--border-default)] py-4 text-center text-ui-11-5px text-[var(--text-muted)]">
            {preset?.noKeyRequired ? t('provider.editor.noKeyLocal') : t('provider.editor.noKeyEmpty')}
          </div>
        ) : (
          <div className="space-y-2">
            {draft.keys.map((k, index) => (
              <div
                key={k.id}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2"
              >
                <div className="w-28">
                  <Input
                    aria-label={isZh ? `API 密钥 ${index + 1} 备注` : `API key ${index + 1} label`}
                    value={k.label}
                    onChange={(e) => updateKey(k.id, { label: e.target.value })}
                    placeholder={t('provider.editor.keyLabel')}
                  />
                </div>
                <div className="min-w-[180px] flex-1">
                  <Input
                    mono
                    type="password"
                    aria-label={isZh ? `API 密钥 ${index + 1} 值` : `API key ${index + 1} value`}
                    value={k.apiKey}
                    onChange={(e) => updateKey(k.id, { apiKey: e.target.value })}
                    placeholder="sk-..."
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label htmlFor={`${fieldGroup}-weight-${index}`} className="text-ui-10-5px text-[var(--text-muted)]">
                    {t('provider.editor.keyWeight')}
                  </label>
                  <div className="w-14">
                    <Input
                      id={`${fieldGroup}-weight-${index}`}
                      aria-label={isZh ? `API 密钥 ${index + 1} 权重` : `API key ${index + 1} weight`}
                      aria-invalid={!isCompleteProviderNumber(weightInputs[k.id] ?? String(k.weight)) || undefined}
                      mono
                      type="number"
                      min={1}
                      max={100}
                      value={weightInputs[k.id] ?? String(k.weight)}
                      onChange={(e) =>
                        setWeightInputs((prev) => ({ ...prev, [k.id]: e.target.value }))
                      }
                      onBlur={event => {
                        const raw = liveWeights.current[k.id];
                        if (raw === undefined || event.currentTarget.validity.badInput || !isCompleteProviderNumber(raw)) return;
                        const next = boundedProviderInt(raw, k.weight, 1, 100);
                        setWeightInputs(prev => {
                          const copy = { ...prev };
                          delete copy[k.id];
                          return copy;
                        });
                        updateKey(k.id, { weight: next });
                      }}
                    />
                  </div>
                </div>
                <Switch checked={k.enabled} aria-label={isZh ? `API 密钥 ${index + 1}` : `API key ${index + 1}`}
                  onChange={(enabled) => updateKey(k.id, { enabled })} />
                <IconButton size="xs" touchTarget="comfortable" tone="danger"
                  label={t('provider.editor.removeKey', { number: index + 1 })}
                  icon={<Trash2 className="h-3.5 w-3.5" />}
                  onClick={() => removeKey(k.id)} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Added Models & Upstream Model Browser */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-ui-12-5px font-medium text-[var(--text-primary)]">
              {isZh
                ? `已添加的模型（${draft.models.filter((m) => m.picked).length} 启用 / 共 ${draft.models.length}）`
                : `Added Models (${draft.models.filter((m) => m.picked).length} enabled / ${draft.models.length})`}
            </div>
            <div className="text-ui-11px text-[var(--text-muted)]">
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
            <ActionButton label={fetching
                  ? t('provider.editor.fetching')
                  : discoveredCatalog.length > 0
                    ? isZh
                      ? `浏览上游模型 (${discoveredCatalog.length})`
                      : `Browse models (${discoveredCatalog.length})`
                    : isZh
                      ? '拉取并选择上游模型'
                      : 'Fetch & pick models'} icon={<RefreshCw className={`h-3.5 w-3.5 ${fetching ? 'animate-spin' : ''}`} />}
              variant="secondary"
              size="sm"
              disabled={fetching}
              onClick={() => {
                if (discoveredCatalog.length > 0) setBrowserOpen(true);
                else void handleFetchModels(true);
              }} />
          </div>
        </div>

        {draft.models.length > 4 && (
          <div className="relative">
            <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
            <Input
              aria-label={t('provider.editor.searchModels')}
              value={modelSearch}
              onChange={(e) => setModelSearch(e.target.value)}
              placeholder={t('provider.editor.searchModels')}
              className="pl-8"
            />
          </div>
        )}

        {draft.models.length === 0 && (
          <div className="rounded-lg border border-dashed border-[var(--border-default)] px-4 py-5 text-center text-ui-11-5px text-[var(--text-muted)]">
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
                  <div className="mb-1.5 text-ui-10-5px font-medium text-[var(--text-muted)]">
                    {maker}
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {models.map((m) => {
                    const ctxBadge = formatCompactContext(m.limit.context);
                    const alias = m.displayName?.trim();
                    // A visible alias must not be mistaken for a different registered model's ID.
                    const primaryLabel = alias && displayNameCounts.get(alias) === 1
                      && (alias === m.id || !addedModelIds.has(alias)) ? alias : m.id;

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
                    return (
                      <div
                        key={m.id}
                        role="group"
                        aria-label={primaryLabel}
                        className={`inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-lg border py-0.5 pr-1 pl-2 font-mono text-ui-11px transition ${
                          m.picked
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:border-[var(--border-default)]'
                        }`}
                      >
                        <ActionButton label={primaryLabel} tooltip={false}
                          variant="plain"
                          aria-pressed={m.picked}
                          aria-label={primaryLabel}
                          aria-description={describeModelCapabilities(m, isZh)}
                          onClick={() => toggleModelPicked(m.id)}
                          className="flex min-w-0 max-w-full cursor-pointer flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-sm py-1"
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
                              <Check aria-hidden="true" className="h-2.5 w-2.5 stroke-[3]" />
                            </span>
                          </Tooltip>

                          <Tooltip content={m.id}>
                            {trigger => <span {...trigger} className="min-w-0 max-w-full truncate">{primaryLabel}</span>}
                          </Tooltip>

                          {ctxBadge && (
                            <Tooltip content={ctxTooltip}>
                              <span className="rounded bg-[var(--bg-elevated)] px-1 text-ui-9-5px text-[var(--text-secondary)]">
                                {ctxBadge}
                              </span>
                            </Tooltip>
                          )}
                          <ModelCapabilityBadges model={m} chinese={isZh} decorative />
                        </ActionButton>

                        <div className="ml-auto flex shrink-0 items-center gap-1">
                          <IconButton size="xs" touchTarget="comfortable" aria-haspopup="dialog"
                            label={t('provider.editor.configureModel', { model: primaryLabel })}
                            icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
                            onClick={() => setEditingModel(m)} />
                          <IconButton size="xs" touchTarget="comfortable" tone="danger"
                            label={t('provider.editor.removeModel', { model: primaryLabel })}
                            icon={<X className="h-3.5 w-3.5" />}
                            onClick={() => handleRemoveModel(m.id)} />
                        </div>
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
            aria-label={t('provider.editor.manualModelPlaceholder')}
            onChange={(event) => { manualModelDraft.current = event.target.value; setManualModelId(event.target.value); }}
            onCommit={() => void handleAddManualModel()}
            placeholder={t('provider.editor.manualModelPlaceholder')}
          />
          <Button variant="secondary" size="sm" disabled={!manualModelId.trim() || lookingUpManualModel}
            aria-busy={lookingUpManualModel || undefined} onClick={() => void handleAddManualModel()}>
            {t('common.add')}
          </Button>
        </div>
      </div>

      {/* 4. Advanced Proxy, Concurrency, Extra Body & Headers */}
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <ActionButton label={t('provider.editor.advanced')} variant="plain" aria-expanded={advancedOpen} icon={advancedOpen ? (
            <ChevronDown className="h-4 w-4 text-[var(--text-muted)]" />
          ) : (
            <ChevronRight className="h-4 w-4 text-[var(--text-muted)]" />
          )} iconPosition="after"
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-ui-12-5px font-medium text-[var(--text-primary)]" />

        {advancedOpen && (
          <div className="space-y-3.5 border-t border-[var(--border-subtle)] p-4">
            <div className="grid grid-cols-2 gap-3">
              <FieldRow layout="stacked" label={t('provider.editor.proxyMode')} control={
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
              } />

              <FieldRow layout="stacked" label={t('provider.editor.authHeader')} control={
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
              } />
            </div>

            {draft.proxyMode === 'custom' && (
              <FieldRow layout="stacked" label={t('provider.editor.customProxyUrl')} control={id =>
                <Input id={id} mono
                  value={draft.proxyUrl}
                  onChange={e => setDraft(d => ({ ...d, proxyUrl: e.target.value }))}
                  placeholder="http://127.0.0.1:7890"
                />
              } />
            )}

            <div className="grid grid-cols-3 gap-3">
              {numericFields.map(field => (
                <FieldRow key={field.key} layout="stacked" label={field.label} control={id =>
                  <Input id={id} mono type="number" min={field.min} max={field.max} value={field.value}
                    aria-invalid={!isCompleteProviderNumber(field.value) || undefined}
                    onChange={e => field.set(e.target.value)}
                    onBlur={event => {
                      const raw = event.currentTarget.value;
                      if (event.currentTarget.validity.badInput || !isCompleteProviderNumber(raw)) return;
                      const next = boundedProviderInt(raw, liveDraft.current[field.key], field.min, field.max);
                      field.set(String(next));
                      setDraft(d => ({ ...d, [field.key]: next }));
                    }}
                  />
                } />
              ))}
            </div>

            <ProviderChatStreamingSetting
              draft={draft}
              t={t}
              onChange={(streamEnabled) => setDraft((d) => ({ ...d, streamEnabled }))}
            />

            <FieldRow layout="stacked" label={t('provider.editor.extraBody')} control={id =>
              <Textarea id={id} mono rows={2} value={draft.extraBody}
                onChange={e => setDraft(d => ({ ...d, extraBody: e.target.value }))}
                placeholder='{"reasoning": {"effort": "high"}}'
              />
            } />

            <div role="group" aria-labelledby={`${fieldGroup}-headers`}>
              <div id={`${fieldGroup}-headers`} className="mb-1.5 text-ui-11px text-[var(--text-muted)]">
                {t('provider.editor.customHeaders')}
              </div>
              <div className="space-y-1.5">
                {Object.entries(draft.customHeaders).map(([hk, hv]) => (
                  <div
                    key={hk}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-ui-11px"
                  >
                    <span className="truncate text-[var(--text-primary)]">
                      {hk}: {hv}
                    </span>
                    <IconButton size="xs" touchTarget="comfortable" tone="danger" label={isZh ? '移除请求头 ' + hk : 'Remove header ' + hk}
                      icon={<X className="h-3 w-3" />}
                      onClick={() => {
                        const next = { ...draft.customHeaders };
                        delete next[hk];
                        setDraft((d) => ({ ...d, customHeaders: next }));
                      }}
                    />
                  </div>
                ))}
                <div className="flex gap-2">
                  <Input
                    mono
                    aria-label={t('provider.editor.headerKey')}
                    value={newHeaderKey}
                    onChange={(e) => setNewHeaderKey(e.target.value)}
                    placeholder={t('provider.editor.headerKey')}
                  />
                  <Input
                    mono
                    aria-label={t('provider.editor.headerValue')}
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
    </div>
  );

  return (
    <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <IconButton size="auto" label={isZh ? '返回供应商列表' : 'Back to providers'}
            icon={<ArrowLeft className="h-4 w-4" />}
            onClick={requestBack}
            className="rounded-lg p-1.5" />
          <div className="min-w-0">
            <h3 className="truncate text-ui-14px font-semibold text-[var(--text-primary)]">
              {creating ? t('provider.editor.newTitle') : draft.name}
            </h3>
            {!creating && targetName && targetName !== provider.name && <p className="break-all text-ui-11px text-[var(--text-muted)]">{targetName}</p>}
            {presetNote && (
              <p className="truncate text-ui-11-5px text-[var(--text-muted)]">{presetNote}</p>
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
            disabled={!draft.name.trim()}
            aria-disabled={saving || undefined}
            aria-busy={saving || undefined}
            className="aria-disabled:cursor-wait aria-disabled:opacity-55"
            onClick={event => void handleSave(event.currentTarget)}
          >
            {saving ? t('common.saving') : t('provider.editor.saveBtn')}
          </Button>
        </div>
      </header>

      {/* The scrolling form and its persistent toolbar never cover each other. */}
      {form}

      {/* Dedicated Searchable Upstream Model Browser (Built for 500+ model providers) */}
      <ModelBrowserDialog
        key={discovery.generation}
        open={browserOpen}
        providerName={draft.name}
        catalogModels={discoveredCatalog}
        addedModelIds={addedModelIds}
        fetching={fetching}
        probeResult={probeResult}
        onRefresh={() => handleFetchModels(false)}
        onAddModel={handleAddFromBrowser}
        onRemoveModel={modelId => { if (readyCatalog()?.some(row => row.id === modelId)) handleRemoveModel(modelId); }}
        onAddBatch={handleAddBatchFromBrowser}
        onClose={() => setBrowserOpen(false)}
      />

      {/* Per-Model Detailed Parameter & Capability Dialog */}
      {editingModel && (
        <ModelConfigDialog
          key={editingModel.id}
          provider={draft}
          model={editingModel}
          onClose={() => setEditingModel(null)}
          onApply={handleApplyModelConfig}
        />
      )}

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
    </section>
  );
}
