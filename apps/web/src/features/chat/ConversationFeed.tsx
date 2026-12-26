import { useMotionAwareScrollToEnd } from '../../subsystems/motion/use-motion-aware-scroll';
import { takeAssistantReadingHandoff } from './assistant-view';
import { restoreChatReadingAnchor } from './chat-reading-anchor';
import { useScrollportEndFollow } from './use-scrollport-end-follow';
import { AssetImage } from '../../components/ui/AssetImage';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import type { ChatActionCard, ChatMessage, ChatToolStep, ToolNodeKind } from '@orkeva/shared';
import {
  ArrowDown,
  ArrowUpRight,
  Brain,
  Check,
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
} from 'lucide-react';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { createActionLeases } from '../../components/ui/action-leases';
import { Button } from '../../components/ui/Button';
import { Disclosure } from '../../components/ui/Disclosure';
import { ToolStepStatus } from '../../components/ui/ToolStepStatus';
import { MarkdownView } from '../../components/ui/MarkdownView';
import { OrkevaMark } from '../../components/ui/OrkevaMark';
import { isCurrentActiveProjectScope, useActiveProjectScope } from '../projects/active-project-scope';
import { ActionButton, ContextActionGroup, IconButton } from '../../components/ui/ActionButton';
import { apiClient, ChatTaskInstanceChangedError, ChatTurnCancelledError } from '../../services/api-client';
import { isChatTaskInstanceConflicted, markChatTaskInstanceConflict, useChatTaskInstanceConflict } from './chat-task-instance-conflict';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore, type StreamingChatDraft } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { formatCostUsd, formatDuration, formatTokens } from '../canvas/theme';
import { RichComposer, type ComposerSubmission, type ComposerSubmitPayload } from './RichComposer';
import { captureOrdinarySend, sendOrdinaryChat } from './ordinary-send';
import { chatGenerationBusy, chatTurnOwner, useChatGenerationControl } from './chat-turn-control';
import { acknowledgedHistory, captureHistoryScope, currentHistoryAction, historyLeaseKey, laterHistoryMessages, sameHistoryVisit, type HistoryScope, type HistoryActionKind } from './chat-history-action';
import { historyEditDrafts, noHistoryEditDraft, type HistoryEdit } from './history-edit-draft';
import { chatCardTarget } from './chat-card-target';
import { sameToolReturnSurface } from '../canvas/tool-workbench-session';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit } from '../canvas/canvas-task-visit';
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

  const hasDetails = Boolean(content.trim());
  if (!hasDetails && !streaming) return null;

  return (
    <Disclosure className="mb-2"
      expanded={open} onExpandedChange={setOpen}
      headerClassName="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-ui-11-5px font-medium text-[var(--text-muted)] transition"
      triggerClassName="hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]"
      panelClassName="mt-1.5 ml-2 border-l-2 border-[var(--border-default)] pl-3 text-ui-12px leading-[1.65] whitespace-pre-wrap text-[var(--text-muted)]"
      panel={hasDetails ? content : null}
      header={
        <>
          {streaming ? (
            <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          ) : (
            <Brain aria-hidden="true" className="h-3.5 w-3.5 text-amber-500/80" />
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
          {hasDetails && (open
            ? <ChevronDown aria-hidden="true" className="h-3 w-3" />
            : <ChevronRight aria-hidden="true" className="h-3 w-3" />)}
        </>
      }
    />
  );
}

function ToolStepsTrace({ steps, live = false }: { steps: ChatToolStep[]; live?: boolean }) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  if (steps.length === 0) return null;

  return (
    <div className="mb-2.5 space-y-1">
      {steps.map((s) => (
        <Disclosure key={s.callId}
          className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/80"
          expanded={expanded[s.callId] ?? false}
          onExpandedChange={open => setExpanded(previous => ({ ...previous, [s.callId]: open }))}
          headerClassName="flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-ui-11-5px transition"
          triggerClassName="hover:bg-[var(--bg-hover)]"
          panelClassName="border-t border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-1.5 font-mono text-ui-10-5px text-[var(--text-secondary)]"
          panel={s.preview?.trim() ? s.preview : null}
          header={
            <>
              <span className="flex min-w-0 items-center gap-2">
                <Wrench aria-hidden="true" className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className="font-mono text-ui-11px font-medium text-[var(--text-primary)]">
                  {s.tool}
                </span>
                <span className="truncate text-[var(--text-muted)]">{s.argsSummary}</span>
                <ToolStepStatus status={s.status} live={live} className="order-first" />
              </span>
              {s.durationMs != null && (
                <span className="tabular-nums shrink-0 font-mono text-ui-10px text-[var(--text-muted)]">
                  {s.durationMs}ms
                </span>
              )}
            </>
          }
        />
      ))}
    </div>
  );
}

