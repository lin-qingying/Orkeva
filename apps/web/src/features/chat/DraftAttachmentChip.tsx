import type { DraftAttachment } from './composer-draft';

import type { FilePreviewSelection as Preview } from '../../stores/layoutStore';
import { AttachmentChip } from './AttachmentChip';

/** Never reinterpret the name of a browser-granted file as a repository path. */
export function draftAttachmentPreview(attachment: DraftAttachment, projectId: string | undefined, projectCreatedAt?: number): Preview | null {
  if (attachment.kind !== 'file') return null;
  if (attachment.source?.kind === 'project-file') {
    return projectId && attachment.source.projectId === projectId && attachment.source.projectCreatedAt === projectCreatedAt
      ? { projectId, projectCreatedAt, path: attachment.value }
      : null;
  }
  return attachment.content !== undefined
    ? { projectId: projectId ?? '', path: attachment.label, content: attachment.content }
    : null;
}

export function DraftAttachmentChip({
  attachment, siblings = [attachment], index = 0, projectId, projectCreatedAt, isZh = false, removeLabel, onPreview, onRemove,
}: {
  attachment: DraftAttachment;
  siblings?: readonly DraftAttachment[];
  index?: number;
  projectId?: string;
  projectCreatedAt?: number;
  isZh?: boolean;
  removeLabel: string;
  onPreview: (preview: Preview) => void;
  onRemove: () => void;
}) {
  const preview = draftAttachmentPreview(attachment, projectId, projectCreatedAt);
  return <AttachmentChip attachment={attachment} siblings={siblings} index={index} isZh={isZh}
    preview={preview} onPreview={onPreview} remove={{label: removeLabel, run: onRemove}} />;
}
