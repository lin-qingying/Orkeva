import { ActionButton } from '../../components/ui/ActionButton';
import { useGraphStore } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useChatTaskInstanceConflict } from './chat-task-instance-conflict';

/** One persistent recovery surface for composer, history, welcome handoff and
 * planning retry; known old drafts are deliberately not migrated. */
export function TaskInstanceConflictNotice() {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const task = useGraphStore(s => s.activeTask);
  const taskId = useGraphStore(s => s.activeTaskId);
  const visit = useGraphStore(s => s.getTaskVisit());
  const loading = useGraphStore(s => s.loadingTask);
  const blocked = useChatTaskInstanceConflict(task);
  if (!task || task.id !== taskId || !blocked) return null;
  const reopen = () => {
    const state = useGraphStore.getState();
    if (state.loadingTask || state.activeTaskId !== task.id || state.activeTask?.createdAt !== task.createdAt ||
        state.getTaskVisit() !== visit) return;
    void state.openTask(task.id, task.createdAt);
  };
  const label = isZh ? '重新打开任务' : 'Reopen task';
  return <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-default)] bg-[var(--bg-panel)] px-3 py-2">
    <p role="alert" className="min-w-0 flex-1 basis-48 break-words text-ui-12px text-[var(--text-primary)]">
      {isZh
        ? '任务实例已变更。原草稿仍在旧任务内，已禁止发送；如需保留其文本，请先手动复制。重新打开任务将加载新记录，不会移交或自动重发原草稿。'
        : 'This task was replaced. Sending is blocked and your previous draft remains in the old task. Copy any text you want to keep before reopening. Reopening loads the current record without transferring or resending the draft.'}
    </p>
    <ActionButton label={label} tooltip={false} size="sm" variant="secondary" disabled={loading} onClick={reopen}>
      <span>{label}</span>
    </ActionButton>
  </div>;
}
