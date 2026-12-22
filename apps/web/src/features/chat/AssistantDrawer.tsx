import { Pin, PinOff, X } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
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
          <IconButton size="xs" label={assistantDocked ? t('assistant.float') : t('assistant.dock')}
            icon={assistantDocked ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            onClick={() => setAssistantDocked(!assistantDocked)} />
          <IconButton size="xs" commandId="toggleAssistant" hintPlacement="before" label={t('common.close')} icon={<X className="h-3.5 w-3.5" />}
            onClick={() => setAssistantOpen(false)} />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <ConversationFeed />
      </div>
    </section>
  );
}
