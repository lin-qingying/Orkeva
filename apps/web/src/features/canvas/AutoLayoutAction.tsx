import { LayoutGrid, Loader2 } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { ActionButton } from '../../components/ui/ActionButton';
import { useGraphStore } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { invokeShortcutCommand } from '../../subsystems/keybindings/runtime';
import { currentExplicitAutoLayout, explicitAutoLayoutBusy } from './explicit-auto-layout';
import { isCurrentCanvasTaskVisit, type CanvasTaskVisit } from './canvas-task-visit';
import { useLayoutStore } from '../../stores/layoutStore';

export function AutoLayoutAction() {
  const { t } = useI18n();
  const operation = useGraphStore(currentExplicitAutoLayout);
  const hasNodes = useGraphStore(state => Boolean(state.graph?.nodes.length));
  const busy = explicitAutoLayoutBusy(operation);
  const toolbar = useRef<HTMLButtonElement>(null);
  const retryFocused = useRef<CanvasTaskVisit | null>(null);
  const retryVisible = operation?.phase === 'save-error' || Boolean(operation?.retrying);
  useLayoutEffect(() => {
    const from = retryFocused.current;
    const route = useLayoutStore.getState().route;
    if (!retryVisible && from && isCurrentCanvasTaskVisit(from, useGraphStore.getState()) &&
        route.kind === 'task' && route.taskId === from.taskId && document.activeElement === document.body) {
      toolbar.current?.focus({ preventScroll: true });
    }
    if (!retryVisible) retryFocused.current = null;
  }, [retryVisible]);
  const label = t('canvas.layout');
  return <>
    <ActionButton ref={toolbar} commandId="autoLayout" scope="canvas" label={label} variant="ghost" size="xs"
      icon={busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <LayoutGrid className="h-3.5 w-3.5" />}
      touchTarget="comfortable" aria-busy={busy || undefined} aria-disabled={busy || !hasNodes || undefined}
      onClick={() => void invokeShortcutCommand('autoLayout')} hintPlacement="above-end" className="relative aria-disabled:opacity-50" />
    {operation && <div className="absolute bottom-full right-0 mb-1.5 flex max-w-[min(20rem,calc(100vw-2rem))] flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-2 text-ui-11-5px shadow-[var(--shadow-popover)]">
      {busy ? <span role="status">{t(operation.phase === 'arranging' ? 'canvas.layoutArranging' : 'canvas.layoutSaving')}</span>
        : <span role="alert" className="text-rose-500 dark:text-rose-400">{t(operation.phase === 'save-error' ? 'canvas.layoutSaveUnconfirmed' : 'canvas.layoutArrangeFailed')}</span>}
      {retryVisible && <ActionButton size="xs" label={t('canvas.layoutRetrySave')} aria-disabled={busy || undefined}
        onFocus={() => { retryFocused.current = operation.origin; }} onBlur={() => { retryFocused.current = null; }}
        onClick={() => void useGraphStore.getState().retryExplicitAutoLayoutSave()} />}
    </div>}
  </>;
}
