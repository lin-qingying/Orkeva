import { AssetImage } from '../../components/ui/AssetImage';
import { useEffect, useRef, useState } from 'react';
import type { ChatActionCard, ChatMessage, ChatToolStep, ToolNodeKind } from '@orkeva/shared';
import {
  ArrowDown,
  ArrowUpRight,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  GitBranch,
  Layers,
  Loader2,
  Paperclip,
  Pencil,
  RotateCw,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { MarkdownView } from '../../components/ui/MarkdownView';
import { OrkevaMark } from '../../components/ui/OrkevaMark';
import { Tooltip } from '../../components/ui/Tooltip';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore, type StreamingChatDraft } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { getEditorOrigin } from '../canvas/editorOrigin';
import { beginNewMemberOnce } from '../canvas/newMemberOnce';
import { formatCostUsd, formatDuration, formatTokens } from '../canvas/theme';
import { RichComposer, type ComposerSubmitPayload } from './RichComposer';
import { spawnToolNodeOnTask } from './spawnToolNode';

function ThinkingDisclosure({
  content,
  durationMs,
  streaming = false,
  isZh,
}: {
  content: string;
  durationMs?: number;
  streaming?: boolean;
  isZh: boolean;
}) {
  const [open, setOpen] = useState(streaming);

  useEffect(() => {
    if (!streaming && open) setOpen(false);
  }, [streaming]);

  if (!content.trim() && !streaming) return null;

  return (
    <div className="mb-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
      >
        {streaming ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
        ) : (
          <Brain className="h-3.5 w-3.5 text-amber-500/80" />
        )}
        <span>
          {streaming
            ? isZh
              ? '正在思考…'
              : 'Thinking…'
            : durationMs
              ? isZh
                ? `已思考 ${formatDuration(durationMs)}`
                : `Thought for ${formatDuration(durationMs)}`
              : isZh
                ? '思考过程'
                : 'Reasoning'}
        </span>
        {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
      </button>

      {open && content && (
        <div className="mt-1.5 ml-2 border-l-2 border-[var(--border-default)] pl-3 text-[12px] leading-[1.65] whitespace-pre-wrap text-[var(--text-muted)]">
          {content}
        </div>
      )}
    </div>
  );
}

