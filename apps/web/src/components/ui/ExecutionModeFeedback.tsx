import { ActionButton } from './ActionButton';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';

/** Mode is an execution precondition, not a merely optimistic preference. */
export function ExecutionModeFeedback() {
  const { locale } = useI18n();
  const zh = locale === 'zh-CN';
  const mode = useSettingsStore(s => s.executionMode);
  if (mode.phase === 'ready') return null;
  const error = mode.phase === 'failed' || mode.phase === 'read-error';
  const message = mode.phase === 'failed'
    ? (zh ? '执行模式未保存。发送已暂停，请重试或重新选择模式。' : 'Execution mode was not saved. Sending is paused. Retry or select a mode again.')
    : mode.phase === 'read-error'
      ? (zh ? '无法确认执行模式。请重试读取后发送。' : 'Unable to confirm execution mode. Retry loading before sending.')
      : mode.phase === 'saving'
        ? (zh ? '正在确认执行模式…' : 'Confirming execution mode…')
        : (zh ? '正在读取执行模式…' : 'Loading execution mode…');
  const retry = zh ? '重试执行模式' : 'Retry execution mode';
  return <div className="flex min-w-0 flex-wrap items-center gap-1 text-ui-11px">
    <span role={error ? 'alert' : 'status'} className={error ? 'text-rose-600 dark:text-rose-300' : 'text-[var(--text-muted)]'}>{message}</span>
    {error && <ActionButton label={retry} variant="ghost" size="xs" touchTarget="comfortable"
      onClick={() => {
        const state = useSettingsStore.getState();
        if (state.executionMode.phase === 'failed')
          void state.patchSettings({ canvas: { executionMode: state.executionMode.value } });
        else if (state.executionMode.phase === 'read-error') void state.loadSettings();
      }}>{retry}</ActionButton>}
  </div>;
}
