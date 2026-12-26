import { ActionButton } from '../../components/ui/ActionButton';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { AppSettings, ProxyMode } from '@orkeva/shared';
import { CheckCircle2, Globe, RefreshCw, XCircle } from 'lucide-react';
import { Input } from '../../components/ui/Input';
import { NumberInput } from '../../components/ui/NumberInput';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { useFieldControlLabels } from '../../components/ui/field-control-labels';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { createNetworkFieldDraft, integerNetworkField, textNetworkField, type NetworkFieldDraft } from './network-field-draft';
import { createNetworkProbe, defaultNetworkProbeTarget, idleNetworkProbe, networkProbeInput, type NetworkProbeView } from './network-probe';

type NetworkSettings = AppSettings['network'];
type DraftKey = 'proxyUrl' | 'noProxy' | 'defaultTimeoutMs' | 'maxRetries';

function useNetworkField<K extends DraftKey>(key: K, value: NetworkSettings[K], format: {
  parse: (draft: string, badInput?: boolean) => NetworkSettings[K] | undefined;
  format: (value: NetworkSettings[K]) => string;
}, onDraftChange: RefObject<(() => void) | null>) {
  const [draft, setDraft] = useState<NetworkFieldDraft | null>(null);
  const [controller] = useState(() => createNetworkFieldDraft({
    ...format,
    readAuthority: () => useSettingsStore.getState().settings?.network[key] ?? value,
    save: next => useSettingsStore.getState().patchSettings({ network: { [key]: next } }),
    onDraft: next => {
      setDraft(next);
      onDraftChange.current?.();
    },
  }));

  return {
    text: draft?.text ?? format.format(value),
    badInput: !!(draft && 'badInput' in draft && draft.badInput),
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
  const props = {
    id, mono: true, placeholder,
    'aria-busy': field.pending || undefined,
    'aria-describedby': field.failed ? [describedBy, failureId].filter(Boolean).join(' ') : describedBy,
    onBlur: () => void field.commit(),
    onCommit: (event: React.KeyboardEvent<HTMLInputElement>) => {
      void field.commit('explicit');
      if (field.isValid()) event.currentTarget.blur();
    },
  };
  return <>
    {min === undefined || max === undefined
      ? <Input {...props} value={field.text} onChange={event => field.change(event.currentTarget.value)} />
      : <NumberInput {...props} min={min} max={max} draft={{ text: field.text, badInput: field.badInput }}
          onDraftChange={next => field.change(next.text, next.badInput)} />}
    {field.failed && <div id={failureId} role="alert" className="mt-1 text-ui-11px text-rose-600 dark:text-rose-300">
      {t('settings.network.fieldSaveFailed', { field: label })}
    </div>}
  </>;
}

export function NetworkSection() {
  const { t } = useI18n();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [probeTarget, setProbeTarget] = useState(defaultNetworkProbeTarget);
  const target = useRef(defaultNetworkProbeTarget);
  const onDraftChange = useRef<(() => void) | null>(null);
  const [probeView, setProbeView] = useState<NetworkProbeView>(idleNetworkProbe);
  const proxyUrl = useNetworkField('proxyUrl', settings?.network.proxyUrl ?? '', textNetworkField, onDraftChange);
  const noProxy = useNetworkField('noProxy', settings?.network.noProxy ?? '', textNetworkField, onDraftChange);
  const timeout = useNetworkField('defaultTimeoutMs', settings?.network.defaultTimeoutMs ?? 60000, integerNetworkField(5000, 300000), onDraftChange);
  const retries = useNetworkField('maxRetries', settings?.network.maxRetries ?? 1, integerNetworkField(0, 5), onDraftChange);
  const [probe] = useState(() => createNetworkProbe({
    read: () => {
      const active = useLayoutStore.getState();
      const network = useSettingsStore.getState().settings?.network;
      if (!network || !active.settingsOpen || active.settingsSection !== 'network' || !timeout.isValid() || !retries.isValid()) return null;
      return networkProbeInput(target.current, {
        ...network,
        proxyUrl: proxyUrl.readEffectiveValue().trim(),
        noProxy: noProxy.readEffectiveValue().trim(),
        defaultTimeoutMs: timeout.readEffectiveValue(),
        maxRetries: retries.readEffectiveValue(),
      });
    },
    execute: async payload => (await apiClient.testNetwork(payload)).result,
    onView: setProbeView,
  }));

  useLayoutEffect(() => {
    const unmount = probe.mount();
    onDraftChange.current = probe.sync;
    // Observe semantic settings and section changes synchronously so an
    // A→B→A transition cannot revive a pending request between React renders.
    const disconnectSettings = useSettingsStore.subscribe(probe.sync);
    const disconnectLayout = useLayoutStore.subscribe(probe.sync);
    return () => {
      disconnectSettings();
      disconnectLayout();
      onDraftChange.current = null;
      unmount();
    };
  }, [probe]);

  if (!settings) return null;
  const net = settings.network;
  const probing = probeView.phase === 'pending';
  const probeResult = probeView.phase === 'result' ? probeView.summary : null;

  const patchNet = (next: Partial<typeof net>) =>
    void patchSettings({ network: next });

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
            <div className="w-28 max-w-full">
              <NetworkDraftInput id={id} label={t('settings.network.timeout')} field={timeout} min={5000} max={300000} />
            </div>
          )}
        />

        <FieldRow
          label={t('settings.network.retries')}
          description={t('settings.network.retriesDesc')}
          control={id => (
            <div className="w-28 max-w-full">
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
          <FieldRow layout="stacked" label={t('settings.network.probeTarget')}
            control={id => <div className="flex gap-2">
              <div className="min-w-0 flex-1">
                <Input id={id} mono
                  value={probeTarget}
                  onChange={event => {
                    const next = event.currentTarget.value;
                    target.current = next;
                    setProbeTarget(next);
                    probe.sync();
                  }}
                  placeholder={t('settings.network.probePlaceholder')}
                />
              </div>
              <ActionButton label={t('settings.network.probeBtn')} icon={probing ? (
                  <RefreshCw aria-hidden="true" className="h-3.5 w-3.5 motion-safe:animate-spin" />
                ) : (
                  <Globe aria-hidden="true" className="h-3.5 w-3.5" />
                )} type="button" variant="secondary" size="sm"
                aria-label={t('settings.network.probeBtn')}
                aria-disabled={probing || undefined} aria-busy={probing || undefined}
                disabled={!timeout.isValid() || !retries.isValid()}
                onClick={() => void probe.run()}>

                <span>{probing ? t('settings.network.probing') : t('settings.network.probeBtn')}</span>
              </ActionButton>
            </div>}
          />
          {probeResult && (
            <div role={probeResult.ok ? 'status' : 'alert'}
              className={`rounded-lg border px-3 py-2 text-ui-11-5px ${
                probeResult.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-300'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {probeResult.ok ? (
                    <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <XCircle aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  )}
                  <span className="font-medium">{probeResult.ok
                    ? probeResult.httpStatus !== undefined ? `HTTP ${probeResult.httpStatus}` : t('settings.network.probeReachable')
                    : t('settings.network.probeFailed')}</span>
                </div>
                {probeResult.latencyMs !== undefined && <span className="tabular-nums shrink-0 font-mono text-ui-10-5px">
                  {probeResult.latencyMs}ms
                </span>}
              </div>
              {probeResult.origin && <div className="mt-1 break-all font-mono text-ui-10-5px opacity-80">
                {t('settings.network.probeResultTarget', { target: probeResult.origin })}
              </div>}
              {probeResult.proxyOrigin !== undefined && <div className="mt-1 break-all font-mono text-ui-10-5px opacity-80">
                {probeResult.proxyOrigin === null
                  ? t('settings.network.directConn')
                  : t('settings.network.viaProxy', { proxy: probeResult.proxyOrigin })}
              </div>}
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  );
}
