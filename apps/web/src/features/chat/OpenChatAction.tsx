import { MessageSquare } from 'lucide-react';
import { ActionButton } from '../../components/ui/ActionButton';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';
import { invokeShortcutCommand } from '../../subsystems/keybindings/runtime';
import { claimAssistantActionFocus } from './assistant-view';

export function OpenChatAction({ variant, size }: { variant: 'secondary' | 'ghost'; size: 'sm' | 'xs' }) {
  const { t } = useI18n();
  const open = useLayoutStore(state => state.assistantOpen);
  const label = t('canvas.openChat');

  // The toggle shortcut performs this one-way action only while Chat is closed.
  return <ActionButton data-assistant-open-action="" commandId="toggleAssistant" label={label} hintPlacement="below-end"
    variant={variant} size={size} disabled={open} onClick={event => {
      if (useLayoutStore.getState().assistantOpen) return;
      claimAssistantActionFocus(event.currentTarget);
      void invokeShortcutCommand('toggleAssistant');
    }}>
    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
    <span>{label}</span>
  </ActionButton>;
}
