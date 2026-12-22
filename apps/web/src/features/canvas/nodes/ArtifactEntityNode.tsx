import { IconButton } from '../../../components/ui/ActionButton';
import { useAssetSource } from '../../../components/ui/AssetImage';
import { useState } from 'react';
import type { GraphNode } from '@orkeva/shared';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Pencil,
  Sparkles,
  X,
} from 'lucide-react';
import { MarkdownView } from '../../../components/ui/MarkdownView';
import { Tooltip } from '../../../components/ui/Tooltip';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useI18n } from '../../../subsystems/i18n';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import {
  getNodeFrameClasses,
  NodeHoverActions,
  OmniHandles,
  type NodeHighlightState,
} from './NodePrimitives';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
  isShaking: boolean;
}

/**
 * First-Class Artifact Entity Node (`document` | `image` | `video` | `audio` | `structured` | `file`):
 * Content itself is the hero on the canvas — full-bleed media frames, direct inline editing for
 * documents with reactive downstream stale propagation, and built-in `v1 ← v2 → v3` revision switching.
 */
export function ArtifactEntityNode({ node, highlightState, isShaking }: Props) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const previousRevisionLabel = isZh ? '上一个版本' : 'Previous revision';
  const nextRevisionLabel = isZh ? '下一个版本' : 'Next revision';
  const downloadLabel = isZh ? '下载图片' : 'Download image';
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const notify = useNotificationStore((s) => s.notify);

  const entity = node.artifactEntity;
  const kind = entity?.kind ?? 'document';
  const revisions = entity?.revisions ?? [];
  const activeVersion = entity?.activeVersion ?? 1;
  const activeRev =
    revisions.find((r) => r.version === activeVersion) ?? revisions[revisions.length - 1];
  const bodyText = activeRev?.content ?? entity?.content ?? node.artifact?.summary ?? node.prompt ?? '';
  const media = activeRev?.assetUrl ?? entity?.assetUrl;
  const assetUrl = useAssetSource(media);

  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(bodyText);
  const [saving, setSaving] = useState(false);

  const handleSaveEdit = async () => {
    if (!activeTaskId) return;
    setSaving(true);
    try {
      await apiClient.editArtifactContent(activeTaskId, node.id, draftText);
      setEditing(false);
      notify(isZh ? '已保存新版本并更新下游状态' : 'Saved new revision', { kind: 'success' });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Save failed', { kind: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const handleStepVersion = (delta: number) => {
    if (!activeTaskId || revisions.length <= 1) return;
    const idx = revisions.findIndex((r) => r.version === activeVersion);
    const nextIdx = Math.max(0, Math.min(revisions.length - 1, idx + delta));
    const nextVer = revisions[nextIdx]?.version;
    if (nextVer && nextVer !== activeVersion) {
      void apiClient.switchArtifactRevision(activeTaskId, node.id, nextVer);
    }
  };

  // Full-Bleed Native Image Frame
  if (kind === 'image' && media) {
    return (
      <div
        className={`orkeva-node-grow group relative w-[292px] rounded-2xl border bg-[var(--bg-panel)] shadow-sm transition-all duration-180 ${getNodeFrameClasses(
          node,
          highlightState,
          isShaking,
        )}`}
      >
        <OmniHandles />
        <div className="relative overflow-hidden rounded-[15px] bg-[var(--bg-input)]">
          <img
            src={assetUrl}
            alt={node.title}
            draggable={false}
            className="block max-h-[300px] w-full object-cover"
          />

          {/* Floating Minimal Top Pills */}
          <div className="pointer-events-none absolute top-2 right-2 left-2 flex items-center justify-between gap-2">
            <span className="truncate rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-md">
              {node.title}
            </span>
            {revisions.length > 1 && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="pointer-events-auto flex items-center gap-0.5 rounded-full bg-black/60 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur-md"
              >
                <IconButton
                  size="xs"
                  label={previousRevisionLabel}
                  icon={<ChevronLeft className="h-2.5 w-2.5" />}
                  onClick={() => handleStepVersion(-1)}
                  className="text-white/80 hover:bg-white/15 hover:text-white"
                />
                <span>v{activeVersion}</span>
                <IconButton
                  size="xs"
                  label={nextRevisionLabel}
                  icon={<ChevronRight className="h-2.5 w-2.5" />}
                  onClick={() => handleStepVersion(1)}
                  className="text-white/80 hover:bg-white/15 hover:text-white"
                />
              </div>
            )}
          </div>

          {/* Hover Bottom Glass Bar */}
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-2 bottom-2 left-2 flex items-center justify-between rounded-xl bg-black/65 px-2.5 py-1.5 text-white opacity-0 backdrop-blur-md transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
          >
            <span className="flex min-w-0 items-center gap-1 truncate font-mono text-[10px] text-white/80">
              <Sparkles className="h-3 w-3 shrink-0 text-pink-300" />
              <span className="truncate">
                {entity?.provenance?.modelUsed?.split('/').pop() || 'image'}
              </span>
            </span>
            <div className="flex items-center gap-1">
              <Tooltip content={downloadLabel} decorative>
                {(triggerProps) => (
                  <a
                    {...triggerProps}
                    href={assetUrl}
                    download={entity?.fileName || `${node.title}.png`}
                    aria-label={downloadLabel}
                    className="rounded p-1 text-white/80 hover:bg-white/15 hover:text-white"
                  >
                    <Download aria-hidden="true" className="h-3 w-3" />
                  </a>
                )}
              </Tooltip>
              <NodeHoverActions node={node} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Native Video Frame
  if (kind === 'video' && media) {
    return (
      <div
        className={`orkeva-node-grow group relative w-[320px] rounded-2xl border bg-[var(--bg-panel)] shadow-sm transition-all duration-180 ${getNodeFrameClasses(
          node,
          highlightState,
          isShaking,
        )}`}
      >
        <OmniHandles />
        <div className="overflow-hidden rounded-[15px]">
          <div className="bg-black">
            <video
              src={assetUrl}
              controls
              onClick={(e) => e.stopPropagation()}
              className="nodrag max-h-[210px] w-full object-contain"
            />
          </div>
          <div className="flex items-center justify-between px-3 py-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
              <Film className="h-3.5 w-3.5 shrink-0 text-rose-500" />
              <span className="truncate">{node.title}</span>
            </span>
            <NodeHoverActions node={node} />
          </div>
        </div>
      </div>
    );
  }

  // Native Audio Strip
  if (kind === 'audio' && media) {
    return (
      <div
        className={`orkeva-node-grow group relative w-[308px] rounded-2xl border bg-[var(--bg-panel)] p-3 shadow-xs transition-all duration-180 ${getNodeFrameClasses(
          node,
          highlightState,
          isShaking,
        )}`}
      >
        <OmniHandles />
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
            <Music className="h-3.5 w-3.5 shrink-0 text-amber-500" />
            <span className="truncate">{node.title}</span>
          </span>
          <NodeHoverActions node={node} />
        </div>
        <audio
          src={assetUrl}
          controls
          onClick={(e) => e.stopPropagation()}
          className="nodrag h-8 w-full"
        />
      </div>
    );
  }

  // Editorial Document / Structured Asset Card (Direct Human Editing + Revision Stack!)
  return (
    <div
      className={`orkeva-node-grow group relative w-[328px] rounded-2xl border bg-[var(--bg-panel)] shadow-xs transition-all duration-180 ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setDraftText(bodyText);
        setEditing(true);
      }}
    >
      <OmniHandles />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {kind === 'image' ? (
            <ImageIcon className="h-3.5 w-3.5 shrink-0 text-pink-500" />
          ) : (
            <FileText className="h-3.5 w-3.5 shrink-0 text-sky-500" />
          )}
          <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
            {node.title}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {revisions.length > 1 && (
            <div className="flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
              <IconButton
                size="xs"
                label={previousRevisionLabel}
                icon={<ChevronLeft className="h-2.5 w-2.5" />}
                onClick={() => handleStepVersion(-1)}
              />
              <span>v{activeVersion}</span>
              <IconButton
                size="xs"
                label={nextRevisionLabel}
                icon={<ChevronRight className="h-2.5 w-2.5" />}
                onClick={() => handleStepVersion(1)}
              />
            </div>
          )}
          {!editing && (
            <IconButton
              size="xs"
              label={isZh ? '编辑内容' : 'Edit content'}
              icon={<Pencil className="h-3 w-3" />}
              onClick={() => {
                setDraftText(bodyText);
                setEditing(true);
              }}
              className="opacity-0 transition group-hover:opacity-100 focus-visible:opacity-100"
            />
          )}
        </div>
      </div>

      {/* Body: Live Markdown Reading or Direct Inline Editing */}
      <div className="px-3.5 py-2.5">
        {editing ? (
          <div
            className="nodrag nopan nowheel space-y-2"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <textarea
              autoFocus
              rows={7}
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              className="w-full resize-y rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-2 font-sans text-[12px] leading-relaxed text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
              >
                <X className="h-3 w-3" />
                <span>{isZh ? '取消' : 'Cancel'}</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveEdit()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--btn-primary-bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)]"
              >
                <Check className="h-3 w-3" />
                <span>{isZh ? '保存为新版本' : 'Save revision'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="max-h-[190px] overflow-hidden">
            <MarkdownView
              content={bodyText || (isZh ? '双击直接编辑内容…' : 'Double-click to edit…')}
              className="text-[11.5px] leading-[1.6] text-[var(--text-secondary)]"
            />
          </div>
        )}
      </div>

      {/* Provenance & Hover Footer */}
      <div className="flex items-center justify-between rounded-b-2xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <span className="truncate font-mono text-[10px] text-[var(--text-muted)]">
          {activeRev?.editedBy === 'user'
            ? isZh
              ? `人工编辑 · v${activeVersion}`
              : `Edited · v${activeVersion}`
            : entity?.provenance?.modelUsed
              ? `${entity.provenance.modelUsed.split('/').pop()} · v${activeVersion}`
              : `v${activeVersion}`}
        </span>
        <NodeHoverActions node={node} />
      </div>
    </div>
  );
}
