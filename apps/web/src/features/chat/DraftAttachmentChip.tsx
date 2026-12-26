import { Paperclip, X } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import type { DraftAttachment } from './composer-draft';

type Preview = { projectId: string; path: string; content?: string };

/** Never reinterpret the name of a browser-granted file as a repository path. */
export function draftAttachmentPreview(attachment: DraftAttachment, projectId: string | undefined): Preview | null {
  if (attachment.kind !== 'file') return null;
  if (attachment.draftProjectId !== undefined) {
    return projectId && attachment.draftProjectId === projectId
      ? { projectId, path: attachment.value }
      : null;
  }
  return attachment.content !== undefined
    ? { projectId: projectId ?? '', path: attachment.label, content: attachment.content }
    : null;
}

export function DraftAttachmentChip({
  attachment, projectId, removeLabel, onPreview, onRemove,
}: {
  attachment: DraftAttachment;
  projectId?: string;
  removeLabel: string;
  onPreview: (preview: Preview) => void;
  onRemove: () => void;
}) {
  const preview = draftAttachmentPreview(attachment, projectId);
  const paperclip = <Paperclip className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />;
  const label = <span className="max-w-[160px] truncate">{attachment.label}</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-ui-11px text-[var(--text-secondary)]">
      {preview ? (
        <ActionButton label={attachment.label} icon={paperclip} variant="plain" touchTarget="comfortable"
          aria-haspopup="dialog" onClick={() => onPreview(preview)}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 hover:text-[var(--text-primary)]">
          {label}
        </ActionButton>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true">{paperclip}</span>{label}
        </span>
      )}
      <IconButton size="xs" touchTarget="comfortable" label={removeLabel}
        icon={<X className="size-3.5" />} onClick={onRemove} />
    </span>
  );
}
