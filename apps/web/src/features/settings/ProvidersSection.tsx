import { useId, useMemo, useRef, useState } from 'react';
import type { AssistantModelPoolScope, ProviderConfig, ProviderPreset, RoleModelMapping } from '@orkeva/shared';
import { Check, Plus, Server, Sparkles } from 'lucide-react';
import { ActionButton } from '../../components/ui/ActionButton';
import { Dialog } from '../../components/ui/Dialog';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { ProviderResourceFeedback } from '../../subsystems/providers/ProviderResourceFeedback';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { ProviderRow } from './ProviderRow';
import { providerTargetNames } from './provider-target-name';
import { ProviderEditor } from './ProviderEditor';
import { assistantModelMembershipIntent, assistantModelPoolScopeIntent } from './assistant-routing-intent';

/** Role assignments remain editable even with no currently executable models.
 * Keep each receipt attached to its own role instead of treating the latest
 * unrelated Settings save as acknowledgement of this selection. */
function RoleModelField({ role, label, value }: { role: keyof RoleModelMapping; label: string; value: string }) {
  const { t } = useI18n();
  const patch = useSettingsStore(state => state.patchSettings);
  const feedbackId = useId();
  const owner = useRef(0);
  const [phase, setPhase] = useState<'idle' | 'pending' | 'failed'>('idle');
  const select = async (next: string) => {
    if (value === next && phase !== 'failed') return;
    const request = ++owner.current;
    setPhase('pending');
    const accepted = await patch({ roleModels: { [role]: next } }).catch(() => false);
    if (request === owner.current) setPhase(accepted ? 'idle' : 'failed');
  };
  return <FieldRow layout="stacked" label={label} control={
    <>
      <ModelSelect size="sm" align="left" allowUnset
        unsetLabel={t(role === 'defaultModel' ? 'settings.providers.roleDefaultUnset' : 'common.inherit')}
        value={value} onChange={next => void select(next)} className="w-full"
        ariaDescribedBy={phase === 'failed' ? feedbackId : undefined} ariaBusy={phase === 'pending'} />
      {phase === 'failed' && <p id={feedbackId} role="alert" className="mt-1 text-ui-11px text-rose-600 dark:text-rose-300">
        {t('settings.providers.roleSaveFailed')}
      </p>}
    </>
  } />;
}