function ToolStepsTrace({ steps }: { steps: ChatToolStep[] }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  if (steps.length === 0) return null;

  return (
    <div className="mb-2.5 space-y-1">
      {steps.map((s) => {
        const isOpen = expanded[s.callId] ?? false;
        return (
          <div
            key={s.callId}
            className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80"
          >
            <button
              type="button"
              onClick={() => setExpanded((p) => ({ ...p, [s.callId]: !isOpen }))}
              className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11.5px] transition hover:bg-[var(--bg-hover)]"
            >
              <span className="flex min-w-0 items-center gap-2">
                {s.status === 'running' ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-[var(--accent)]" />
                ) : s.status === 'ok' ? (
                  <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-500" />
                ) : (
                  <XCircle className="h-3 w-3 shrink-0 text-rose-500" />
                )}
                <Wrench className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                  {s.tool}
                </span>
                <span className="truncate text-[var(--text-muted)]">{s.argsSummary}</span>
              </span>
              {s.durationMs != null && (
                <span className="tabular-nums shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                  {s.durationMs}ms
                </span>
              )}
            </button>
            {isOpen && s.preview && (
              <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-[10.5px] text-[var(--text-secondary)]">
                {s.preview}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

interface ConversationFeedProps {
  /** Standalone full-page borderless Claude/Codex conversation mode vs narrow right-side canvas drawer */
  standalone?: boolean;
  /** Keep the composer under the same parent across verified canvas presentation changes. */
  stableComposer?: boolean;
  composerVisible?: boolean;
}

export function ConversationFeed({ standalone = false, stableComposer = false, composerVisible = true }: ConversationFeedProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeTask = useGraphStore((s) => s.activeTask);
  const taskModel = activeTask?.id === activeTaskId ? activeTask : null;
  const activeProject = useGraphStore((s) => s.activeProject);
  const messages = useGraphStore((s) => s.messages);
  const chatRevision = useGraphStore((s) => s.chatRevision);
  const streamingMessages = useGraphStore((s) => s.streamingMessages);
  const sendingMessage = useGraphStore((s) => s.sendingMessage);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const setSendingMessage = useGraphStore((s) => s.setSendingMessage);
  const replaceMessages = useGraphStore((s) => s.replaceMessages);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ taskId: string; messageId: string; revision: number } | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [expandedOrch, setExpandedOrch] = useState<Record<string, boolean>>({});

  const streamingEntries: Array<[string, StreamingChatDraft]> = Object.entries(streamingMessages);
  const streamSignature = streamingEntries
    .map(([id, d]) => `${id}:${d.text.length}:${d.thinking.length}:${d.toolSteps.length}`)
    .join('|');

  useEffect(() => {
    if (atBottom) {
      bottomRef.current?.scrollIntoView({ behavior: streamingEntries.length > 0 ? 'auto' : 'smooth' });
    }
  }, [messages.length, streamSignature, atBottom, streamingEntries.length]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtBottom(distanceFromBottom < 80);
  };

  const handleCopy = (id: string, text: string) => {
    void platformBridge.copyText(text).then((ok) => {
      if (ok) {
        setCopiedId(id);
        setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
      }
    });
  };

  const handleActionCardClick = (card: ChatActionCard) => {
    if (activeTaskId) setForceCanvasTask(activeTaskId);
    if (card.targetNodeIds[0]) selectNode(card.targetNodeIds[0]);
    else if (card.targetEdgeIds[0]) selectEdge(card.targetEdgeIds[0]);
  };

  const handleSend = async (payload: ComposerSubmitPayload) => {
    const targetTaskId = activeTaskId;
    if (!targetTaskId) return;
    setSendingMessage(true);
    setAtBottom(true);
    try {
      const res = await apiClient.sendChatMessage(targetTaskId, { ...payload, selectedNodeId });
      if (useGraphStore.getState().activeTaskId === targetTaskId && res.messages) {
        replaceMessages(res.messages, res.chatRevision);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to send', { kind: 'error' });
      throw err;
    } finally {
      if (useGraphStore.getState().activeTaskId === targetTaskId) {
        setSendingMessage(false);
      }
    }
  };

  const handleStop = () => {
    if (!activeTaskId) return;
    void apiClient.abortChatMessage(activeTaskId).catch(() => {});
  };

  const handleSpawnToolNode = async (toolKind: ToolNodeKind) => {
    if (!activeTaskId) return;
    // This is a chat command, not a canvas gesture: always send the user's
    // create exactly once, including while no graph has been confirmed yet.
    const initial = useGraphStore.getState().canvasSync;
    const ticket = stableComposer && initial?.phase === 'trusted'
      ? beginNewMemberOnce(getEditorOrigin(), 'tool', toolKind) : null;
    const showMember = (id: string) => {
      setForceCanvasTask(activeTaskId);
      selectNode(id);
      openToolWorkbench(id);
    };
    try {
      const node = await spawnToolNodeOnTask(activeTaskId, toolKind, isZh);
      if (!stableComposer) { showMember(node.id); return; }
      if (ticket && await ticket.finish(node, showMember)) return;
      // A cold create response identifies a node, not the generation that
      // created it. Don't select a future same-ID member or change navigation.
      const now = useGraphStore.getState().canvasSync;
      const route = useLayoutStore.getState().route;
      if (initial && initial.phase !== 'idle' && now && now.phase !== 'idle' &&
          now.visit === initial.visit && now.taskId === activeTaskId &&
          route.kind === 'task' && route.taskId === activeTaskId) {
        notify(isZh ? '工具节点已创建，画布确认后可手动打开。' :
          'Tool node created. You can open it when the canvas is ready.', { kind: 'info' });
      }
    } catch (err) {
      ticket?.cancel();
      notify(err instanceof Error ? err.message : 'Failed to add tool node', { kind: 'error' });
    }
  };

  const handleRegenerate = async (msg: ChatMessage) => {
    const targetTaskId = activeTaskId;
    if (!targetTaskId || sendingMessage || chatRevision < 0) return;
    setSendingMessage(true);
    setAtBottom(true);
    try {
      const res = await apiClient.regenerateChatMessage(targetTaskId, msg.id, { expectedChatRevision: chatRevision });
      if (useGraphStore.getState().activeTaskId === targetTaskId) {
        replaceMessages(res.messages, res.chatRevision);
      }
    } catch (err) {
      if (useGraphStore.getState().activeTaskId === targetTaskId) {
        void useGraphStore.getState().syncChatHistory();
      }
      notify(err instanceof Error ? err.message : 'Regenerate failed', { kind: 'error' });
    } finally {
      if (useGraphStore.getState().activeTaskId === targetTaskId) {
        setSendingMessage(false);
      }
    }
  };

  const handleCommitEditResend = async (origMsg: ChatMessage) => {
    const targetTaskId = activeTaskId;
    const trimmed = editDraft.trim();
    if (!targetTaskId || !trimmed || sendingMessage || !editing || editing.taskId !== targetTaskId ||
        editing.messageId !== origMsg.id || editing.revision !== chatRevision) return;
    setSendingMessage(true);
    setAtBottom(true);
    try {
      const res = await apiClient.sendChatMessage(targetTaskId, {
        content: trimmed,
        attachments: origMsg.attachments,
        selectedNodeId,
        replaceFromMessageId: origMsg.id,
        expectedChatRevision: editing.revision,
      });
      if (useGraphStore.getState().activeTaskId === targetTaskId && res.messages) {
        replaceMessages(res.messages, res.chatRevision);
        setEditing((current) => current === editing ? null : current);
      }
    } catch (err) {
      if (useGraphStore.getState().activeTaskId === targetTaskId) {
        void useGraphStore.getState().syncChatHistory();
      }
      notify(err instanceof Error ? err.message : 'Resend failed', { kind: 'error' });
    } finally {
      if (useGraphStore.getState().activeTaskId === targetTaskId) {
        setSendingMessage(false);
      }
    }
  };

  const staleDraft = editing !== null && editing.revision !== chatRevision;
  const detachedDraft = editing !== null && editing.taskId === activeTaskId &&
    !messages.some((message) => message.id === editing.messageId);
  const renderEditor = (message?: ChatMessage) => (
    <div className="w-full max-w-[88%] space-y-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-composer)] p-3 shadow-xs">
      {(!message || staleDraft) && (
        <p role="status" className="text-[12px] text-[var(--text-muted)]">
          {isZh ? '聊天记录已更新。草稿仍在，可以复制后重新编辑。'
            : 'The conversation changed. Your draft is still here to copy before editing again.'}
        </p>
      )}
      <textarea
        autoFocus
        aria-label={isZh ? '编辑草稿' : 'Edit draft'}
        rows={3}
        disabled={sendingMessage}
        value={editDraft}
        onChange={(e) => setEditDraft(e.target.value)}
        className="w-full resize-none bg-transparent text-[13.5px] leading-[1.6] text-[var(--text-primary)] outline-none"
      />
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" size="xs" disabled={sendingMessage} onClick={() => setEditing(null)}>
          <X className="h-3 w-3" />
          <span>{t('common.cancel')}</span>
        </Button>
        {message && (
          <Button
            variant="primary"
            size="xs"
            disabled={!editDraft.trim() || sendingMessage || staleDraft}
            onClick={() => void handleCommitEditResend(message)}
          >
            <span>{isZh ? '保存并重发' : 'Save & resend'}</span>
          </Button>
        )}
      </div>
    </div>
  );

  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;

  const composer = (
    <RichComposer
      visible={composerVisible}
      projectId={activeProject?.id ?? null}
      taskModel={taskModel}
      taskProject={activeProject}
      showModeSelector
      onSubmit={handleSend}
      onStop={handleStop}
      onOpenCanvas={() => activeTaskId && setForceCanvasTask(activeTaskId)}
      onSpawnToolNode={(kind) => void handleSpawnToolNode(kind)}
      placeholder={isZh ? '继续对话，/ 调用指令，@ 引用仓库文件…' : 'Reply, / for commands, @ for files…'}
    />
  );

  return (
    <div
      className={`relative flex h-full w-full flex-col overflow-hidden ${
        standalone ? 'bg-[var(--bg-app)]' : 'bg-[var(--bg-panel)]'
      }`}
    >
      {/* Scrollable Message Reading Stream */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className={`flex-1 overflow-y-auto ${standalone ? 'px-6 pt-8 pb-36' : 'px-3.5 pt-4 pb-6'}`}
      >
        <div className={standalone ? 'mx-auto w-full max-w-[740px]' : 'w-full'}>
          {messages.length === 0 && streamingEntries.length === 0 ? (
            <div className="py-16 text-center text-[13px] leading-relaxed text-[var(--text-muted)]">
              {t('assistant.empty')}
            </div>
          ) : (
            <div className={standalone ? 'space-y-7' : 'space-y-5'}>
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const isEditing = editing !== null && editing.taskId === activeTaskId && editing.messageId === msg.id;

                if (isUser) {
                  return (
                    <div key={msg.id} className="group flex flex-col items-end">
                      {isEditing ? renderEditor(msg) : (
                        <>
                          <div
                            className={`max-w-[82%] rounded-[20px] rounded-br-[6px] border border-[var(--border-subtle)] bg-[var(--bg-user-bubble)] px-4 py-2.5 text-[var(--text-primary)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] ${
                              standalone
                                ? 'text-[14.5px] leading-[1.65]'
                                : 'text-[13px] leading-[1.6]'
                            }`}
                          >
                            {msg.attachments.length > 0 && (
                              <div className="mb-2 flex flex-wrap gap-1.5">
                                {msg.attachments.map((att, i) =>
                                  att.kind === 'image' && att.assetUrl ? (
                                    <AssetImage
                                      key={i}
                                      src={att.assetUrl}
                                      alt={att.label}
                                      className="h-16 w-16 rounded-xl border border-[var(--border-default)] object-cover"
                                    />
                                  ) : (
                                    <button
                                      key={`${att.value}-${i}`}
                                      type="button"
                                      onClick={() => {
                                        if (att.kind === 'file') {
                                          if (att.content !== undefined) {
                                            setFilePreview({
                                              projectId: activeProject?.id ?? '',
                                              path: att.label,
                                              content: att.content,
                                            });
                                          } else if (activeProject) {
                                            setFilePreview({ projectId: activeProject.id, path: att.value });
                                          }
                                        }
                                      }}
                                      className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--bg-panel)]/80 px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    >
                                      <Paperclip className="h-2.5 w-2.5" />
                                      <span>{att.label}</span>
                                    </button>
                                  ),
                                )}
                              </div>
                            )}
                            <div className="whitespace-pre-wrap">{msg.content}</div>
                          </div>

                          {/* Subtle hover actions for User Message */}
                          <div className="mt-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                            <Tooltip content={isZh ? '复制' : 'Copy'}>
                              <button
                                type="button"
                                onClick={() => handleCopy(msg.id, msg.content)}
                                className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              >
                                {copiedId === msg.id ? (
                                  <Check className="h-3 w-3 text-emerald-500" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </Tooltip>
                            <Tooltip content={isZh ? '编辑并重发' : 'Edit & resend'}>
                              <button
                                type="button"
                                aria-label={isZh ? '编辑并重发' : 'Edit & resend'}
                                disabled={sendingMessage || chatRevision < 0}
                                onClick={() => {
                                  if (!activeTaskId || chatRevision < 0) return;
                                  setEditDraft(msg.content);
                                  setEditing({ taskId: activeTaskId, messageId: msg.id, revision: chatRevision });
                                }}
                                className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                              >
                                <Pencil className="h-3 w-3" />
                              </button>
                            </Tooltip>
                          </div>
                        </>
                      )}
                    </div>
                  );
                }

                // Compact Collapsible Wave Orchestration Chip
                if (msg.eventKind === 'orchestration') {
                  const isOpen = expandedOrch[msg.id] ?? false;
                  return (
                    <div
                      key={msg.id}
                      className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedOrch((p) => ({ ...p, [msg.id]: !isOpen }))}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {msg.actionCards[0]?.title || (isZh ? '自动编排推进' : 'Wave orchestration')}
                          </span>
                        </span>
                        {isOpen ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        )}
                      </button>
                      {isOpen && (
                        <div className="space-y-2 border-t border-[var(--border-subtle)] px-3.5 py-2.5">
                          <ToolStepsTrace steps={msg.toolSteps ?? []} />
                          <MarkdownView
                            content={msg.content}
                            className="text-[12.5px] leading-relaxed text-[var(--text-secondary)]"
                          />
                        </div>
                      )}
                    </div>
                  );
                }

                // Flagship Borderless Assistant Message (Claude / Codex Style)
                const isLast = msg.id === lastAssistantId;
                const shortModel = msg.model ? msg.model.split('/').pop() : undefined;
                const costStr = formatCostUsd(msg.usage?.costUsd);

                return (
                  <div key={msg.id} className="group space-y-2">
                    <div className="flex items-center gap-2">
                      <OrkevaMark size={18} className="shrink-0" />
                      <span className="text-[12px] font-semibold tracking-tight text-[var(--text-primary)]">
                        Orkeva
                      </span>
                      {shortModel && (
                        <span className="rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                          {shortModel}
                        </span>
                      )}
                    </div>

                    {msg.thinking && (
                      <ThinkingDisclosure
                        content={msg.thinking}
                        durationMs={msg.thinkingDurationMs}
                        isZh={isZh}
                      />
                    )}

                    <ToolStepsTrace steps={msg.toolSteps ?? []} />

                    <MarkdownView
                      content={msg.content}
                      className={
                        standalone
                          ? 'text-[14.5px] leading-[1.75] text-[var(--text-primary)]'
                          : 'text-[13px] leading-[1.65] text-[var(--text-primary)]'
                      }
                    />

                    {msg.actionCards.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {msg.actionCards.map((card) => (
                          <button
                            key={card.id}
                            type="button"
                            onClick={() => handleActionCardClick(card)}
                            className="group/card flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)]"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent)]">
                                {card.kind === 'node_forked' ? (
                                  <GitBranch className="h-3.5 w-3.5" />
                                ) : (
                                  <Layers className="h-3.5 w-3.5" />
                                )}
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-[12.5px] font-medium text-[var(--text-primary)]">
                                  {card.title}
                                </div>
                                <div className="truncate text-[11px] text-[var(--text-muted)]">
                                  {card.detail}
                                </div>
                              </div>
                            </div>
                            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition group-hover/card:text-[var(--text-primary)]" />
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Calm Message Action & Telemetry Bar */}
                    <div
                      className={`flex items-center justify-between gap-3 pt-0.5 transition-opacity ${
                        isLast ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      <div className="flex items-center gap-0.5">
                        <Tooltip content={isZh ? '复制回复' : 'Copy'}>
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.id, msg.content)}
                            className="cursor-pointer rounded-md p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                          >
                            {copiedId === msg.id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                          </button>
                        </Tooltip>
                        <Tooltip content={isZh ? '重新生成' : 'Regenerate'}>
                          <button
                            type="button"
                            aria-label={isZh ? '重新生成' : 'Regenerate'}
                            disabled={sendingMessage || chatRevision < 0}
                            onClick={() => void handleRegenerate(msg)}
                            className="cursor-pointer rounded-md p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-35"
                          >
                            <RotateCw className="h-3.5 w-3.5" />
                          </button>
                        </Tooltip>
                      </div>

                      <div className="tabular-nums flex items-center gap-1.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                        {msg.durationMs != null && msg.durationMs > 0 && (
                          <span>{formatDuration(msg.durationMs)}</span>
                        )}
                        {msg.usage && msg.usage.totalTokens > 0 && (
                          <span>· {formatTokens(msg.usage.totalTokens)}</span>
                        )}
                        {costStr && <span>· {costStr}</span>}
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Live Streaming Assistant Turn (Thinking + Live Tool Steps + Live Text) */}
              {streamingEntries.map(([msgId, draft]) => (
                <div key={msgId} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <OrkevaMark size={18} className="shrink-0" />
                    <span className="text-[12px] font-semibold tracking-tight text-[var(--text-primary)]">
                      Orkeva
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                      {isZh ? '生成中' : 'Responding'}
                    </span>
                  </div>
                  {draft.thinking && (
                    <ThinkingDisclosure content={draft.thinking} streaming isZh={isZh} />
                  )}
                  <ToolStepsTrace steps={draft.toolSteps} />
                  {draft.text && (
                    <div>
                      <MarkdownView
                        content={draft.text}
                        className={
                          standalone
                            ? 'text-[14.5px] leading-[1.75] text-[var(--text-primary)]'
                            : 'text-[13px] leading-[1.65] text-[var(--text-primary)]'
                        }
                      />
                      <span className="mt-1 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-[var(--accent)]" />
                    </div>
                  )}
                </div>
              ))}

              {/* Subtle Pre-First-Token Waiting Pulse */}
              {sendingMessage && streamingEntries.length === 0 && (
                <div className="flex items-center gap-2 py-1 text-[12.5px] text-[var(--text-muted)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                  <span>{isZh ? '正在思考…' : 'Thinking…'}</span>
                </div>
              )}

            </div>
          )}
          {detachedDraft && !sendingMessage && (
            <div className="mt-3 flex justify-end">{renderEditor()}</div>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Floating Scroll-to-Bottom Pill when user scrolls up */}
      {!atBottom && (
        <div
          className={`pointer-events-none absolute right-0 left-0 z-20 flex justify-center ${
            standalone ? 'bottom-[136px]' : 'bottom-[110px]'
          }`}
        >
          <button
            type="button"
            onClick={() => {
              setAtBottom(true);
              bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
            }}
            className="pointer-events-auto flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] shadow-[var(--shadow-popover)] transition hover:text-[var(--text-primary)]"
          >
            <ArrowDown className="h-3 w-3" />
            <span>{isZh ? '回到底部' : 'Jump to bottom'}</span>
          </button>
        </div>
      )}

      {/* Bottom Floating Composer (Seamless fade overlay in standalone mode; clean docked bar in drawer) */}
      <div className={standalone
        ? 'pointer-events-none absolute right-0 bottom-0 left-0 z-10 bg-gradient-to-t from-[var(--bg-app)] via-[var(--bg-app)]/95 to-transparent px-6 pt-10 pb-5'
        : 'p-2.5 pt-1.5'}>
        {standalone || stableComposer
          ? <div className={standalone ? 'pointer-events-auto mx-auto w-full max-w-[740px]' : 'contents'}>{composer}</div>
          : composer}
      </div>
    </div>
  );
}
