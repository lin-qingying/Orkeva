import { PanelLeftOpen } from 'lucide-react';
import { IconButton } from '../components/ui/ActionButton';
import { useLayoutStore } from '../stores/layoutStore';
import { useI18n } from '../subsystems/i18n';
import { invokeShortcutCommand } from '../subsystems/keybindings/runtime';

/** There is always a way back to the sidebar, including in the titleless welcome route. */
export function SidebarReveal() {
  const open = useLayoutStore(state => state.sidebarOpen);
  const { t } = useI18n();
  return open ? null : (
    <IconButton commandId="toggleSidebar" label={t('sidebar.expand')} aria-controls="workbench-sidebar"
      aria-expanded={false} icon={<PanelLeftOpen className="h-4 w-4" />}
      onClick={() => void invokeShortcutCommand('toggleSidebar')}
      hintPlacement="below-start" touchTarget="comfortable" />
  );
}
