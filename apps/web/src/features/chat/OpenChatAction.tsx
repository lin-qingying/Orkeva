import { MessageSquare } from 'lucide-react';
import { ActionButton } from '../../components/ui/ActionButton';
import { useLayoutStore } from '../../stores/layoutStore';
import { useI18n } from '../../subsystems/i18n';

export function OpenChatAction({ variant, size }: { variant: 'secondary' | 'ghost'; size: 'sm' | 'xs' }) {
  const { t } = useI18n();
  const open = useLayoutStore(state => state.assistantOpen);
  const setOpen = useLayoutStore(state => state.setAssistantOpen);
  const label = t('canvas.openChat');

  // The toggle shortcut performs this one-way action only while Chat is closed.
  return <ActionButton commandId="toggleAssistant" label={label} hintPlacement="below-end"
    variant={variant} size={size} disabled={open} onClick={() => setOpen(true)}>
    <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
    <span>{label}</span>
  </ActionButton>;
}
