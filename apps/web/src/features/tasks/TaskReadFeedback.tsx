import { ActionButton } from '../../components/ui/ActionButton';
import { useGraphStore } from '../../stores/graphStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n } from '../../subsystems/i18n';

function ReadFeedback({ error, message, retryLabel, onRetry, className }: {
  error: boolean;
  message: string;
  retryLabel: string;
  onRetry: () => void;
  className: string;
}) {
  return <div className={className}>
    <span role={error ? 'alert' : 'status'}>{message}</span>
    {error && <ActionButton label={retryLabel} tooltip={false} variant="ghost" size="sm" onClick={onRetry} />}
  </div>;
}

/** A single list read owner: incomplete search and sidebar results share its receipt. */
export function TaskCollectionFeedback({ focusAfterRetry }: { focusAfterRetry(): void }) {
  const status = useTaskStore(s => s.loadStatus);
  const confirmed = useTaskStore(s => s.hasConfirmedList);
  const zh = useI18n().locale === 'zh-CN';
  if (status === 'ready' || status === 'refreshing') return null;
  const error = status === 'error';
  const message = error ? (confirmed
    ? (zh ? '无法刷新任务，正在显示上次确认的任务列表。' : 'Could not refresh tasks. Showing the last confirmed list.')
    : (zh ? '无法加载任务列表。' : 'Could not load tasks.'))
    : confirmed ? (zh ? '正在刷新任务…' : 'Refreshing tasks…') : (zh ? '正在加载任务…' : 'Loading tasks…');
  return <ReadFeedback error={error} message={message} retryLabel={zh ? '重试任务列表' : 'Retry task list'}
    className="flex flex-wrap items-center gap-1 px-2 py-1 text-xs text-[var(--text-secondary)]"
    onRetry={() => {
      const state = useTaskStore.getState();
      if (state.loadStatus !== 'error' || state.loading) return;
      focusAfterRetry();
      void state.loadTasks();
    }} />;
}

/** Cold failures must not mount an editable workspace; refresh failures retain it. */
export function TaskDetailFeedback({ taskId, background, focusAfterRetry }: {
  taskId: string;
  background?: boolean;
  focusAfterRetry(): void;
}) {
  const active = useGraphStore(s => s.activeTaskId);
  const visit = useGraphStore(s => s.getTaskVisit());
  const status = useGraphStore(s => s.taskReadStatus);
  const refresh = useGraphStore(s => s.taskRefreshStatus);
  const zh = useI18n().locale === 'zh-CN';
  if (background && (active !== taskId || status !== 'ready' || (refresh !== 'error' && refresh !== 'retrying'))) return null;
  const error = active === taskId && (background ? refresh === 'error' : status === 'error');
  const message = background ? (error
    ? (zh ? '无法刷新当前任务，已保留上次确认的内容。' : 'Could not refresh this task. The last confirmed content is retained.')
    : (zh ? '正在刷新当前任务…' : 'Refreshing this task…'))
    : error ? (zh ? '无法加载当前任务。' : 'Could not load this task.') : (zh ? '正在加载任务…' : 'Loading task…');
  return <ReadFeedback error={error} message={message} retryLabel={zh ? '重试当前任务' : 'Retry this task'}
    className={background ? 'flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1 text-xs'
      : 'm-auto flex max-w-[calc(100%-2rem)] flex-wrap items-center justify-center gap-2 rounded-lg border border-[var(--border-subtle)] p-3 text-sm text-[var(--text-secondary)]'}
    onRetry={() => {
      const state = useGraphStore.getState();
      if (state.activeTaskId !== taskId || state.getTaskVisit() !== visit ||
          (state.taskReadStatus !== 'error' && state.taskRefreshStatus !== 'error')) return;
      focusAfterRetry();
      state.retryTaskRead(taskId, visit);
    }} />;
}
