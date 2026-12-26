import { ActionButton, IconActionLink, IconButton } from '../../../components/ui/ActionButton';
import { useAssetSource } from '../../../components/ui/AssetImage';
import { useLayoutEffect, useRef, useState } from 'react';
import type { GraphNode } from '@orkeva/shared';
import {
  Check,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Music,
  Pencil,
  Sparkles,
  X,
} from 'lucide-react';
import { restoreVisibleFocus } from '../../../components/ui/focus-visibility';
import { Textarea } from '../../../components/ui/Input';
import { MarkdownView } from '../../../components/ui/MarkdownView';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useI18n } from '../../../subsystems/i18n';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import { captureCanvasTaskVisit, type CanvasTaskVisit } from '../canvas-task-visit';
import { getNodeDisplayRole } from '../node-display-role';
import { namedCanvasAction, useCanvasNodeActionTarget } from '../node-action-target';
import { ArtifactRevisionControls, useArtifactRevisionNavigation } from './ArtifactRevisionControls';
import { artifactSaveResultOwner, isCurrentArtifactEditor, type ArtifactSaveAttempt, type ArtifactTextDraft } from './artifact-edit-attempt';
import { applyArtifactSaveAcknowledgement, artifactGraphNode, readArtifactSaveAcknowledgement } from './artifact-save-acknowledgement';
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
export function ArtifactEntityNode(props: Props) {
  const visitKey = useGraphStore((state) => {
    const visit = captureCanvasTaskVisit(state);
    return visit ? JSON.stringify([visit.taskId, visit.visit, visit.graphId, visit.graphCreatedAt]) : '';
  });
  // The flow renderer can reuse a node id on a different task/graph visit.
  return <ArtifactCard key={JSON.stringify([visitKey, props.node.id])} {...props} />;
}

function artifactBodyText(node: GraphNode): string {
  const entity = node.artifactEntity;
  const active = entity?.revisions.find(item => item.version === entity.activeVersion) ?? entity?.revisions.at(-1);
  return active?.content ?? entity?.content ?? node.artifact?.summary ?? node.prompt ?? '';
}

