import { Trash2 } from 'lucide-react';
import type { MouseEvent } from 'react';
import { ActionButton, IconButton, type ActionButtonProps } from '../../components/ui/ActionButton';
import { useGraphStore } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { executeEdgeCut } from './cut-edge-with-undo';
import { useEdgeActionPending } from './edge-action-lease';

type Props = Pick<ActionButtonProps, 'className' | 'size' | 'commandId' | 'scope' | 'shortcutDisabled' |
  'hintVariant' | 'hintPlacement' | 'aria-label'> & {
  edgeId: string;
  iconOnly?: boolean;
  iconClassName?: string;
  onActivate?: () => void;
};

/** All ordinary and fixed-review cut affordances share the target, busy,
 * feedback and history behavior, including the contextual icon. */
export function EdgeCutButton({ edgeId, iconOnly, iconClassName = 'h-3 w-3', onActivate, ...props }: Props) {
  const taskId = useGraphStore(s => s.activeTaskId);
  const pending = useEdgeActionPending(edgeId);
  const { t, locale } = useI18n();
  const label = t('canvas.cutEdge');
  const onClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!taskId || pending) return;
    onActivate?.();
    void executeEdgeCut(taskId, edgeId, label, locale === 'zh-CN').catch(error =>
      useNotificationStore.getState().notify(error instanceof Error ? error.message : label, { kind: 'error', announce: true }));
  };
  const common = { ...props, icon: <Trash2 className={iconClassName} />, disabled: pending,
    'aria-busy': pending || undefined, onClick };
  return iconOnly ? <IconButton {...common} label={label} tone="danger" /> : <ActionButton {...common} label={label} variant="danger" />;
}
