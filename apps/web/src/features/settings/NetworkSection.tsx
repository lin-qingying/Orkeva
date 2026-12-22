import { useState } from 'react';
import type { AppSettings, NetworkProbeResult, ProxyMode } from '@orkeva/shared';
import { CheckCircle2, Globe, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { useFieldControlLabels } from '../../components/ui/field-control-labels';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { createNetworkFieldDraft, integerNetworkField, textNetworkField, type NetworkFieldDraft } from './network-field-draft';

type NetworkSettings = AppSettings['network'];
type DraftKey = 'proxyUrl' | 'noProxy' | 'defaultTimeoutMs' | 'maxRetries';

function useNetworkField<K extends DraftKey>(key: K, value: NetworkSettings[K], format: {
  parse: (draft: string, authority: NetworkSettings[K]) => NetworkSettings[K];
  format: (value: NetworkSettings[K]) => string;
}) {
  const [draft, setDraft] = useState<NetworkFieldDraft | null>(null);
  const [controller] = useState(() => createNetworkFieldDraft({
    ...format,
    readAuthority: () => useSettingsStore.getState().settings?.network[key] ?? value,
    save: next => useSettingsStore.getState().patchSettings({ network: { [key]: next } }),
    onDraft: setDraft,
  }));

  return {
    text: draft?.text ?? format.format(value),
    pending: draft?.phase === 'saving',
    failed: draft?.phase === 'failed',
    ...controller,
  };
}

function NetworkDraftInput({ id, label, field, placeholder, min, max }: {
  id: string; label: string; field: ReturnType<typeof useNetworkField>; placeholder?: string; min?: number; max?: number;
}) {
  const { t } = useI18n();
  const { describedBy } = useFieldControlLabels();
  const failureId = id + '-save-failed';
  return <>
    <Input id={id} mono
      type={min === undefined ? 'text' : 'number'} min={min} max={max}
      value={field.text} placeholder={placeholder}
      aria-busy={field.pending || undefined}
      aria-describedby={field.failed ? [describedBy, failureId].filter(Boolean).join(' ') : describedBy}
      onChange={event => field.change(event.currentTarget.value)}
      onBlur={() => void field.commit()}
      onCommit={event => {
        void field.commit('explicit');
        event.currentTarget.blur();
      }}
    />
    {field.failed && <div id={failureId} role="alert" className="mt-1 text-[11px] text-rose-600 dark:text-rose-300">
      {t('settings.network.fieldSaveFailed', { field: label })}
    </div>}
  </>;
}

export function NetworkSection() {
  const { t } = useI18n();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [probeTarget, setProbeTarget] = useState('https://api.openai.com');
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<NetworkProbeResult | null>(null);
  const proxyUrl = useNetworkField('proxyUrl', settings?.network.proxyUrl ?? '', textNetworkField);
  const noProxy = useNetworkField('noProxy', settings?.network.noProxy ?? '', textNetworkField);
  const timeout = useNetworkField('defaultTimeoutMs', settings?.network.defaultTimeoutMs ?? 60000, integerNetworkField(5000, 300000));
  const retries = useNetworkField('maxRetries', settings?.network.maxRetries ?? 1, integerNetworkField(0, 5));

  if (!settings) return null;
  const net = settings.network;

  const patchNet = (next: Partial<typeof net>) =>
    void patchSettings({ network: next });

  const handleProbe = async () => {
    setProbing(true);
    try {
      const effectiveNet = {
        ...net,
        proxyUrl: proxyUrl.text.trim(),
        noProxy: noProxy.text.trim(),
      };
      const { result } = await apiClient.testNetwork({
        targetUrl: probeTarget.trim() || 'https://api.openai.com',
        network: effectiveNet,
      });
      setProbeResult(result);
    } catch {
      setProbeResult({
        ok: false,
        targetUrl: '',
        effectiveProxy: null,
        latencyMs: 0,
        message: 'Probe failed',
      });
    } finally {
      setProbing(false);
    }
  };

  return (
    <div className="space-y-5">
      <SectionCard title={t('settings.network.proxyCard')}>
        <FieldRow
          label={t('settings.network.proxyMode')}
          description={t('settings.network.proxyModeDesc')}
          control={
            <SegmentedControl<ProxyMode>
              value={net.proxyMode}
              onChange={(proxyMode) => patchNet({ proxyMode })}
              options={[
                { value: 'system', label: t('settings.network.modeSystem') },
                { value: 'manual', label: t('settings.network.modeManual') },
                { value: 'direct', label: t('settings.network.modeDirect') },
              ]}
            />
          }
        />

        {net.proxyMode === 'manual' && (
          <FieldRow layout="stacked" className="px-4 py-3"
            label={t('settings.network.proxyUrl')}
            description={t('settings.network.proxyUrlDesc')}
            control={id => <NetworkDraftInput id={id} label={t('settings.network.proxyUrl')}
              field={proxyUrl} placeholder="http://127.0.0.1:7890" />}
          />
        )}

        <FieldRow layout="stacked" className="px-4 py-3"
          label={t('settings.network.noProxy')}
          description={t('settings.network.noProxyDesc')}
          control={id => <NetworkDraftInput id={id} label={t('settings.network.noProxy')}
            field={noProxy} placeholder="localhost,127.0.0.1,::1" />}
        />
      </SectionCard>

      <SectionCard title={t('settings.network.connectionCard')}>
        <FieldRow
          label={t('settings.network.timeout')}
          description={t('settings.network.timeoutDesc')}
          control={id => (
            <div className="w-28">
              <NetworkDraftInput id={id} label={t('settings.network.timeout')} field={timeout} min={5000} max={300000} />
            </div>
          )}
        />

        <FieldRow
          label={t('settings.network.retries')}
          description={t('settings.network.retriesDesc')}
          control={id => (
            <div className="w-20">
              <NetworkDraftInput id={id} label={t('settings.network.retries')} field={retries} min={0} max={5} />
            </div>
          )}
        />

        <FieldRow
          label={t('settings.network.tlsSkip')}
          description={t('settings.network.tlsSkipDesc')}
          control={
            <Switch
              checked={net.tlsSkipVerify}
              onChange={(tlsSkipVerify) => patchNet({ tlsSkipVerify })}
            />
          }
        />
      </SectionCard>

      <SectionCard title={t('settings.network.probeCard')}>
        <div className="space-y-3 p-4">
          <div className="flex gap-2">
            <div className="flex-1">
              <Input
                mono
                value={probeTarget}
                onChange={(e) => setProbeTarget(e.target.value)}
                placeholder={t('settings.network.probePlaceholder')}
              />
            </div>
            <Button variant="secondary" size="sm" disabled={probing} onClick={() => void handleProbe()}>
              {probing ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Globe className="h-3.5 w-3.5" />
              )}
              <span>{probing ? t('settings.network.probing') : t('settings.network.probeBtn')}</span>
            </Button>
          </div>

          {probeResult && (
            <div
              className={`rounded-lg border px-3 py-2 text-[11.5px] ${
                probeResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {probeResult.ok ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <XCircle className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="truncate font-mono">{probeResult.message}</span>
                </div>
                <span className="tabular-nums shrink-0 font-mono text-[10.5px]">
                  {probeResult.latencyMs}ms
                </span>
              </div>
              <div className="mt-1 font-mono text-[10.5px] opacity-80">
                {probeResult.effectiveProxy
                  ? t('settings.network.viaProxy', { proxy: probeResult.effectiveProxy })
                  : t('settings.network.directConn')}
              </div>
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