const historyLeases = createActionLeases();
const noHistoryBusy = () => false;
type HistoryIntent = {
  scope: HistoryScope; kind: HistoryActionKind; messageId: string; later: number; opener: HTMLElement;
  edit?: HistoryEdit; draft?: string; attachments?: ChatMessage['attachments'];
};

interface ConversationFeedProps {
  /** Standalone full-page borderless Claude/Codex conversation mode vs narrow right-side canvas drawer */
  standalone?: boolean;
}

export function ConversationFeed({ standalone = false }: ConversationFeedProps) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeTask = useGraphStore((s) => s.activeTask);
  const taskModel = activeTask?.id === activeTaskId ? activeTask : null;
  const projectScope = useActiveProjectScope();
  const activeProject = projectScope?.project ?? null;
  const messages = useGraphStore((s) => s.messages);
  const chatRevision = useGraphStore((s) => s.chatRevision);
  const chatVisit = useGraphStore(s => s.getTaskVisit());
  const streamingMessages = useGraphStore((s) => s.streamingMessages);
  const sendingMessage = useChatGenerationControl().busy;
  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const setSendingMessage = useGraphStore((s) => s.setSendingMessage);
  const replaceMessages = useGraphStore((s) => s.replaceMessages);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollOwner = JSON.stringify([activeTaskId, taskModel?.createdAt, chatVisit]);
  const scrollToBottom = useMotionAwareScrollToEnd(scrollOwner, scrollRef, bottomRef);
  const [atBottom, setAtBottom] = useState(true);
  const nearEnd = useRef(true);
  const updateAtBottom = useCallback((value: boolean) => {
    nearEnd.current = value;
    setAtBottom(value);
  }, []);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [historyConfirmation, setHistoryConfirmation] = useState<HistoryIntent | null>(null);
  const pendingHistory = useRef<HistoryIntent | null>(null);
  const instanceBlocked = useChatTaskInstanceConflict(taskModel);
  const historyKey = taskModel ? historyLeaseKey({ taskId: taskModel.id, createdAt: taskModel.createdAt }) : '';
  const historyBusy = useSyncExternalStore(historyLeases.subscribe, () => Boolean(historyKey && historyLeases.busy(historyKey)), noHistoryBusy);
  const closeHistoryConfirmation = () => { pendingHistory.current = null; setHistoryConfirmation(null); };
  const historyDraft = useSyncExternalStore(historyEditDrafts.subscribe, () => historyEditDrafts.get(historyKey), noHistoryEditDraft);
  const editing = historyDraft?.session;
  const editDraft = historyDraft?.text ?? '';
  const focusNewEdit = useRef<HistoryEdit | undefined>(undefined);
  const attachEditor = useCallback((textarea: HTMLTextAreaElement | null) => {
    const current = historyEditDrafts.get(historyKey);
    if (!textarea || !editing || current?.session !== editing) return;
    const { start, end, direction } = current.selection;
    if (focusNewEdit.current === editing) {
      focusNewEdit.current = undefined;
      textarea.focus();
    }
    textarea.setSelectionRange(start, end, direction);
    // Restore the saved selection on attachment, not on every keystroke.
    // Drawer controls retain their own deliberate focus handoff.
  }, [editing, historyKey]);
  const [expandedOrch, setExpandedOrch] = useState<Record<string, boolean>>({});

  const streamingEntries: Array<[string, StreamingChatDraft]> = Object.entries(streamingMessages);
  const streamSignature = streamingEntries
    .map(([id, d]) => `${id}:${d.text.length}:${d.thinking.length}:${d.toolSteps.length}`)
    .join('|');

  const followSignature = JSON.stringify([scrollOwner, messages.length, streamSignature]);
  const initializedReader = useRef<string | undefined>(undefined);
  const restoredReading = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const owner = JSON.stringify([scrollOwner, standalone]);
    if (initializedReader.current === owner) return;
    initializedReader.current = owner;
    restoredReading.current = undefined;
    const container = scrollRef.current;
    const anchor = !standalone && container ? takeAssistantReadingHandoff(container) : undefined;
    if (anchor && container) {
      restoreChatReadingAnchor(container, anchor);
      updateAtBottom(container.scrollHeight - container.clientHeight - container.scrollTop < 80);
      if (anchor.kind === 'reading') restoredReading.current = followSignature;
    } else updateAtBottom(true);
  }, [scrollOwner, standalone, updateAtBottom, followSignature]);

  // Initialize the resize follower AFTER restoring the same reader's anchor
  // so the newly mounted composer can grow without incorrectly pinning history.
  const handleScroll = useScrollportEndFollow(scrollRef, scrollOwner, updateAtBottom);
  useEffect(() => {
    if (restoredReading.current === followSignature) return;
    restoredReading.current = undefined;
    if (nearEnd.current) {
      scrollToBottom(streamingEntries.length === 0);
    }
  }, [followSignature, streamingEntries.length, scrollToBottom]);

  const handleCopy = (id: string, text: string) => {
    void platformBridge.copyText(text).then((ok) => {
      if (ok) {
        setCopiedId(id);
        setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1400);
      }
    });
  };

  const handleActionCardClick = (card: ChatActionCard) => {
    const state = useGraphStore.getState();
    if (!taskModel || state.activeTaskId !== taskModel.id || state.activeTask?.createdAt !== taskModel.createdAt ||
        state.getTaskVisit() !== chatVisit || state.loadingTask) return;
    const graph = state.graph?.taskId === taskModel.id ? state.graph : null;
    const target = chatCardTarget(card, graph);
    if (card.kind === 'edge_updated' && !target) {
      notify(isZh ? '该连线已不可用。' : 'This connection is no longer available.', { kind: 'warning', announce: true });
      return;
    }
    setForceCanvasTask(taskModel.id);
    if (target?.kind === 'node') selectNode(target.id);
    else if (target?.kind === 'edge') selectEdge(target.id);
  };

  const guardTaskVisit = (taskId: string) => {
    const createdAt = taskModel?.createdAt;
    return () => {
      const state = useGraphStore.getState();
      return createdAt !== undefined && !state.loadingTask && state.activeTaskId === taskId &&
        state.activeTask?.createdAt === createdAt && state.getTaskVisit() === chatVisit;
    };
  };

  const handleSend = async (payload: ComposerSubmitPayload, submission: ComposerSubmission) => {
    const targetTaskId = activeTaskId;
    if (!targetTaskId) return false;
    const isCurrent = guardTaskVisit(targetTaskId);
    const scope = captureOrdinarySend(useGraphStore.getState());
    if (!scope || !isCurrent() || chatGenerationBusy() || isChatTaskInstanceConflicted(taskModel)) return false;
    setSendingMessage(true);
    updateAtBottom(true);
    try {
      const result = await sendOrdinaryChat(scope, payload, submission.retry);
      if (isCurrent()) {
        if (result.cancelled) notify(isZh ? '生成已取消。' : 'Generation was cancelled.', { kind: 'info', announce: true });
        else if (!result.accepted) notify(isZh ? '消息未获确认，草稿已保留。请检查对话后重试。'
          : 'The message was not confirmed. Your draft is retained; check the conversation before retrying.', { kind: 'error', announce: true });
        else if (result.recordedOnly) notify(isZh ? '消息已记录，回复尚未确认。请查看对话。'
          : 'Your message was recorded; the reply is not confirmed. Check the conversation.', { kind: 'warning', announce: true });
      }
      return result;
    } catch (err) {
      if (err instanceof ChatTaskInstanceChangedError) markChatTaskInstanceConflict(taskModel!);
      else if (isCurrent()) notify(isZh ? '消息未获确认，草稿已保留。' : 'The message was not confirmed. Your draft is retained.',
        { kind: 'error', announce: true });
      return false;
    } finally {
      if (isCurrent()) setSendingMessage(false);
    }
  };


  const handleOpenCanvas = () => {
    if (!activeTaskId || !guardTaskVisit(activeTaskId)()) return false;
    setForceCanvasTask(activeTaskId);
    return true;
  };

  const handleSpawnToolNode = async (toolKind: ToolNodeKind) => {
    if (!activeTaskId) return;
    const isCurrent = guardTaskVisit(activeTaskId);
    if (!isCurrent() || isChatTaskInstanceConflicted(taskModel)) return;
    const opening = useGraphStore.getState();
    const graphVisit = captureCanvasTaskVisit(opening);
    let retired = false;
    const ownsSurface = (state: typeof opening) => !retired && sameToolReturnSurface(opening, state) &&
      opening.nodeComposerRequest === state.nodeComposerRequest &&
      (!graphVisit || isCurrentCanvasTaskVisit(graphVisit, state));
    // Observe even a selection A→B→A during the create. A late result may
    // retain its created node, but may not reopen over a newer interaction.
    const dispose = useGraphStore.subscribe(state => { if (!ownsSurface(state)) retired = true; });
    try {
      const node = await spawnToolNodeOnTask(activeTaskId, toolKind, isZh);
      if (!isCurrent() || !ownsSurface(useGraphStore.getState())) return;
      if (!node?.id?.trim() || node.type !== 'tool' || node.toolConfig?.toolKind !== toolKind) throw new Error('Unconfirmed tool target');
      setForceCanvasTask(activeTaskId);
      if (isCurrent() && ownsSurface(useGraphStore.getState())) openToolWorkbench(node.id);
    } catch (err) {
      if (isCurrent() && ownsSurface(useGraphStore.getState())) notify(err instanceof Error ? err.message : 'Failed to add tool node', { kind: 'error' });
    } finally { dispose(); }
  };

  const captureLiveHistory = () => {
    if (isChatTaskInstanceConflicted(taskModel)) return undefined;
    const scope = captureHistoryScope(useGraphStore.getState());
    if (!scope || scope.taskId !== activeTaskId || scope.createdAt !== taskModel?.createdAt ||
        scope.projectId !== taskModel?.projectId || scope.visit !== chatVisit || scope.revision !== chatRevision) return undefined;
    return scope;
  };

  const reportChangedHistory = (scope: HistoryScope) => {
    if (sameHistoryVisit(scope, useGraphStore.getState())) {
      notify(isZh ? '对话已更改。请检查记录后再操作。' : 'The conversation changed. Review it before trying again.', { kind: 'warning', announce: true });
    }
  };

  useEffect(() => {
    if (!historyConfirmation) return;
    const verify = () => {
      if (pendingHistory.current !== historyConfirmation) return;
      if (currentHistoryAction(historyConfirmation.scope, useGraphStore.getState(), historyConfirmation.kind, historyConfirmation.messageId)) return;
      closeHistoryConfirmation();
      reportChangedHistory(historyConfirmation.scope);
    };
    verify();
    return useGraphStore.subscribe(verify);
  }, [historyConfirmation, isZh, notify]);

  const executeHistory = async (intent: HistoryIntent) => {
    const scope = intent.scope;
    const taskIdentity = { id: scope.taskId, createdAt: scope.createdAt };
    if (isChatTaskInstanceConflicted(taskIdentity)) return;
    if (chatGenerationBusy() || !currentHistoryAction(scope, useGraphStore.getState(), intent.kind, intent.messageId)) {
      reportChangedHistory(scope);
      return;
    }
    const release = historyLeases.begin(historyLeaseKey(scope));
    if (!release) return;
    const isCurrent = () => sameHistoryVisit(scope, useGraphStore.getState());
    setSendingMessage(true);
    const turn = chatTurnOwner.begin(scope);
    if (!turn) { release(); if (isCurrent()) setSendingMessage(false); return; }
    updateAtBottom(true);
    let terminal = false;
    try {
      if (intent.kind === 'regenerate') {
        const res = await apiClient.regenerateChatMessage(scope.taskId, intent.messageId, { expectedChatRevision: scope.revision, expectedTaskCreatedAt: scope.createdAt, chatTurnId: turn.chatTurnId });
        if (!acknowledgedHistory(scope, res)) throw new Error('History receipt not confirmed');
        terminal = true;
        if (isCurrent()) replaceMessages(res.messages, res.chatRevision);
      } else {
        const res = await apiClient.sendChatMessage(scope.taskId, {
          content: intent.draft!,
          attachments: intent.attachments!,
          // An archived user message has no recorded canvas reference. Do not infer one on resend.
          replaceFromMessageId: intent.messageId,
          expectedChatRevision: scope.revision,
          expectedTaskCreatedAt: scope.createdAt,
          chatTurnId: turn.chatTurnId,
        });
        if (!acknowledgedHistory(scope, res)) throw new Error('History receipt not confirmed');
        terminal = true;
        if (isCurrent() && res.messages && res.chatRevision !== undefined &&
            res.chatRevision >= useGraphStore.getState().chatRevision) {
          replaceMessages(res.messages, res.chatRevision);
        }
        if (intent.edit) historyEditDrafts.clear(historyLeaseKey(scope), intent.edit);
      }
    } catch (err) {
      terminal = err instanceof ChatTurnCancelledError;
      chatTurnOwner.finish(turn, terminal);
      if (err instanceof ChatTurnCancelledError) {
        if (isCurrent()) notify(isZh ? '生成已取消，原聊天记录保留。' : 'Generation was cancelled. The original conversation was retained.', { kind: 'info', announce: true });
      } else if (err instanceof ChatTaskInstanceChangedError) {
        // The same ID now names a different record. Even a read of its
        // transcript would be misattributed to the retired editor.
        markChatTaskInstanceConflict(taskIdentity);
      } else if (isCurrent()) {
        const message = intent.kind === 'regenerate'
          ? (isZh ? '重新生成失败。请检查对话后再重试。' : 'Could not regenerate. Review the conversation before retrying.')
          : (isZh ? '重发失败。编辑草稿已保留，请检查对话后再重试。' : 'Could not resend. The edit draft is retained; review the conversation before retrying.');
        notify(message, { kind: 'error', announce: true });
        // Reconcile read-only; neither a new revision nor a transport failure authorizes another POST.
        try {
          const history = await apiClient.getChatHistory(scope.taskId);
          if (isCurrent() && !isChatTaskInstanceConflicted(taskIdentity)) replaceMessages(history.messages, history.revision);
        } catch { /* An explicit retry will still require its live revision. */ }
      }
    } finally {
      chatTurnOwner.finish(turn, terminal);
      release();
      if (isCurrent()) setSendingMessage(false);
    }
  };

  const requestHistory = (intent: HistoryIntent) => {
    if (pendingHistory.current || isChatTaskInstanceConflicted({ id: intent.scope.taskId, createdAt: intent.scope.createdAt }) || historyLeases.busy(historyLeaseKey(intent.scope))) return;
    if (intent.later > 0) {
      pendingHistory.current = intent;
      setHistoryConfirmation(intent);
    } else void executeHistory(intent);
  };

  const handleRegenerate = (msg: ChatMessage, opener: HTMLElement) => {
    const scope = captureLiveHistory();
    const state = useGraphStore.getState();
    if (!scope || !currentHistoryAction(scope, state, 'regenerate', msg.id)) return;
    const later = laterHistoryMessages(state.messages, 'regenerate', msg.id);
    if (later === undefined) return;
    requestHistory({ scope, kind: 'regenerate', messageId: msg.id, later, opener });
  };

  const handleCommitEditResend = (origMsg: ChatMessage, opener: HTMLElement) => {
    const trimmed = editDraft.trim();
    const state = useGraphStore.getState();
    const scope = captureLiveHistory();
    if (!trimmed || !editing || !scope || editing.messageId !== origMsg.id ||
        editing.taskId !== scope.taskId || editing.createdAt !== scope.createdAt ||
        editing.projectId !== scope.projectId || editing.revision !== scope.revision ||
        !currentHistoryAction(scope, state, 'edit', origMsg.id)) return;
    const original = state.messages.find(m => m.id === origMsg.id);
    const later = laterHistoryMessages(state.messages, 'edit', origMsg.id);
    if (!original || later === undefined) return;
    requestHistory({ scope, kind: 'edit', messageId: origMsg.id, later, opener,
      edit: editing, draft: trimmed, attachments: original.attachments });
  };

  const ownsEdit = Boolean(editing && editing.taskId === activeTaskId && editing.createdAt === taskModel?.createdAt);
  const staleDraft = editing !== undefined && (!ownsEdit || editing.projectId !== taskModel?.projectId || editing.revision !== chatRevision);
  const detachedDraft = ownsEdit && editing !== undefined &&
    !messages.some((message) => message.id === editing.messageId && message.role === 'user');
  const saveEditSelection = (textarea: HTMLTextAreaElement) => {
    if (!editing) return;
    historyEditDrafts.change(historyKey, editing, textarea.value, {
      start: textarea.selectionStart, end: textarea.selectionEnd, direction: textarea.selectionDirection,
    });
  };
  const renderEditor = (message?: ChatMessage) => (
    <div className="w-full max-w-[88%] space-y-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-composer)] p-3 shadow-xs">
      {(!message || staleDraft) && (
        <p role="status" className="text-ui-12px text-[var(--text-muted)]">
          {isZh ? '聊天记录已更新。草稿仍在，可以复制后重新编辑。'
            : 'The conversation changed. Your draft is still here to copy before editing again.'}
        </p>
      )}
      <textarea
        ref={attachEditor}
        aria-label={isZh ? '编辑草稿' : 'Edit draft'}
        rows={3}
        disabled={sendingMessage || historyBusy}
        value={editDraft}
        onChange={(e) => saveEditSelection(e.currentTarget)}
        onSelect={(e) => saveEditSelection(e.currentTarget)}
        onBlur={(e) => saveEditSelection(e.currentTarget)}
        className="w-full resize-none bg-transparent text-ui-13-5px leading-[1.6] text-[var(--text-primary)] outline-none"
      />
      <div className="flex justify-end gap-1.5">
        <ActionButton label={t('common.cancel')} icon={<X className="h-3 w-3" />} variant="ghost" size="xs" disabled={sendingMessage || historyBusy} onClick={() => { if (editing) historyEditDrafts.clear(historyKey, editing); }} />
        {message && (
          <Button
            variant="primary"
            size="xs"
            disabled={!editDraft.trim() || sendingMessage || historyBusy || staleDraft || instanceBlocked}
            onClick={event => handleCommitEditResend(message, event.currentTarget)}
          >
            <span>{isZh ? '保存并重发' : 'Save & resend'}</span>
          </Button>
        )}
      </div>
    </div>
  );

  const lastAssistantId = [...messages].reverse().find((m) => m.role === 'assistant')?.id;
  // Count only rendered message/action rows, never include message text or internal IDs in action names.
  let userMessageNumber = 0;
  let replyNumber = 0;

  return (
    <div
      className={`relative flex h-full w-full flex-col overflow-hidden [container-type:size] ${
        standalone ? 'bg-[var(--bg-app)]' : 'bg-[var(--bg-panel)]'
      }`}
    >
      {/* Scrollable Message Reading Stream */}
      <div
        ref={scrollRef}
        data-chat-scrollport=""
        onScroll={handleScroll}
        className={`min-h-0 flex-1 overflow-y-auto ${standalone ? 'px-6 pt-8 pb-4' : 'px-3.5 pt-4 pb-6'}`}
      >
        <div className={standalone ? 'mx-auto w-full max-w-[740px]' : 'w-full'}>
          {messages.length === 0 && streamingEntries.length === 0 ? (
            <div className="py-16 text-center text-ui-13px leading-relaxed text-[var(--text-muted)]">
              {t('assistant.empty')}
            </div>
          ) : (
            <div className={standalone ? 'space-y-7' : 'space-y-5'}>
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const isEditing = isUser && ownsEdit && editing !== undefined && editing.messageId === msg.id;

                if (isUser) {
                  const number = ++userMessageNumber;
                  return (
                    <ContextActionGroup key={msg.id} data-chat-reading-anchor={msg.id} className="flex flex-col items-end">
                      {isEditing ? renderEditor(msg) : (
                        <>
                          <div
                            className={`max-w-[82%] rounded-[20px] rounded-br-[6px] border border-[var(--border-subtle)] bg-[var(--bg-user-bubble)] px-4 py-2.5 text-[var(--text-primary)] shadow-[0_1px_2px_rgba(15,23,42,0.03)] ${
                              standalone
                                ? 'text-ui-14-5px leading-[1.65]'
                                : 'text-ui-13px leading-[1.6]'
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
                                    <ActionButton label={att.label} variant="plain" icon={<Paperclip className="h-2.5 w-2.5" />}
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
                                          } else if (activeProject && isCurrentActiveProjectScope(projectScope)) {
                                            setFilePreview({ projectId: activeProject.id, path: att.value });
                                          }
                                        }
                                      }}
                                      className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[var(--bg-panel)]/80 px-2 py-0.5 font-mono text-ui-11px text-[var(--text-secondary)] hover:text-[var(--text-primary)]" />
                                  ),
                                )}
                              </div>
                            )}
                            <div className="whitespace-pre-wrap">{msg.content}</div>
                          </div>

                          <div className="mt-1 flex items-center gap-1">
                            <IconButton size="xs" visibility="contextual" label={isZh ? '复制' : 'Copy'}
                              aria-label={isZh ? `复制第 ${number} 条消息` : `Copy message ${number}`}
                              icon={copiedId === msg.id ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                              onClick={() => handleCopy(msg.id, msg.content)} />
                            <IconButton size="xs" visibility="contextual" label={isZh ? '编辑并重发' : 'Edit & resend'}
                              aria-label={isZh ? `编辑并重发第 ${number} 条消息` : `Edit & resend message ${number}`}
                              icon={<Pencil className="h-3 w-3" />} disabled={sendingMessage || historyBusy || instanceBlocked || chatRevision < 0 || !!editing}
                              onClick={() => {
                                const scope = captureLiveHistory();
                                if (!scope || !currentHistoryAction(scope, useGraphStore.getState(), 'edit', msg.id)) return;
                                const session = { taskId: scope.taskId, createdAt: scope.createdAt,
                                  projectId: scope.projectId, revision: scope.revision, messageId: msg.id };
                                focusNewEdit.current = session;
                                if (!historyEditDrafts.start(historyKey, session, msg.content)) focusNewEdit.current = undefined;
                              }} />
                          </div>
                        </>
                      )}
                    </ContextActionGroup>
                  );
                }

                // Compact Collapsible Wave Orchestration Chip
                if (msg.eventKind === 'orchestration') {
                  const isOpen = expandedOrch[msg.id] ?? false;
                  const steps = msg.toolSteps ?? [];
                  const hasDetails = Boolean(msg.content.trim() || steps.length);
                  return (
                    <div key={msg.id} data-chat-reading-anchor={msg.id}><Disclosure
                      className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                      expanded={isOpen} onExpandedChange={open => setExpandedOrch(previous => ({ ...previous, [msg.id]: open }))}
                      headerClassName="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-ui-12px text-[var(--text-secondary)]"
                      triggerClassName="hover:bg-[var(--bg-hover)]"
                      panelClassName="space-y-2 border-t border-[var(--border-subtle)] px-3.5 py-2.5"
                      header={
                        <>
                          <span className="flex min-w-0 items-center gap-2">
                            <Sparkles aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            <span className="truncate font-medium text-[var(--text-primary)]">
                              {msg.actionCards[0]?.title || (isZh ? '自动编排推进' : 'Wave orchestration')}
                            </span>
                          </span>
                          {hasDetails && (isOpen ? (
                            <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          ) : (
                            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                          ))}
                        </>
                      }
                      panel={hasDetails ? (
                        <>
                          <ToolStepsTrace steps={steps} />
                          <MarkdownView content={msg.content}
                            className="text-ui-12-5px leading-relaxed text-[var(--text-secondary)]" />
                        </>
                      ) : null}
                    /></div>
                  );
                }

                // Flagship Borderless Assistant Message (Claude / Codex Style)
                const number = ++replyNumber;
                const isLast = msg.id === lastAssistantId;
                const shortModel = msg.model ? msg.model.split('/').pop() : undefined;
                const costStr = formatCostUsd(msg.usage?.costUsd);

                return (
                  <ContextActionGroup key={msg.id} data-chat-reading-anchor={msg.id} className="space-y-2">
                    <div className="flex items-center gap-2">
                      <OrkevaMark size={18} className="shrink-0" />
                      <span className="text-ui-12px font-semibold tracking-tight text-[var(--text-primary)]">
                        Orkeva
                      </span>
                      {msg.completion === 'cancelled' && <span className="rounded-full bg-[var(--bg-hover)] px-2 py-0.5 text-ui-10-5px text-[var(--text-muted)]">{isZh ? '生成已取消 · 部分回复' : 'Cancelled · Partial reply'}</span>}
                      {shortModel && (
                        <span className="rounded-full bg-[var(--bg-hover)] px-2 py-0.5 font-mono text-ui-10-5px text-[var(--text-muted)]">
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
                      replyNumber={number}
                      content={msg.content}
                      className={
                        standalone
                          ? 'text-ui-14-5px leading-[1.75] text-[var(--text-primary)]'
                          : 'text-ui-13px leading-[1.65] text-[var(--text-primary)]'
                      }
                    />

                    {msg.actionCards.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        {msg.actionCards.map((card) => (
                          <ActionButton label={card.title} variant="plain" icon={<ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition group-hover/card:text-[var(--text-primary)]" />} iconPosition="after"
                            key={card.id}
                            type="button"
                            onClick={() => handleActionCardClick(card)}
                            className="group/card flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-left transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)]"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--accent)]">
                                {card.kind === 'node_forked' ? (
                                  <GitBranch aria-hidden="true" className="h-3.5 w-3.5" />
                                ) : (
                                  <Layers aria-hidden="true" className="h-3.5 w-3.5" />
                                )}
                              </span>
                              <div className="min-w-0">
                                <div className="truncate text-ui-12-5px font-medium text-[var(--text-primary)]">
                                  {card.title}
                                </div>
                                <div className="truncate text-ui-11px text-[var(--text-muted)]">
                                  {card.detail}
                                </div>
                              </div>
                            </div>

                          </ActionButton>
                        ))}
                      </div>
                    )}

                    {/* Calm Message Action & Telemetry Bar */}
                    <div className="flex items-center justify-between gap-3 pt-0.5">
                      <div className="flex items-center gap-0.5">
                        <IconButton size="xs" visibility={isLast ? 'always' : 'contextual'} touchTarget="comfortable"
                          label={isZh ? '复制回复' : 'Copy reply'}
                          aria-label={isZh ? `复制第 ${number} 条回复` : `Copy reply ${number}`}
                          icon={copiedId === msg.id ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                          onClick={() => handleCopy(msg.id, msg.content)} />
                        <IconButton size="xs" visibility={isLast ? 'always' : 'contextual'} touchTarget="comfortable"
                          label={isZh ? '重新生成' : 'Regenerate'}
                          aria-label={isZh ? `重新生成第 ${number} 条回复` : `Regenerate reply ${number}`}
                          icon={<RotateCw className="h-3.5 w-3.5" />} disabled={msg.role !== 'assistant' || sendingMessage || historyBusy || instanceBlocked || chatRevision < 0}
                          onClick={event => handleRegenerate(msg, event.currentTarget)} />
                      </div>

                      <div className="tabular-nums flex items-center gap-1.5 font-mono text-ui-10-5px text-[var(--text-muted)]">
                        {msg.durationMs != null && msg.durationMs > 0 && (
                          <span>{formatDuration(msg.durationMs)}</span>
                        )}
                        {msg.usage && msg.usage.totalTokens > 0 && (
                          <span>· {formatTokens(msg.usage.totalTokens)}</span>
                        )}
                        {costStr && <span>· {costStr}</span>}
                      </div>
                    </div>
                  </ContextActionGroup>
                );
              })}

              {/* Live Streaming Assistant Turn (Thinking + Live Tool Steps + Live Text) */}
              {streamingEntries.map(([msgId, draft], index) => (
                <div key={msgId} data-chat-reading-anchor={msgId} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <OrkevaMark size={18} className="shrink-0" />
                    <span className="text-ui-12px font-semibold tracking-tight text-[var(--text-primary)]">
                      Orkeva
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-ui-10-5px font-medium text-[var(--accent)]">
                      <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--accent)]" />
                      {isZh ? '生成中' : 'Responding'}
                    </span>
                  </div>
                  {draft.thinking && (
                    <ThinkingDisclosure content={draft.thinking} streaming isZh={isZh} />
                  )}
                  <ToolStepsTrace steps={draft.toolSteps} live />
                  {draft.text && (
                    <div>
                      <MarkdownView
                        replyNumber={replyNumber + index + 1}
                        content={draft.text}
                        className={
                          standalone
                            ? 'text-ui-14-5px leading-[1.75] text-[var(--text-primary)]'
                            : 'text-ui-13px leading-[1.65] text-[var(--text-primary)]'
                        }
                      />
                      <span className="mt-1 inline-block h-3.5 w-1.5 animate-pulse rounded-xs bg-[var(--accent)]" />
                    </div>
                  )}
                </div>
              ))}

              {/* Subtle Pre-First-Token Waiting Pulse */}
              {sendingMessage && streamingEntries.length === 0 && (
                <div className="flex items-center gap-2 py-1 text-ui-12-5px text-[var(--text-muted)]">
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

      {/* Keep the composer in normal layout flow so its real wrapping and
          growing height define the history's usable bottom, in both surfaces.
          Only the Jump pill floats, anchored just above that actual footer. */}
      <div
        className={`relative z-10 shrink-0 ${standalone ? 'bg-[var(--bg-app)] px-6 pt-2 pb-5' : 'p-2.5 pt-1.5'}`}
        style={{
          // Block-size units are relative to this actual conversation
          // surface, not the window. Let the shared composer own overflow
          // instead of letting many attachments erase the reading viewport.
          '--composer-textarea-max-height': 'clamp(38px, 24cqh, 160px)',
          '--composer-attachments-max-height': 'clamp(36px, 18cqh, 110px)',
          '--composer-frame-max-height': 'max(64px, calc(100cqh - min(8rem, 30cqh)))',
        } as CSSProperties}
      >
        {!atBottom && (
          <div className="pointer-events-none absolute inset-x-0 bottom-full z-20 mb-1 flex justify-center">
            <ActionButton label={isZh ? '回到底部' : 'Jump to bottom'} variant="plain" icon={<ArrowDown className="h-3 w-3" />}
              type="button"
              onClick={() => {
                updateAtBottom(true);
                scrollToBottom();
              }}
              className="pointer-events-auto flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-1 text-ui-11-5px font-medium text-[var(--text-secondary)] shadow-[var(--shadow-popover)] transition hover:text-[var(--text-primary)]" />
          </div>
        )}
        <div className={standalone ? 'mx-auto w-full max-w-[740px]' : undefined}>
          <RichComposer
            projectId={activeProject?.id ?? null}
            taskModel={taskModel}
            taskProject={activeProject}
            showModeSelector
            onSubmit={handleSend}
            onOpenCanvas={handleOpenCanvas}
            onSpawnToolNode={(kind) => void handleSpawnToolNode(kind)}
            placeholder={
              isZh
                ? '继续对话，/ 调用指令，@ 引用仓库文件…'
                : 'Reply, / for commands, @ for files…'
            }
          />
        </div>
      </div>
      {historyConfirmation && <ConfirmDialog open
        title={historyConfirmation.kind === 'regenerate'
          ? (isZh ? '重新生成较早的回复？' : 'Regenerate earlier reply?')
          : (isZh ? '重发较早的消息？' : 'Resend earlier message?')}
        description={isZh
          ? `选定轮次将被替换，当前对话中的 ${historyConfirmation.later} 条后续消息将不再保留在当前记录中。确认后才会开始执行。`
          : `This replaces the selected turn and removes ${historyConfirmation.later} later messages from the current conversation. Generation starts only after confirmation.`}
        cancelLabel={t('common.cancel')}
        confirmLabel={historyConfirmation.kind === 'regenerate'
          ? (isZh ? '重新生成并替换后续' : 'Regenerate and replace later messages')
          : (isZh ? '重发并替换后续' : 'Resend and replace later messages')}
        returnFocus={historyConfirmation.opener}
        onConfirm={() => {
          if (pendingHistory.current !== historyConfirmation) return;
          closeHistoryConfirmation();
          void executeHistory(historyConfirmation);
        }}
        onClose={closeHistoryConfirmation} />}
    </div>
  );
}
