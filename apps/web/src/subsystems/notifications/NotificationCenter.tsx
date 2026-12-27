import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { useNotificationStore, type AppNotification } from './notificationStore';

export function NotificationToast({ item, dismiss }: { item: AppNotification; dismiss: (id: string) => void }) {
  const { t } = useI18n();
  const scoped = item.canvasReadOnly;
  const announced = scoped || item.announce;
  const messageId = announced ? `${item.id}-message` : undefined;
  return (
    <div
      data-canvas-read-only-preview={scoped}
      className={`${scoped ? 'nokey ' : ''}pointer-events-auto flex max-w-[360px] items-center gap-2.5 rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] px-3.5 py-2.5 text-ui-12-5px text-[var(--text-primary)] shadow-[var(--shadow-popover)] backdrop-blur-xl`}
    >
      {item.kind === 'success' && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />}
      {item.kind === 'error' && <AlertCircle className="h-4 w-4 shrink-0 text-rose-500" />}
      {item.kind === 'warning' && <AlertCircle className="h-4 w-4 shrink-0 text-amber-500" />}
      {item.kind === 'info' && <Info className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />}
      <span id={messageId} role={announced ? (item.kind === 'error' ? 'alert' : 'status') : undefined}
        className={scoped ? 'min-w-0 flex-1 break-words leading-snug' : 'flex-1 leading-snug'}>{item.message}</span>

      {item.actionLabel && item.onAction && (
        <ActionButton label={item.actionLabel} variant="plain" size="auto" tooltip={false}
          aria-describedby={messageId}
          onClick={() => {
            item.onAction?.();
            dismiss(item.id);
          }}
          className="shrink-0 cursor-pointer rounded-md bg-[var(--bg-elevated)] px-2 py-0.5 text-ui-11-5px font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
        />
      )}

      <IconButton label={t('common.close')} size="xs" aria-describedby={messageId}
        icon={<X className="h-3.5 w-3.5" />} onClick={() => dismiss(item.id)} />
    </div>
  );
}

export function NotificationCenter() {
  const items = useNotificationStore((s) => s.items);
  const dismiss = useNotificationStore((s) => s.dismiss);

  if (items.length === 0) return null;

  return (
    <div className="pointer-events-none fixed top-14 right-4 z-[70] flex flex-col gap-2">
      {items.map((item) => <NotificationToast key={item.id} item={item} dismiss={dismiss} />)}
    </div>
  );
}
