import { useEffect, useRef } from 'react';
import type { ChatActionCard } from '@orkeva/shared';
import {
  ArrowUpRight,
  GitBranch,
  Layers,
  Paperclip,
  Pin,
  PinOff,
  X,
} from 'lucide-react';
import { Tooltip } from '../../components/ui/Tooltip';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { RichComposer } from './RichComposer';

/**
 * Graph Assistant Companion Drawer:
 * Independent conversational context that inspects and steers the live graph
 * without competing with the graph canvas as the single source of truth.
 */
export function AssistantDrawer() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const activeProject = useGraphStore((s) => s.activeProject);
  const messages = useGraphStore((s) => s.messages);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const selectEdge = useGraphStore((s) => s.selectEdge);
  const setSendingMessage = useGraphStore((s) => s.setSendingMessage);

  const assistantDocked = useLayoutStore((s) => s.assistantDocked);
  const setAssistantDocked = useLayoutStore((s) => s.setAssistantDocked);
  const setAssistantOpen = useLayoutStore((s) => s.setAssistantOpen);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleActionCardClick = (card: ChatActionCard) => {
    if (card.targetNodeIds[0]) selectNode(card.targetNodeIds[0]);
    else if (card.targetEdgeIds[0]) selectEdge(card.targetEdgeIds[0]);
  };

  const handleSend = async (payload: {
    content: string;
    model: string;
    attachments: Array<{ kind: 'file' | 'node'; label: string; value: string }>;
  }) => {
    if (!activeTaskId) return;
    setSendingMessage(true);
    try {
      await apiClient.sendChatMessage(activeTaskId, { ...payload, selectedNodeId });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to send', { kind: 'error' });
    } finally {
      setSendingMessage(false);
    }
  };

  return (
    <section className="flex h-full flex-col bg-[var(--bg-panel)]">
      {/* Companion Header */}
      <div className="flex h-[42px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
            {t('assistant.title')}
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Tooltip content={assistantDocked ? t('assistant.float') : t('assistant.dock')}>
            <button
              type="button"
              onClick={() => setAssistantDocked(!assistantDocked)}
              className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {assistantDocked ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            </button>
          </Tooltip>
          <Tooltip content={t('common.close')}>
            <button
              type="button"
              onClick={() => setAssistantOpen(false)}
              className="cursor-pointer rounded-md p-1 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Independent Assistant Conversation */}
      <div className="flex-1 overflow-y-auto px-3.5 py-4">
        {messages.length === 0 ? (
          <div className="py-10 text-center text-[12px] leading-relaxed text-[var(--text-muted)]">
            {t('assistant.empty')}
          </div>
        ) : (
          <div className="space-y-4">
            {messages.map((msg) => {
              const isUser = msg.role === 'user';
              return (
                <div key={msg.id} className={isUser ? 'flex justify-end' : 'space-y-2'}>
                  {isUser ? (
                    <div className="max-w-[88%] rounded-xl rounded-br-sm border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--text-primary)]">
                      {msg.attachments.length > 0 && (
                        <div className="mb-1.5 flex flex-wrap gap-1">
                          {msg.attachments.map((att) => (
                            <button
                              key={att.value}
                              type="button"
                              onClick={() => {
                                if (activeProject) {
                                  setFilePreview({ projectId: activeProject.id, path: att.value });
                                }
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                              <Paperclip className="h-2.5 w-2.5" />
                              {att.label}
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap">{msg.content}</div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="text-[12.5px] leading-[1.65] whitespace-pre-wrap text-[var(--text-primary)]">
                        {msg.content}
                      </div>

                      {msg.actionCards.length > 0 && (
                        <div className="space-y-1.5">
                          {msg.actionCards.map((card) => (
                            <button
                              key={card.id}
                              type="button"
                              onClick={() => handleActionCardClick(card)}
                              className="group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-left transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)]"
                            >
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                                  {card.kind === 'node_forked' ? (
                                    <GitBranch className="h-3 w-3" />
                                  ) : (
                                    <Layers className="h-3 w-3" />
                                  )}
                                </span>
                                <div className="min-w-0">
                                  <div className="truncate text-[12px] font-medium text-[var(--text-primary)]">
                                    {card.title}
                                  </div>
                                  <div className="truncate text-[11px] text-[var(--text-muted)]">
                                    {card.detail}
                                  </div>
                                </div>
                              </div>
                              <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] group-hover:text-[var(--text-primary)]" />
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Assistant Input */}
      <div className="border-t border-[var(--border-subtle)] p-2.5">
        <RichComposer
          projectId={activeProject?.id ?? null}
          onSubmit={handleSend}
          placeholder={t('composer.placeholderActive')}
        />
      </div>
    </section>
  );
}
