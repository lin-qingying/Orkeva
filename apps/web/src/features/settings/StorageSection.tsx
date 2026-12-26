import { ActionButton } from '../../components/ui/ActionButton';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createActionLeases } from '../../components/ui/action-leases';
import type { DiskStorageOverview, StorageCategoryId } from '@orkeva/shared';
import { FolderOpen, HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import { FullPathText } from '../../components/ui/FullPathText';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { FieldRow, SectionCard } from '../../components/ui/SectionCard';
import { apiClient } from '../../services/api-client';
import type { DisposableStorageCategory, StorageCleanupReceipt } from '../../services/storage-snapshot';
import { createOwnedSnapshotResource } from './owned-snapshot-resource';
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

const storage = createOwnedSnapshotResource<DiskStorageOverview, DisposableStorageCategory, StorageCleanupReceipt>({
  read: apiClient.getStorageOverview,
  mutate: apiClient.cleanStorageCategory,
  snapshotFromReceipt: receipt => receipt.overview,
});
const folderLeases = createActionLeases();
const folderLeaseKey = 'storage:open-data-folder';

export function StorageSection() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const resetSettings = useSettingsStore((s) => s.resetSettings);

  const resource = useSyncExternalStore(storage.subscribe, storage.getSnapshot, storage.getSnapshot);
  const overview = resource.snapshot;
  const cleaningId = resource.pending;
  const scanning = resource.phase === 'loading' && cleaningId === null;
  const failed = resource.phase === 'error';
  const openingFolder = useSyncExternalStore(folderLeases.subscribe, () => folderLeases.busy(folderLeaseKey), () => false);
  const [openFailed, setOpenFailed] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const visit = useRef<symbol | null>(null);

  useEffect(() => {
    visit.current = Symbol('storage view');
    const retire = storage.mount();
    return () => {
      visit.current = null;
      retire();
    };
  }, []);

  const catTitle = (id: StorageCategoryId) => t(`settings.storage.cat.${id}.title`);
  const catDesc = (id: StorageCategoryId) => t(`settings.storage.cat.${id}.desc`);

  const scan = () => {
    const current = storage.getSnapshot();
    if (current.pending !== null || current.phase === 'loading') return;
    void storage.read();
  };

  const handleClean = async (id: DisposableStorageCategory) => {
    const current = storage.getSnapshot();
    const category = current.snapshot?.categories.find(cat => cat.id === id);
    // A missing/uncertain receipt is not permission to blindly repeat a cleanup.
    if (!visit.current || current.pending !== null || current.phase === 'error' || !category?.cleanable || !category.bytes) return;
    const owner = visit.current;
    const result = await storage.mutate(id);
    if (!result || visit.current !== owner) return;
    notify(t('settings.storage.cleaned', { name: catTitle(id), size: formatBytes(result.freedBytes) }), { kind: 'success' });
  };

  const openFolder = async () => {
    const owner = visit.current;
    if (!owner) return;
    const release = folderLeases.begin(folderLeaseKey);
    if (!release) return;
    setOpenFailed(false);
    try {
      await apiClient.openStorageFolder();
    } catch {
      if (visit.current === owner) setOpenFailed(true);
    } finally {
      release();
    }
  };

  return (
    <div className="min-w-0 space-y-5">
      <div role="region" aria-label={t('settings.storage.totalUsed')} className="min-w-0 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 max-w-full items-center gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
              <HardDrive className="h-5 w-5" strokeWidth={1.6} />
            </span>
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <div className="text-ui-12px text-[var(--text-muted)]">
                {t('settings.storage.totalUsed')}
              </div>
              <div className="tabular-nums mt-0.5 font-mono text-ui-20px font-semibold tracking-tight text-[var(--text-primary)]">
                {overview ? formatBytes(overview.totalBytes) : t('settings.storage.unknown')}
              </div>
            </div>
          </div>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <ActionButton label={failed ? t('settings.storage.retryScan') : t('settings.storage.rescan')}
              icon={<RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />} variant="secondary" size="sm" touchTarget="comfortable"
              aria-disabled={scanning || cleaningId !== null} className="aria-disabled:opacity-40 aria-disabled:cursor-default"
              onClick={scan} />
            <ActionButton label={t('settings.storage.openFolder')} icon={<FolderOpen className="h-3.5 w-3.5" />}
              variant="secondary" size="sm" touchTarget="comfortable" aria-disabled={openingFolder}
              className="aria-disabled:opacity-40 aria-disabled:cursor-default" onClick={() => void openFolder()} />
          </div>
        </div>

        {scanning && <p role="status" className="mt-3 text-xs text-[var(--text-muted)]">
          {t(overview ? 'settings.storage.refreshing' : 'settings.storage.loading')}
        </p>}
        {cleaningId && <p role="status" className="mt-3 text-xs text-[var(--text-muted)]">
          {t('settings.storage.cleaningTarget', { name: catTitle(cleaningId) })}
        </p>}
        {failed && <p role="alert" className="mt-3 text-xs text-rose-600 dark:text-rose-400">
          {resource.failure === 'read'
            ? t('settings.storage.scanFailed')
            : t('settings.storage.cleanupFailed', { name: catTitle(resource.failure!) })}
          {overview && <> {t('settings.storage.confirmedOnly')}</>}
        </p>}
        {openingFolder && <p role="status" className="mt-3 text-xs text-[var(--text-muted)]">{t('settings.storage.openingFolder')}</p>}
        {openFailed && <p role="alert" className="mt-3 text-xs text-rose-600 dark:text-rose-400">{t('settings.storage.openFailed')}</p>}

        {overview && <div className="mt-5">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-input)]">
            {overview.categories.map((cat) => {
              const pct = overview.totalBytes > 0 ? (cat.bytes / overview.totalBytes) * 100 : 0;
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

          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-ui-11px text-[var(--text-secondary)]">
            {overview.categories.map((cat) => (
              <span key={cat.id} className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 [overflow-wrap:anywhere]">
                <span
                  className="h-2 w-2 shrink-0 rounded-full"
                  style={{ backgroundColor: CATEGORY_COLOR[cat.id] }}
                />
                <span>{catTitle(cat.id)}</span>
                <span className="tabular-nums font-mono text-[var(--text-muted)]">
                  {formatBytes(cat.bytes)}
                </span>
              </span>
            ))}
          </div>
        </div>}

        {overview && (
          <div className="mt-4 min-w-0 border-t border-[var(--border-subtle)] pt-3 font-mono text-ui-11px text-[var(--text-muted)]">
            <span className="whitespace-nowrap">{t('settings.storage.location', { path: '' })}</span><FullPathText path={overview.rootPath} />
          </div>
        )}
      </div>

      {overview && <SectionCard title={t('settings.storage.breakdown')}>
        {(overview?.categories ?? []).map((cat) => {
          // Older servers advertised checkpoints as cleanable. Never offer that action.
          const cleanupId = cat.id === 'cache' || cat.id === 'logs' ? cat.id : null;
          const isCleaning = cleaningId === cat.id;
          return (
            <div key={cat.id} role="group" aria-label={catTitle(cat.id)} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5">
              <div className="flex min-w-0 max-w-full items-start gap-3">
                <span
                  className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: CATEGORY_COLOR[cat.id] }}
                />
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <div className="text-ui-13px font-medium text-[var(--text-primary)]">
                    {catTitle(cat.id)}
                  </div>
                  <div className="mt-0.5 text-ui-11-5px text-[var(--text-muted)]">
                    {catDesc(cat.id)}
                  </div>
                  <div className="tabular-nums mt-0.5 font-mono text-ui-10-5px text-[var(--text-muted)]">
                    {t('settings.storage.fileCount', { count: cat.fileCount })}
                  </div>
                </div>
              </div>

              <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-3">
                <span className="min-w-0 [overflow-wrap:anywhere] tabular-nums font-mono text-ui-12-5px font-medium text-[var(--text-primary)]">
                  {formatBytes(cat.bytes)}
                </span>
                {cat.cleanable && cleanupId && (
                  <ActionButton label={t('settings.storage.cleanTarget', { name: catTitle(cat.id) })} aria-label={t('settings.storage.cleanTarget', { name: catTitle(cat.id) })}
                    icon={<Trash2 className="h-3 w-3" />} variant="secondary" size="xs" touchTarget="comfortable"
                    aria-disabled={cleaningId !== null || cat.bytes === 0 || failed} className="aria-disabled:opacity-40 aria-disabled:cursor-default"
                    onClick={() => void handleClean(cleanupId)}>{t(isCleaning ? 'settings.storage.cleaning' : 'settings.storage.clean')}</ActionButton>
                )}
              </div>
            </div>
          );
        })}
      </SectionCard>}

      <SectionCard>
        <FieldRow
          label={t('settings.storage.resetPrefs')}
          description={t('settings.storage.resetPrefsDesc')}
          control={
            <ActionButton variant="danger" size="xs" touchTarget="comfortable" label={t('settings.storage.resetBtn')} onClick={() => setConfirmReset(true)} />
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
