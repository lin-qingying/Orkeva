import { useEffect, useState } from 'react';
import type { NetworkProbeResult, ProxyMode } from '@orkeva/shared';
import { CheckCircle2, Globe, RefreshCw, XCircle } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { Switch } from '../../components/ui/Switch';
import { apiClient } from '../../services/api-client';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';

export function NetworkSection() {
  const { t } = useI18n();
  const settings = useSettingsStore((s) => s.settings);
  const patchSettings = useSettingsStore((s) => s.patchSettings);

  const [probeTarget, setProbeTarget] = useState('https://api.openai.com');
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] = useState<NetworkProbeResult | null>(null);
  const [proxyUrlDraft, setProxyUrlDraft] = useState(settings?.network.proxyUrl ?? '');
  const [noProxyDraft, setNoProxyDraft] = useState(settings?.network.noProxy ?? '');
  const [timeoutDraft, setTimeoutDraft] = useState(String(settings?.network.defaultTimeoutMs ?? 60000));
  const [retriesDraft, setRetriesDraft] = useState(String(settings?.network.maxRetries ?? 1));

  useEffect(() => {
    if (!settings) return;
    setProxyUrlDraft(settings.network.proxyUrl);
    setNoProxyDraft(settings.network.noProxy);
    setTimeoutDraft(String(settings.network.defaultTimeoutMs));
    setRetriesDraft(String(settings.network.maxRetries));
  }, [
    settings?.network.proxyUrl,
    settings?.network.noProxy,
    settings?.network.defaultTimeoutMs,
    settings?.network.maxRetries,
  ]);

  if (!settings) return null;
  const net = settings.network;

  const patchNet = (next: Partial<typeof net>) =>
    void patchSettings({ network: { ...net, ...next } });

  const commitProxyUrl = () => {
    const trimmed = proxyUrlDraft.trim();
    if (trimmed !== net.proxyUrl) patchNet({ proxyUrl: trimmed });
  };

  const commitNoProxy = () => {
    const trimmed = noProxyDraft.trim();
    if (trimmed !== net.noProxy) patchNet({ noProxy: trimmed });
  };

  const commitTimeout = () => {
    const parsed = Number(timeoutDraft);
    const next = Number.isFinite(parsed) ? Math.max(5000, Math.min(300000, Math.round(parsed))) : net.defaultTimeoutMs;
    setTimeoutDraft(String(next));
    if (next !== net.defaultTimeoutMs) patchNet({ defaultTimeoutMs: next });
  };

  const commitRetries = () => {
    const parsed = Number(retriesDraft);
    const next = Number.isFinite(parsed) ? Math.max(0, Math.min(5, Math.round(parsed))) : net.maxRetries;
    setRetriesDraft(String(next));
    if (next !== net.maxRetries) patchNet({ maxRetries: next });
  };

  const handleProbe = async () => {
    setProbing(true);
    try {
      const effectiveNet = {
        ...net,
        proxyUrl: proxyUrlDraft.trim(),
        noProxy: noProxyDraft.trim(),
      };
      const { result } = await apiClient.testNetwork({
        targetUrl: probeTarget.trim() || 'https://api.openai.com',
        network: effectiveNet,
      });
      setProbeResult(result);
    } catch (err) {
      setProbeResult({
        ok: false,
        targetUrl: probeTarget,
        effectiveProxy: null,
        latencyMs: 0,
        message: err instanceof Error ? err.message : 'Probe failed',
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
          <div className="space-y-1.5 px-4 py-3">
            <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
              {t('settings.network.proxyUrl')}
            </div>
            <div className="text-[11.5px] text-[var(--text-muted)]">
              {t('settings.network.proxyUrlDesc')}
            </div>
            <Input
              mono
              value={proxyUrlDraft}
              onChange={(e) => setProxyUrlDraft(e.target.value)}
              onBlur={commitProxyUrl}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
              }}
              placeholder="http://127.0.0.1:7890"
            />
          </div>
        )}

        <div className="space-y-1.5 px-4 py-3">
          <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
            {t('settings.network.noProxy')}
          </div>
          <div className="text-[11.5px] text-[var(--text-muted)]">
            {t('settings.network.noProxyDesc')}
          </div>
          <Input
            mono
            value={noProxyDraft}
            onChange={(e) => setNoProxyDraft(e.target.value)}
            onBlur={commitNoProxy}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
            placeholder="localhost,127.0.0.1,::1"
          />
        </div>
      </SectionCard>

      <SectionCard title={t('settings.network.connectionCard')}>
        <FieldRow
          label={t('settings.network.timeout')}
          description={t('settings.network.timeoutDesc')}
          control={
            <div className="w-28">
              <Input
                mono
                type="number"
                min={5000}
                max={300000}
                value={timeoutDraft}
                onChange={(e) => setTimeoutDraft(e.target.value)}
                onBlur={commitTimeout}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
              />
            </div>
          }
        />

        <FieldRow
          label={t('settings.network.retries')}
          description={t('settings.network.retriesDesc')}
          control={
            <div className="w-20">
              <Input
                mono
                type="number"
                min={0}
                max={5}
                value={retriesDraft}
                onChange={(e) => setRetriesDraft(e.target.value)}
                onBlur={commitRetries}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                }}
              />
            </div>
          }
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
