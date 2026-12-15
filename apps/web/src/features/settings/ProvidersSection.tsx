import { useState } from 'react';
import type { AssistantModelPoolScope, ProviderConfig, ProviderPreset } from '@orkeva/shared';
import { Check, ChevronRight, KeyRound, Plus, Server, Sparkles, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Dialog } from '../../components/ui/Dialog';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { useProviderStore } from '../../stores/providerStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { useModelCatalog } from '../../subsystems/providers/useModelCatalog';
import { ProviderEditor } from './ProviderEditor';

export function ProvidersSection() {
  const { t, locale } = useI18n();
  const providers = useProviderStore((s) => s.providers);
  const presets = useProviderStore((s) => s.presets);
  const updateProvider = useProviderStore((s) => s.updateProvider);
  const deleteProvider = useProviderStore((s) => s.deleteProvider);

  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);
  const { options: catalogModels } = useModelCatalog();

  const [presetDialogOpen, setPresetDialogOpen] = useState(false);
  const [editing, setEditing] = useState<{
    provider: ProviderConfig;
    preset?: ProviderPreset;
    isNew: boolean;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ProviderConfig | null>(null);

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
        onBack={() => setEditing(null)}
        onSaved={() => setEditing(null)}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="text-[14px] font-semibold text-[var(--text-primary)]">
            {t('settings.providers.configured', { count: providers.length })}
          </h3>
          <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
            {t('settings.providers.subtitle')}
          </p>
        </div>
        <Button variant="primary" size="sm" onClick={() => setPresetDialogOpen(true)}>
          <Plus className="h-3.5 w-3.5" />
          <span>{t('settings.providers.add')}</span>
        </Button>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--border-default)] bg-[var(--bg-surface)] px-6 py-12 text-center">
          <Server className="mx-auto mb-2.5 h-6 w-6 text-[var(--text-muted)]" strokeWidth={1.5} />
          <div className="text-[13px] font-medium text-[var(--text-primary)]">
            {t('settings.providers.emptyTitle')}
          </div>
          <p className="mx-auto mt-1 max-w-[380px] text-[12px] text-[var(--text-muted)]">
            {t('settings.providers.emptyDesc')}
          </p>
          <Button
            variant="secondary"
            size="sm"
            className="mt-4"
            onClick={() => setPresetDialogOpen(true)}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('settings.providers.addFirst')}</span>
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          {providers.map((p) => {
            const pickedCount = p.models.filter((m) => m.picked).length;
            const activeKeys = p.keys.filter((k) => k.enabled && k.hasApiKey).length;
            const endpointPreview =
              p.endpoints[p.primaryProtocol] ||
              p.endpoints.chat ||
              p.endpoints.anthropic ||
              p.endpoints.responses ||
              p.endpoints.gemini;

            return (
              <div
                key={p.id}
                className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 transition hover:border-[var(--border-default)]"
              >
                <button
                  type="button"
                  onClick={() =>
                    setEditing({
                      provider: p,
                      preset: presets.find((x) => x.id === p.presetId),
                      isNew: false,
                    })
                  }
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] font-medium text-[var(--text-primary)]">
                        {p.name}
                      </span>
                      <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                        {p.primaryProtocol}
                      </span>
                      {p.lastError && (
                        <span className="rounded bg-rose-500/12 px-1.5 py-0.5 text-[10px] text-rose-500">
                          {t('settings.providers.connError')}
                        </span>
                      )}
                    </div>
                    <div className="tabular-nums mt-1 flex flex-wrap items-center gap-2.5 font-mono text-[11px] text-[var(--text-muted)]">
                      {endpointPreview && <span className="max-w-[260px] truncate">{endpointPreview}</span>}
                      <span className="inline-flex items-center gap-1">
                        <KeyRound className="h-3 w-3" />
                        {t('settings.providers.keysCount', { active: activeKeys, total: p.keys.length })}
                      </span>
                      <span>
                        {t('settings.providers.modelsCount', { picked: pickedCount, total: p.models.length })}
                      </span>
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                </button>

                <div className="flex shrink-0 items-center gap-2.5 border-l border-[var(--border-subtle)] pl-3">
                  <Switch
                    checked={p.enabled}
                    onChange={(enabled) => void updateProvider(p.id, { enabled })}
                  />
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(p)}
                    className="cursor-pointer rounded p-1 text-[var(--text-muted)] hover:bg-rose-500/12 hover:text-rose-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {settings && (
        <SectionCard title={t('settings.providers.roleModelsTitle')}>
          <div className="p-4">
            {catalogModels.length === 0 ? (
              <p className="text-[12px] text-[var(--text-muted)]">
                {t('settings.providers.roleModelsEmpty')}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {(
                  [
                    ['defaultModel', t('settings.providers.roleDefault')],
                    ['assistant', t('settings.providers.roleAssistant')],
                    ['explore', t('settings.providers.roleExplore')],
                    ['code', t('settings.providers.roleCode')],
                    ['verify', t('settings.providers.roleVerify')],
                    ['fix', t('settings.providers.roleFix')],
                  ] as const
                ).map(([roleKey, label]) => (
                  <div key={roleKey} className="space-y-1">
                    <div className="text-[11.5px] text-[var(--text-secondary)]">{label}</div>
                    <ModelSelect
                      size="sm"
                      align="left"
                      allowUnset
                      unsetLabel={t('common.inherit')}
                      value={settings.roleModels[roleKey]}
                      onChange={(val) =>
                        void patchSettings({
                          roleModels: { ...settings.roleModels, [roleKey]: val },
                        })
                      }
                      className="w-full"
                    />
                  </div>
                ))}
              </div>
            )}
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
            label={
              locale === 'zh-CN'
                ? '允许助手为节点自动选择模型与思考强度'
                : 'Allow assistant to pick model & reasoning effort per node'
            }
            description={
              locale === 'zh-CN'
                ? '开启后，总控助手会根据节点复杂度和模态（代码、推理、视觉、生图）从允许的候选池中自动分配最优模型与思考档位'
                : 'When enabled, the Graph Manager dynamically selects the best model and reasoning effort from your allowed pool'
            }
            control={
              <Switch
                checked={Boolean(settings.assistantRouting?.allowAutoModelSelection)}
                onChange={(allowAutoModelSelection) =>
                  void patchSettings({
                    assistantRouting: {
                      modelPoolScope: settings.assistantRouting?.modelPoolScope ?? 'all_enabled_providers',
                      customModelPool: settings.assistantRouting?.customModelPool ?? [],
                      allowAutoModelSelection,
                    },
                  })
                }
              />
            }
          />

          {settings.assistantRouting?.allowAutoModelSelection && (
            <>
              <FieldRow
                label={locale === 'zh-CN' ? '候选模型池范围' : 'Allowed model pool'}
                description={
                  locale === 'zh-CN'
                    ? '限制助手可以从哪些模型中自动挑选（始终受白名单强校验保护）'
                    : 'Restrict which models the assistant may choose from'
                }
                control={
                  <SegmentedControl<AssistantModelPoolScope>
                    value={settings.assistantRouting.modelPoolScope ?? 'all_enabled_providers'}
                    onChange={(modelPoolScope) =>
                      void patchSettings({
                        assistantRouting: {
                          allowAutoModelSelection: settings.assistantRouting?.allowAutoModelSelection ?? true,
                          customModelPool: settings.assistantRouting?.customModelPool ?? [],
                          modelPoolScope,
                        },
                      })
                    }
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
                  <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>
                      {locale === 'zh-CN'
                        ? `勾选允许助手自动调度的模型（已选 ${settings.assistantRouting.customModelPool.length}）`
                        : `Select models allowed for assistant auto-routing (${settings.assistantRouting.customModelPool.length} selected)`}
                    </span>
                  </div>
                  {catalogModels.length === 0 ? (
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                      {t('settings.providers.roleModelsEmpty')}
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {catalogModels.map((opt) => {
                        const selected = settings.assistantRouting.customModelPool.includes(opt.value);
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => {
                              const cur = settings.assistantRouting.customModelPool;
                              const next = selected
                                ? cur.filter((x) => x !== opt.value)
                                : [...cur, opt.value];
                              void patchSettings({
                                assistantRouting: {
                                  ...settings.assistantRouting,
                                  customModelPool: next,
                                },
                              });
                            }}
                            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                              selected
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                            }`}
                          >
                            {selected && <Check className="h-3 w-3 text-[var(--accent)]" />}
                            <span>{opt.label}</span>
                            <span className="text-[9.5px] opacity-65">{opt.providerName}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </>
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
        <div className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2">
          {presets.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => startFromPreset(preset)}
              className="flex cursor-pointer flex-col items-start rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-3 text-left transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-[13px] font-medium text-[var(--text-primary)]">
                  {preset.name}
                </span>
                <span className="rounded bg-[var(--bg-input)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                  {preset.primaryProtocol}
                </span>
              </div>
              <span className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                {locale === 'zh-CN' ? preset.noteZh || preset.note : preset.note}
              </span>
            </button>
          ))}
        </div>
      </Dialog>

      <ConfirmDialog
        open={Boolean(confirmDelete)}
        title={t('settings.providers.deleteTitle', { name: confirmDelete?.name ?? '' })}
        description={t('settings.providers.deleteDesc')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) void deleteProvider(confirmDelete.id);
        }}
      />
    </div>
  );
}
