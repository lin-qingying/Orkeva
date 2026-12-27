import type { ChatAttachment, Project, TaskSummary } from '@orkeva/shared';
import type { FilePreviewSelection } from '../../stores/layoutStore';

export function attachmentTextNotice(att: ChatAttachment, zh: boolean) {
  const src = att.source;
  if (src?.kind === 'browser-file') return zh ? '仅保留文件信息，无法预览，不会提供给模型。' : 'File details only; no preview or model context.';
  if (src?.kind !== 'browser-text') return null;
  if (src.previewTruncated) return zh ? '预览最多 16,000 个字符；模型上下文最多 8,000 个字符。' : 'Preview limited to 16,000 characters; model context to 8,000.';
  return src.contextTruncated ? (zh ? '模型上下文最多 8,000 个字符。' : 'Model context limited to 8,000 characters.') : null;
}

export function historyFilePreview(att: ChatAttachment, project: Project | null, task: TaskSummary | null,
  message: { id: string; taskId: string }, index: number): FilePreviewSelection | null {
  if (att.kind !== 'file' || !task || task.id !== message.taskId) return null;
  if (att.source?.kind === 'project-file') {
    if (!project || project.id !== task.projectId || project.id !== att.source.projectId ||
        project.createdAt !== att.source.projectCreatedAt) return null;
    return { projectId: project.id, projectCreatedAt: project.createdAt, path: att.value,
      history: { taskId: task.id, expectedTaskCreatedAt: task.createdAt, messageId: message.id, index } };
  }
  return att.content !== undefined ? { projectId: '', path: att.label, content: att.content } : null;
}