function ArtifactCard({ node: canvasNode, highlightState, isShaking }: Props) {
  const latest = useGraphStore(state => artifactGraphNode(state.graph?.nodes, canvasNode.id));
  const node = latest && getNodeDisplayRole(latest) === 'artifact' ? latest : canvasNode;
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const downloadLabel = isZh ? '下载图片' : 'Download image';
  const artifactTarget = useCanvasNodeActionTarget(node, isZh);
  const editLabel = isZh ? '编辑内容' : 'Edit content';
  const cancelLabel = isZh ? '取消' : 'Cancel';
  const saveLabel = isZh ? '保存为新版本' : 'Save revision';
  const actionName = (name: string) => namedCanvasAction(name, artifactTarget, isZh);
  const notify = useNotificationStore((s) => s.notify);

  const entity = node.artifactEntity;
  const kind = entity?.kind ?? 'document';
  const revisions = entity?.revisions ?? [];
  const activeVersion = entity?.activeVersion ?? 1;
  const activeRev =
    revisions.find((r) => r.version === activeVersion) ?? revisions[revisions.length - 1];
  const bodyText = artifactBodyText(node);
  const media = activeRev?.assetUrl ?? entity?.assetUrl;
  const assetUrl = useAssetSource(media);

  const [draft, setDraftState] = useState<ArtifactTextDraft | null>(null);
  const liveDraft = useRef<ArtifactTextDraft | null>(null);
  const setDraft = (next: ArtifactTextDraft | null) => {
    liveDraft.current = next;
    setDraftState(next);
  };
  const pendingSave = useRef<ArtifactSaveAttempt | null>(null);
  const [saving, setSaving] = useState(false);
  const mounted = useRef(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<{ visit: CanvasTaskVisit; outgoing: Element } | null>(null);
  const revisionNavigation = useArtifactRevisionNavigation(node, { blocked: !!draft || saving });

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    const restoration = restoreFocus.current;
    if (draft || !restoration) return;
    restoreFocus.current = null;
    const card = cardRef.current;
    const doc = card?.ownerDocument;
    const active = doc?.activeElement;
    if (!doc || !card || !doc.hasFocus() ||
        (active !== doc.body && active !== restoration.outgoing) ||
        !isCurrentArtifactEditor({ nodeId: node.id, visit: restoration.visit }, useGraphStore.getState())) return;
    restoreVisibleFocus(editRef.current, card, card.closest<HTMLElement>('.react-flow__node[data-id]'));
  }, [draft, node.id]);

  const openEditor = () => {
    if (liveDraft.current || revisionNavigation.busy) return;
    const state = useGraphStore.getState();
    const visit = captureCanvasTaskVisit(state);
    const openingNode = artifactGraphNode(state.graph?.nodes, node.id);
    if (!visit || !openingNode || !isCurrentArtifactEditor({ nodeId: node.id, visit }, state)) return;
    restoreFocus.current = null;
    setDraft({ generation: Symbol(), text: artifactBodyText(openingNode) });
  };

  const closeEditor = () => {
    const editor = editorRef.current;
    const active = editor?.ownerDocument.activeElement;
    const visit = captureCanvasTaskVisit(useGraphStore.getState());
    restoreFocus.current = visit && active && editor?.contains(active) ? { visit, outgoing: active } : null;
    setDraft(null);
  };

  const handleSaveEdit = async () => {
    if (pendingSave.current) return;
    const submitted = liveDraft.current;
    const state = useGraphStore.getState();
    const visit = captureCanvasTaskVisit(state);
    if (!submitted || !visit) return;
    const attempt: ArtifactSaveAttempt = { visit, nodeId: node.id, draft: submitted };
    if (!isCurrentArtifactEditor(attempt, state)) return;
    const opening = artifactGraphNode(state.graph?.nodes, node.id)?.artifactEntity;

    // This lease is synchronous; double clicks and key repeats cannot send a duplicate.
    pendingSave.current = attempt;
    setSaving(true);
    const resultOwner = () => mounted.current && pendingSave.current === attempt
      ? artifactSaveResultOwner(attempt, liveDraft.current, useGraphStore.getState()) : 'stale';
    try {
      const response = await apiClient.editArtifactContent(visit.taskId, node.id, submitted.text);
      if (!mounted.current || pendingSave.current !== attempt) return;
      const accepted = readArtifactSaveAcknowledgement(response, node.id, opening, submitted.text);
      const current = accepted && useGraphStore.getState().reconcileCanvasNodeAcknowledgement(
        visit, node.id, item => applyArtifactSaveAcknowledgement(item, accepted),
      );
      if (resultOwner() !== 'submitted-draft') return;
      if (!current) {
        // Show the unsaved/uncertain state as such; this draft is still available.
        notify(actionName(isZh ? '无法确认当前版本' : 'Could not confirm the saved revision'), { kind: 'error' });
        return;
      }
      closeEditor();
      notify(isZh ? '已保存新版本并更新下游状态' : 'Saved new revision', { kind: 'success' });
    } catch {
      const owner = resultOwner();
      if (owner === 'submitted-draft') {
        notify(actionName(isZh ? '未能保存新版本' : 'Could not save revision'), { kind: 'error' });
      } else if (owner === 'newer-draft') {
        notify(actionName(isZh ? '上次保存失败，已保留当前草稿' : 'Earlier save failed; current draft kept'), { kind: 'error' });
      }
    } finally {
      if (pendingSave.current === attempt) {
        pendingSave.current = null;
        if (mounted.current) setSaving(false);
      }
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
            <span className="truncate rounded-full bg-black/55 px-2.5 py-0.5 text-ui-11px font-medium text-white backdrop-blur-md">
              {node.title}
            </span>
            <ArtifactRevisionControls node={node} navigation={revisionNavigation} variant="image" />
          </div>

        </div>
        <div onClick={(e) => e.stopPropagation()}
          className="nodrag nopan nokey flex items-center justify-between gap-1 px-2.5 py-1 text-[var(--text-secondary)]"
        >
            <span className="flex min-w-0 items-center gap-1 truncate font-mono text-ui-10px text-[var(--text-secondary)]">
              <Sparkles className="h-3 w-3 shrink-0 text-pink-300" />
              <span className="truncate">
                {entity?.provenance?.modelUsed?.split('/').pop() || 'image'}
              </span>
            </span>
            <div className="flex items-center gap-1">
              <IconActionLink label={downloadLabel} aria-label={actionName(downloadLabel)} href={assetUrl}
                download={entity?.fileName || `${node.title}.png`} icon={<Download className="size-3" />} />
              <NodeHoverActions node={node} />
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
            <span className="flex min-w-0 items-center gap-1.5 text-ui-12px font-medium text-[var(--text-primary)]">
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
          <span className="flex min-w-0 items-center gap-1.5 text-ui-12px font-medium text-[var(--text-primary)]">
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
      ref={cardRef}
      role="group"
      aria-label={artifactTarget}
      tabIndex={-1}
      className={`orkeva-node-grow group relative w-[328px] rounded-2xl border bg-[var(--bg-panel)] shadow-xs transition-all duration-180 focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
      onDoubleClick={(event) => {
        if (liveDraft.current || revisionNavigation.busy || (event.target instanceof Element &&
            event.target.closest('a, button, input, select, textarea, [contenteditable]'))) return;
        event.stopPropagation();
        openEditor();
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
          <span className="truncate text-ui-12-5px font-semibold text-[var(--text-primary)]">
            {node.title}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <ArtifactRevisionControls node={node} navigation={revisionNavigation} />
          {!draft && (
            <IconButton
              ref={editRef}
              size="xs" touchTarget="comfortable"
              label={editLabel}
              aria-label={actionName(editLabel)}
              aria-disabled={revisionNavigation.busy || undefined}
              icon={<Pencil className="h-3 w-3" />}
              onClick={openEditor}
            />
          )}
        </div>
      </div>

      {/* Body: Live Markdown Reading or Direct Inline Editing */}
      <div className="px-3.5 py-2.5">
        {draft ? (
          <div
            ref={editorRef}
            className="nodrag nopan nowheel nokey space-y-2"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Textarea
              autoFocus
              rows={7}
              aria-label={actionName(isZh ? '内容' : 'Content')}
              value={draft.text}
              onChange={(event) => setDraft({ ...draft, text: event.currentTarget.value })}
              className="resize-y select-text"
            />
            <div className="flex flex-wrap justify-end gap-1.5">
              <ActionButton label={cancelLabel} aria-label={actionName(cancelLabel)} tooltip={false}
                variant="ghost" size="xs" touchTarget="comfortable" onClick={closeEditor}>
                <X className="h-3 w-3" aria-hidden="true" />
                <span>{cancelLabel}</span>
              </ActionButton>
              <ActionButton label={saveLabel} aria-label={actionName(saveLabel)} tooltip={false}
                variant="primary" size="xs" touchTarget="comfortable" aria-disabled={saving || undefined}
                aria-busy={saving || undefined} className="aria-disabled:cursor-default aria-disabled:opacity-40"
                onClick={() => void handleSaveEdit()}>
                <Check className="h-3 w-3" aria-hidden="true" />
                <span>{saveLabel}</span>
              </ActionButton>
            </div>
          </div>
        ) : (
          <div className="max-h-[190px] overflow-hidden">
            <MarkdownView
              artifactTarget={artifactTarget}
              content={bodyText || (isZh ? '双击直接编辑内容…' : 'Double-click to edit…')}
              className="text-ui-11-5px leading-[1.6] text-[var(--text-secondary)]"
            />
          </div>
        )}
      </div>

      {/* Provenance & Hover Footer */}
      <div className="flex items-center justify-between rounded-b-2xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <span className="truncate font-mono text-ui-10px text-[var(--text-muted)]">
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
