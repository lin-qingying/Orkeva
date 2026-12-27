import type { ChatAttachment } from '@orkeva/shared';
import { Paperclip, X } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import type { FilePreviewSelection } from '../../stores/layoutStore';
import { attachmentTextNotice, duplicateFileBadge } from './attachment-display';

/** One owner for visible names, tooltips, accessible actions and preview identity
 * in the draft and saved message. A source badge is only needed for a collision. */
export function AttachmentChip({ attachment, siblings, index, isZh, preview, onPreview, remove }: {
  attachment: ChatAttachment; siblings: readonly ChatAttachment[]; index: number; isZh: boolean;
  preview: FilePreviewSelection | null; onPreview: (opening: FilePreviewSelection) => void;
  remove?: { label: string; run: () => void };
}) {
  const badge = duplicateFileBadge(attachment, siblings, index, isZh);
  const suffix = badge ? ' · ' + badge : '';
  const name = attachment.label + suffix;
  const notice = attachmentTextNotice(attachment, isZh);
  const text = <><span className={remove ? 'min-w-0 max-w-[160px] truncate' : 'min-w-0 break-all'}>{attachment.label}</span>{badge && <span className="shrink-0 text-[var(--text-secondary)]">{' · ' + badge}</span>}</>;
  const icon = <Paperclip className={remove ? 'h-3 w-3 shrink-0 text-[var(--text-muted)]' : 'h-2.5 w-2.5'} />;
  return <span className={remove
    ? 'inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-ui-11px text-[var(--text-secondary)]'
    : 'inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-md bg-[var(--bg-panel)]/80 px-2 py-0.5 font-mono text-ui-11px text-[var(--text-secondary)]'}>
    {preview ? <ActionButton label={name} aria-label={name} icon={icon} variant="plain" touchTarget={remove ? 'comfortable' : undefined}
      aria-haspopup="dialog" onClick={() => onPreview({ ...preview,
        ...(badge ? { displayTitle:name } : {}),
        ...(attachment.source?.kind === 'browser-text' && attachment.source.previewTruncated ? {truncated:true} : {}) })}
      className="inline-flex min-w-0 max-w-full cursor-pointer flex-wrap items-center gap-1.5 hover:text-[var(--text-primary)]">{text}</ActionButton> :
      <span className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5">{remove && <span aria-hidden="true">{icon}</span>}{text}
        {!remove && attachment.kind === 'file' && !notice && (isZh ? '（来源不可用）' : ' (Source unavailable)')}</span>}
    {notice && <small className="break-words">{notice}</small>}
    {remove && <IconButton size="xs" touchTarget="comfortable" label={remove.label + suffix} icon={<X className="size-3.5" />} onClick={remove.run} />}
  </span>;
}
