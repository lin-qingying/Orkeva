import { useLayoutEffect } from 'react';
import { useGraphStore } from '../../stores/graphStore';
import { captureActiveProjectScope } from '../../stores/active-task-project';
import { Dialog } from '../../components/ui/Dialog';
import { ReadFeedback } from '../../components/ui/ReadFeedback';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { useScopedRead } from '../../components/ui/scoped-read-resource';
import { apiClient } from '../../services/api-client';
import { readProjectFilePreview } from '../../services/project-file-content';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';

type FileSelection = NonNullable<ReturnType<typeof useLayoutStore.getState>['filePreview']>;
function ownsVisibleMessage(opening: FileSelection, state: ReturnType<typeof useGraphStore.getState>) {
  if (!opening.history) return true;
  const ref = opening.history;
  const scope = captureActiveProjectScope(state);
  const att = state.messages.find(m => m.id === ref.messageId && m.role === 'user' && m.taskId === ref.taskId)?.attachments[ref.index];
  return scope?.taskId === ref.taskId && scope.taskCreatedAt === ref.expectedTaskCreatedAt &&
    scope.project.id === opening.projectId && scope.project.createdAt === opening.projectCreatedAt &&
    att?.source?.kind === 'project-file' && att.source.projectId === scope.project.id &&
    att.source.projectCreatedAt === scope.project.createdAt && att.value === opening.path;
}
const ownsSelection = (opening: FileSelection) => useLayoutStore.getState().filePreview === opening &&
  ownsVisibleMessage(opening, useGraphStore.getState());
const readContent = async (opening: FileSelection) =>
  readProjectFilePreview(opening.history ? await apiClient.getChatAttachmentPreview(opening.history)
    : await apiClient.getProjectFileContent(opening.projectId, opening.path, opening.projectCreatedAt), opening.path);

export function FilePreviewModal() {
  const { t } = useI18n();
  const filePreview = useLayoutStore((s) => s.filePreview);
  const visible = useGraphStore(state => !filePreview || ownsVisibleMessage(filePreview, state));
  useLayoutEffect(() => {
    if (!visible && filePreview && useLayoutStore.getState().filePreview === filePreview)
      useLayoutStore.getState().setFilePreview(null);
  }, [filePreview, visible]);
  const read = useScopedRead(visible && filePreview?.content === undefined ? filePreview : null, readContent, ownsSelection);

  if (!filePreview || !visible) return null;
  // Inline attachments are already authoritative and do not make a GET.
  const content = filePreview.content ?? (read.phase === 'ready' ? read.value.content : undefined);
  const partial = filePreview.content !== undefined ? filePreview.truncated === true : read.phase === 'ready' && read.value.truncated;
  const ready = content !== undefined;
  const error = read.phase === 'error';
  const title = filePreview.displayTitle || filePreview.path || t('project.filePreview');
  return (
    <Dialog open onClose={() => {
      if (ownsSelection(filePreview)) useLayoutStore.getState().setFilePreview(null);
    }} title={title} maxWidthClass="max-w-[740px]">
      {ready && partial && <p role="status" className="px-4 pt-2 text-ui-12px text-[var(--text-secondary)]">{t('project.filePreviewPartial')}</p>}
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
