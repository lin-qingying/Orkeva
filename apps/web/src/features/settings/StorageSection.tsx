import { useEffect, useState } from 'react';
import type { DiskStorageOverview, StorageCategoryId } from '@orkeva/shared';
import { FolderOpen, HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { apiClient } from '../../services/api-client';
import { useSettingsStore } from '../../stores/settingsStore';
import { formatBytes, useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

const CATEGORY_COLOR: Record<StorageCategoryId, string> = {
  tasks_data: '#6e7ff3',
  cache: '#38bdf8',
  checkpoints: '#a78bfa',
  logs: '#f5b942',
  config: '#34d399',
};

export function StorageSection() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const resetSettings = useSettingsStore((s) => s.resetSettings);

  const [overview, setOverview] = useState<DiskStorageOverview | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cleaningId, setCleaningId] = useState<StorageCategoryId | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const scan = async () => {
    setScanning(true);
    try {
      const { storage } = await apiClient.getStorageOverview();
      setOverview(storage);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to scan storage', { kind: 'error' });
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void scan();
  }, []);

  const catTitle = (id: StorageCategoryId) => t(`settings.storage.cat.${id}.title`);
  const catDesc = (id: StorageCategoryId) => t(`settings.storage.cat.${id}.desc`);

  const handleClean = async (id: 'cache' | 'logs') => {
    setCleaningId(id);
    try {
      const res = await apiClient.cleanStorageCategory(id);
      setOverview(res.overview);
      notify(
        t('settings.storage.cleaned', { name: catTitle(id), size: formatBytes(res.freedBytes) }),
        { kind: 'success' },
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Cleanup failed', { kind: 'error' });
    } finally {
      setCleaningId(null);
    }
  };

  const totalBytes = overview?.totalBytes ?? 0;

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <HardDrive className="h-5 w-5" strokeWidth={1.6} />
            </span>
            <div>
              <div className="text-[12px] text-[var(--text-muted)]">
                {t('settings.storage.totalUsed')}
              </div>
              <div className="tabular-nums mt-0.5 font-mono text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
                {formatBytes(totalBytes)}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" disabled={scanning} onClick={() => void scan()}>
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{t('settings.storage.rescan')}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() =>
                void apiClient
                  .openStorageFolder()
                  .catch((err) =>
                    notify(err instanceof Error ? err.message : 'Failed to open folder', {
                      kind: 'error',
                    }),
                  )
              }
            >
              <FolderOpen className="h-3.5 w-3.5" />
              <span>{t('settings.storage.openFolder')}</span>
            </Button>
          </div>
        </div>

        <div className="mt-5">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-input)]">
            {(overview?.categories ?? []).map((cat) => {
              const pct = totalBytes > 0 ? (cat.bytes / totalBytes) * 100 : 0;
              if (pct <= 0) return null;
              return (
                <div
                  key={cat.id}
                  style={{ width: `${Math.max(2, pct)}%`, backgroundColor: CATEGORY_COLOR[cat.id] }}
                  className="h-full transition-all duration-300"
                />
              );
            })}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-[var(--text-secondary)]">
            {(overview?.categories ?? []).map((cat) => (
              <span key={cat.id} className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: CATEGORY_COLOR[cat.id] }}
                />
                <span>{catTitle(cat.id)}</span>
                <span className="tabular-nums font-mono text-[var(--text-muted)]">
                  {formatBytes(cat.bytes)}
                </span>
              </span>
            ))}
          </div>
        </div>

        {overview && (
          <div className="mt-4 border-t border-[var(--border-subtle)] pt-3 font-mono text-[11px] text-[var(--text-muted)]">
            {t('settings.storage.location', { path: overview.rootPath })}
          </div>
        )}
      </div>

      <SectionCard title={t('settings.storage.breakdown')}>
        {(overview?.categories ?? []).map((cat) => {
          // Older servers advertised checkpoints as cleanable. Never offer that action.
          const cleanupId = cat.id === 'cache' || cat.id === 'logs' ? cat.id : null;
          const isCleaning = cleaningId === cat.id;
          return (
            <div key={cat.id} className="flex items-center justify-between gap-4 px-4 py-3.5">
              <div className="flex min-w-0 items-start gap-3">
                <span
                  className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: CATEGORY_COLOR[cat.id] }}
                />
                <div className="min-w-0">
                  <div className="text-[13px] font-medium text-[var(--text-primary)]">
                    {catTitle(cat.id)}
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                    {catDesc(cat.id)}
                  </div>
                  <div className="tabular-nums mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                    {t('settings.storage.fileCount', { count: cat.fileCount })}
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-3">
                <span className="tabular-nums font-mono text-[12.5px] font-medium text-[var(--text-primary)]">
                  {formatBytes(cat.bytes)}
                </span>
                {cat.cleanable && cleanupId && (
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={cleaningId !== null || cat.bytes === 0}
                    onClick={() => void handleClean(cleanupId)}
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>
                      {isCleaning ? t('settings.storage.cleaning') : t('settings.storage.clean')}
                    </span>
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </SectionCard>

      <SectionCard>
        <FieldRow
          label={t('settings.storage.resetPrefs')}
          description={t('settings.storage.resetPrefsDesc')}
          control={
            <Button variant="danger" size="xs" onClick={() => setConfirmReset(true)}>
              {t('settings.storage.resetBtn')}
            </Button>
          }
        />
      </SectionCard>

      <ConfirmDialog
        open={confirmReset}
        title={t('settings.storage.resetPrefs')}
        description={t('settings.storage.resetPrefsDesc')}
        confirmLabel={t('common.reset')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setConfirmReset(false)}
        onConfirm={() => {
          void resetSettings()
            .then(() => notify(t('settings.saved'), { kind: 'info' }))
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Reset failed', { kind: 'error' }),
            );
        }}
      />
    </div>
  );
}
