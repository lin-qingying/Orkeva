import { Dialog } from '../../components/ui/Dialog';
import { ReadFeedback } from '../../components/ui/ReadFeedback';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { useScopedRead } from '../../components/ui/scoped-read-resource';
import { apiClient } from '../../services/api-client';
import { readProjectFileContent } from '../../services/project-file-content';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';

type FileSelection = NonNullable<ReturnType<typeof useLayoutStore.getState>['filePreview']>;
const ownsSelection = (opening: FileSelection) => useLayoutStore.getState().filePreview === opening;
const readContent = async (opening: FileSelection) =>
  readProjectFileContent(await apiClient.getProjectFileContent(opening.projectId, opening.path), opening.path);

export function FilePreviewModal() {
  const { t } = useI18n();
  const filePreview = useLayoutStore((s) => s.filePreview);
  const read = useScopedRead(filePreview?.content === undefined ? filePreview : null, readContent, ownsSelection);

  if (!filePreview) return null;
  // Inline attachments are already authoritative and do not make a GET.
  const content = filePreview.content ?? (read.phase === 'ready' ? read.value : undefined);
  const ready = content !== undefined;
  const error = read.phase === 'error';
  const title = filePreview.path || t('project.filePreview');
  return (
    <Dialog open onClose={() => {
      if (ownsSelection(filePreview)) useLayoutStore.getState().setFilePreview(null);
    }} title={title} maxWidthClass="max-w-[740px]">
      <ScrollableReadingRegion label={t('project.filePreviewContent', { file: title })} enabled={ready}
        resetKey={filePreview} className="max-h-[min(70dvh,calc(100dvh-6rem))] bg-[var(--bg-input)] p-4">
        {!ready ? (
          <ReadFeedback error={error} retrying={read.retrying} comfortable retryVariant="secondary"
            message={error ? t('project.filePreviewFailed') + (read.message ? ': ' + read.message : '') : t('project.filePreviewLoading')}
            retryLabel={t('project.filePreviewRetry')} onRetry={read.retry}
            className="flex min-w-0 flex-col items-center gap-2 py-10 text-center text-ui-12px text-[var(--text-secondary)]" />
        ) : (
          <pre className="font-mono text-ui-11-5px leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]">
            {content === '' ? t('project.filePreviewEmpty') : content}
          </pre>
        )}
      </ScrollableReadingRegion>
    </Dialog>
  );
}
