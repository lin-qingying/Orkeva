import { useEffect, useState } from 'react';
import { Dialog } from '../../components/ui/Dialog';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { apiClient } from '../../services/api-client';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';

type FileSelection = NonNullable<ReturnType<typeof useLayoutStore.getState>['filePreview']>;
type FileRead =
  | { owner: FileSelection; kind: 'ready'; content: string }
  | { owner: FileSelection; kind: 'error'; message?: string };

export function FilePreviewModal() {
  const { t } = useI18n();
  const filePreview = useLayoutStore((s) => s.filePreview);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);
  const [read, setRead] = useState<FileRead | null>(null);

  useEffect(() => {
    if (!filePreview || filePreview.content !== undefined) return;
    let cancelled = false;
    void apiClient.getProjectFileContent(filePreview.projectId, filePreview.path)
      .then(res => {
        if (!cancelled) setRead({ owner: filePreview, kind: 'ready', content: res.content });
      })
      .catch(err => {
        if (!cancelled) setRead({ owner: filePreview, kind: 'error', message: err instanceof Error ? err.message : undefined });
      });
    return () => { cancelled = true; };
  }, [filePreview]);

  if (!filePreview) return null;
  // Do not display or focus the previous document while a new opening loads.
  // Inline attachments are already authoritative and need no separate effect.
  const current: FileRead | undefined = filePreview.content !== undefined
    ? { owner: filePreview, kind: 'ready', content: filePreview.content }
    : read?.owner === filePreview ? read : undefined;
  const title = filePreview.path || t('project.filePreview');
  return (
    <Dialog open onClose={() => setFilePreview(null)} title={title} maxWidthClass="max-w-[740px]">
      <ScrollableReadingRegion label={t('project.filePreviewContent', { file: title })} enabled={current?.kind === 'ready'}
        resetKey={filePreview} className="max-h-[min(70dvh,calc(100dvh-6rem))] bg-[var(--bg-input)] p-4">
        {!current ? (
          <div role="status" className="py-12 text-center text-[12px] text-[var(--text-muted)]">
            {t('project.filePreviewLoading')}
          </div>
        ) : current.kind === 'error' ? (
          <div role="alert" className="py-10 text-center text-[12.5px] text-rose-500">{current.message || t('project.filePreviewFailed')}</div>
        ) : (
          <pre className="font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]">
            {current.content || t('project.filePreviewEmpty')}
          </pre>
        )}
      </ScrollableReadingRegion>
    </Dialog>
  );
}