export function ProvidersSection() {
  const { t, locale } = useI18n();
  const providers = useProviderStore((s) => s.providers);
  const presets = useProviderStore((s) => s.presets);
  const providerRead = useProviderStore(s => s.reads.providers);
  const presetRead = useProviderStore(s => s.reads.presets);
  const collectionHeading = useRef<HTMLHeadingElement>(null);
  const presetsPanel = useRef<HTMLDivElement>(null);
  const targetNames = useMemo(() => providerTargetNames(providers, locale === 'zh-CN'), [providers, locale]);

  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const patchSettingsIntent = useSettingsStore((s) => s.patchSettingsIntent);
  const { options: catalogModels } = useModelCatalog();
  const routingReceiptId = useId();
  const routingRequest = useRef(0);
  const [routingReceipts, setRoutingReceipts] = useState<Record<string, {
    request: number; label: string; phase: 'pending' | 'failed';
  }>>({});
  // Each independent intent owns its own acknowledgement. A successful save
  // elsewhere in the card must not erase a rejected model's error.
  const saveRouting = async (key: string, label: string, write: () => Promise<boolean>) => {
    const request = ++routingRequest.current;
    setRoutingReceipts(current => ({ ...current, [key]: { request, label, phase: 'pending' } }));
    let accepted = false;
    try { accepted = await write(); } catch { /* Report the scoped failure below. */ }
    setRoutingReceipts(current => {
      if (current[key]?.request !== request) return current;
      if (!accepted) return { ...current, [key]: { request, label, phase: 'failed' } };
      const next = { ...current }; delete next[key]; return next;
    });
  };
  const routingFeedbackId = (key: string) => `${routingReceiptId}-${encodeURIComponent(key)}`;
  const routingAllowLabel = locale === 'zh-CN' ? '允许助手为节点自动选择模型与思考强度' : 'Allow assistant to pick model & reasoning effort per node';
  const routingScopeLabel = locale === 'zh-CN' ? '候选模型池范围' : 'Allowed model pool';

  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [editing, setEditing] = useState<{
    provider: ProviderConfig;
    preset?: ProviderPreset;
    isNew: boolean;
    targetName?: string;
  } | null>(null);

  const startFromPreset = (preset: ProviderPreset) => {
    const newProvider: ProviderConfig = {
      id: `prov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 4)}`,
      name: preset.id === 'custom' ? '' : preset.name,
      presetId: preset.id,
      enabled: true,
      primaryProtocol: preset.primaryProtocol,
      endpoints: { ...preset.endpoints },
      keys: preset.noKeyRequired
        ? []
        : [{ id: `key_${Date.now().toString(36)}`, label: 'Primary', apiKey: '', enabled: true, weight: 10 }],
      keyRoutingStrategy: 'priority',
      authHeader: 'auto',
      customHeaders: {},
      extraBody: '',
      proxyMode: 'inherit_global',
      proxyUrl: '',
      timeoutMs: 60000,
      maxConcurrency: 4,
      maxRetries: 2,
      streamEnabled: true,
      priceRate: 1,
      models: [],
    };
    setPresetDialogOpen(false);
    setEditing({ provider: newProvider, preset, isNew: true });
  };

  if (editing) {
    return (
      <ProviderEditor
        provider={editing.provider}
        preset={editing.preset}
        isNew={editing.isNew}
        targetName={editing.targetName}
        onBack={() => setEditing(null)}
        onSaved={() => setEditing(null)}
      />
    );
  }

  return (
    <div className="min-h-0 min-w-0 flex-1 space-y-6 overflow-y-auto px-3 py-5 sm:px-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 ref={collectionHeading} tabIndex={-1} className="text-ui-14px font-semibold text-[var(--text-primary)]">
            {providerRead.confirmed ? t('settings.providers.configured', { count: providers.length }) : t('settings.providers')}
          </h3>
          <p className="mt-0.5 text-ui-12px text-[var(--text-muted)]">
            {t('settings.providers.subtitle')}
          </p>
        </div>
        <ActionButton label={t('settings.providers.add')} icon={<Plus className="h-3.5 w-3.5" />} variant="primary" size="sm" onClick={() => setPresetDialogOpen(true)} />
      </div>

      <div className="space-y-2 empty:hidden">
        <ProviderResourceFeedback resource="providers" focusAfterRetry={() => collectionHeading.current?.focus({ preventScroll: true })} />
        {!presetDialogOpen && <ProviderResourceFeedback resource="presets" focusAfterRetry={() => collectionHeading.current?.focus({ preventScroll: true })} />}
        <ProviderResourceFeedback resource="catalog" focusAfterRetry={() => collectionHeading.current?.focus({ preventScroll: true })} />
      </div>
      {providers.length === 0 && !providerRead.confirmed ? null : providers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-6 py-12 text-center">
          <Server className="mx-auto mb-2.5 h-6 w-6 text-[var(--text-muted)]" strokeWidth={1.5} />
          <div className="text-ui-13px font-medium text-[var(--text-primary)]">
            {t('settings.providers.emptyTitle')}
          </div>
          <p className="mx-auto mt-1 max-w-[380px] text-ui-12px text-[var(--text-muted)]">
            {t('settings.providers.emptyDesc')}
          </p>
          <ActionButton label={t('settings.providers.addFirst')} icon={<Plus className="h-3.5 w-3.5" />}
            variant="secondary"
            size="sm"
            className="mt-4"
            onClick={() => setPresetDialogOpen(true)} />
        </div>
      ) : (
        <div className="space-y-2">
          {providers.map(p => {
            const targetName = targetNames.get(p.id) ?? p.name;
            return <ProviderRow key={p.id} provider={p} targetName={targetName} collectionHeading={collectionHeading}
              onEdit={() => setEditing({ provider: p, targetName, preset: presets.find(x => x.id === p.presetId), isNew: false })} />;
          })}
        </div>
      )}

      {settings && (
        <SectionCard title={t('settings.providers.roleModelsTitle')}>
          <div className="p-4">
            {providerRead.confirmed && catalogModels.length === 0 && (
              <p className="mb-3 text-ui-12px text-[var(--text-muted)]">
                {t('settings.providers.roleModelsEmpty')}
              </p>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {([
                ['defaultModel', t('settings.providers.roleDefault')],
                ['assistant', t('settings.providers.roleAssistant')],
                ['explore', t('settings.providers.roleExplore')],
                ['code', t('settings.providers.roleCode')],
                ['verify', t('settings.providers.roleVerify')],
                ['fix', t('settings.providers.roleFix')],
              ] as const).map(([role, label]) => (
                <RoleModelField key={role} role={role} label={label} value={settings.roleModels[role]} />
              ))}
            </div>
          </div>
        </SectionCard>
      )}

      {settings && (
        <SectionCard
          title={
            locale === 'zh-CN'
              ? '助手智能选模与思考强度路由'
              : 'Assistant Smart Model & Reasoning Routing'
          }
        >
          <FieldRow
            label={routingAllowLabel}
            description={
              locale === 'zh-CN'
                ? '开启后，总控助手会根据节点复杂度和模态（代码、推理、视觉、生图）从允许的候选池中自动分配最优模型与思考档位'
                : 'When enabled, the Graph Manager dynamically selects the best model and reasoning effort from your allowed pool'
            }
            control={
              <Switch
                checked={Boolean(settings.assistantRouting?.allowAutoModelSelection)}
                onChange={(allowAutoModelSelection) => void saveRouting('allow', routingAllowLabel,
                  () => patchSettings({ assistantRouting: { allowAutoModelSelection } }))}
              />
            }
          />

          {settings.assistantRouting?.allowAutoModelSelection && (
            <>
              <FieldRow
                label={routingScopeLabel}
                description={
                  locale === 'zh-CN'
                    ? '限制助手可以从哪些模型中自动挑选（始终受白名单强校验保护）'
                    : 'Restrict which models the assistant may choose from'
                }
                control={
                  <SegmentedControl<AssistantModelPoolScope>
                    value={settings.assistantRouting.modelPoolScope ?? 'all_enabled_providers'}
                    onChange={(modelPoolScope) => void saveRouting('scope', routingScopeLabel,
                      () => patchSettingsIntent(assistantModelPoolScopeIntent(modelPoolScope)))}
                    options={[
                      {
                        value: 'defaults_only',
                        label: locale === 'zh-CN' ? '仅默认模型' : 'Defaults only',
                      },
                      {
                        value: 'all_enabled_providers',
                        label: locale === 'zh-CN' ? '供应商全部' : 'All enabled',
                      },
                      {
                        value: 'custom',
                        label: locale === 'zh-CN' ? '自定义池' : 'Custom',
                      },
                    ]}
                  />
                }
              />

              {settings.assistantRouting.modelPoolScope === 'custom' && (
                <div className="space-y-2 px-4 py-3">
                  <div className="flex items-center gap-1.5 text-ui-11-5px text-[var(--text-secondary)]">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>
                      {locale === 'zh-CN'
                        ? `勾选允许助手自动调度的模型（已选 ${settings.assistantRouting.customModelPool.length}）`
                        : `Select models allowed for assistant auto-routing (${settings.assistantRouting.customModelPool.length} selected)`}
                    </span>
                  </div>
                  {catalogModels.length === 0 ? (
                    <div className="text-ui-11-5px text-[var(--text-muted)]">
                      {providerRead.confirmed ? t('settings.providers.roleModelsEmpty') :
                        (locale === 'zh-CN' ? '模型可用性尚未确认。' : 'Model availability has not been confirmed.')}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {catalogModels.map((opt) => {
                        const selected = settings.assistantRouting.customModelPool.includes(opt.value);
                        const key = 'model:' + opt.value;
                        const label = opt.label + ' · ' + opt.providerName;
                        const receipt = routingReceipts[key];
                        return (
                          <ActionButton label={label} variant="plain" aria-pressed={selected} icon={selected && <Check className="h-3 w-3 text-[var(--accent)]" />}
                            aria-busy={receipt?.phase === 'pending' || undefined}
                            aria-describedby={receipt?.phase === 'failed' ? routingFeedbackId(key) : undefined}
                            key={opt.value}
                            type="button"
                            onClick={() => void saveRouting(key, label,
                              () => patchSettingsIntent(assistantModelMembershipIntent(opt.value, !selected)))}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-ui-11px transition ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                          >

                            <span>{opt.label}</span>
                            <span className="text-ui-9-5px opacity-65">{opt.providerName}</span>
                          </ActionButton>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
          {Object.entries(routingReceipts).some(([, receipt]) => receipt.phase === 'failed') && (
            <div className="space-y-1 px-4 pb-3">
              {Object.entries(routingReceipts).filter(([, receipt]) => receipt.phase === 'failed').map(([key, receipt]) => (
                <p key={key} id={routingFeedbackId(key)} role="alert" className="break-words text-ui-11px text-rose-600 dark:text-rose-300">
                  {locale === 'zh-CN' ? `无法保存智能选模设置：${receipt.label}。请重试。` : `Could not save model routing change: ${receipt.label}. Try again.`}
                </p>
              ))}
            </div>
          )}
        </SectionCard>
      )}

      <Dialog
        open={presetDialogOpen}
        onClose={() => setPresetDialogOpen(false)}
        title={t('settings.providers.choosePreset')}
        description={t('settings.providers.choosePresetDesc')}
        maxWidthClass="max-w-[580px]"
      >
        <div ref={presetsPanel} tabIndex={-1} className="p-4">
          <ProviderResourceFeedback resource="presets" focusAfterRetry={() => presetsPanel.current?.focus({ preventScroll: true })} />
          {presetRead.confirmed && presets.length === 0 && <p role="status" className="text-xs">
            {locale === 'zh-CN' ? '没有可用的供应商模板。' : 'No provider templates available.'}
          </p>}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {presets.map((preset) => (
            <ActionButton key={preset.id} variant="plain" size="auto" tooltip={false}
              label={[preset.name, preset.primaryProtocol, locale === 'zh-CN' ? preset.noteZh || preset.note : preset.note].filter(Boolean).join(' ')}
              onClick={() => startFromPreset(preset)}
              className="flex cursor-pointer flex-col items-start rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-left transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-ui-13px font-medium text-[var(--text-primary)]">
                  {preset.name}
                </span>
                <span className="rounded bg-[var(--bg-input)] px-1.5 py-0.5 font-mono text-ui-10px text-[var(--text-muted)]">
                  {preset.primaryProtocol}
                </span>
              </div>
              <span className="mt-1 text-ui-11-5px text-[var(--text-muted)]">
                {locale === 'zh-CN' ? preset.noteZh || preset.note : preset.note}
              </span>
            </ActionButton>
          ))}
          </div>
        </div>
      </Dialog>

    </div>
  );
}
