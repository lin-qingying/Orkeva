import { Pin, PinOff, X } from 'lucide-react';
import { Tooltip } from '../../components/ui/Tooltip';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { ConversationFeed } from './ConversationFeed';

/**
 * Graph Manager Companion Drawer (right-side floating or 50/50 docked split when viewing the canvas).
 * For borderless full-page No-Graph conversation, DesktopShell renders `<ConversationFeed standalone />` directly.
 */
export function AssistantDrawer() {
  const { t } = useI18n();
  const assistantDocked = useLayoutStore((s) => s.assistantDocked);
  const setAssistantDocked = useLayoutStore((s) => s.setAssistantDocked);
  const setAssistantOpen = useLayoutStore((s) => s.setAssistantOpen);

  return (
    <section className="flex h-full flex-col bg-[var(--bg-panel)]">
      {/* Compact Companion Drawer Header */}
      <div className="flex h-[42px] shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5">
        <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
          {t('assistant.title')}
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

      <div className="min-h-0 flex-1 overflow-hidden">
        <ConversationFeed />
      </div>
    </section>
  );
}
