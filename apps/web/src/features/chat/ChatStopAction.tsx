import { Square } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { useGraphStore } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { chatTurnOwner, useChatGenerationControl } from './chat-turn-control';
import type { ChatStopControl } from './chat-turn-owner';

export function ChatStopButton({ control, feedbackId }: { control: ChatStopControl; feedbackId: string }) {
  const zh = useI18n().locale === 'zh-CN';
  const { phase, target } = control;
  const label = phase === 'requested' ? (zh ? '已请求停止' : 'Stop requested') :
    phase === 'failed' ? (zh ? '停止请求尚未确认' : 'Stop request unconfirmed') : (zh ? '停止生成' : 'Stop generating');
  return <IconButton size="md" variant="primary" touchTarget="comfortable" label={label}
    icon={<Square className="h-3 w-3 fill-current" />} aria-busy={phase === 'pending' || undefined}
    aria-disabled={phase !== 'available' || undefined} aria-describedby={phase !== 'available' ? feedbackId : undefined}
    onClick={() => { if (phase === 'available') void chatTurnOwner.stop(target); }}
    className="!size-8 !rounded-full !p-0 aria-disabled:cursor-default aria-disabled:opacity-60" />;
}

export function ChatStopFeedback({ control, id }: { control: ReturnType<typeof useChatGenerationControl>; id: string }) {
  const zh = useI18n().locale === 'zh-CN';
  const stop = control.stop;
  if (stop?.phase === 'failed') return <div className="flex min-w-0 flex-wrap items-center gap-1 py-1 text-ui-11px">
    <p id={id} role="alert" className="min-w-0 flex-1 break-words text-rose-600 dark:text-rose-300">
      {zh ? '未能确认停止请求，生成可能仍在进行。' : 'The stop request could not be confirmed. Generation may still be running.'}
    </p>
    <ActionButton label={zh ? '重试停止请求' : 'Retry stop request'} variant="secondary" size="xs" touchTarget="comfortable"
      onClick={() => void chatTurnOwner.stop(stop.target)} />
  </div>;
  if (stop?.phase === 'pending' || stop?.phase === 'requested') return <p id={id} role="status" className="break-words py-1 text-ui-11px text-[var(--text-muted)]">
    {stop.phase === 'pending' ? (zh ? '正在发送停止请求…' : 'Sending stop request…')
      : (zh ? '已请求停止，正在等待生成结束。' : 'Stop requested. Waiting for generation to finish.')}
  </p>;
  if (control.unverified) return <div className="flex min-w-0 flex-wrap items-center gap-1 py-1 text-ui-11px">
    <p role={control.status === 'error' ? 'alert' : 'status'} className="min-w-0 flex-1 break-words text-[var(--text-muted)]">
      {control.status === 'error' ? (zh ? '无法确认当前生成状态。' : 'Could not verify the current generation.')
        : (zh ? '正在确认当前生成状态…' : 'Verifying the current generation…')}
    </p>
    {control.status === 'error' && <ActionButton label={zh ? '重试确认生成状态' : 'Retry generation status'} variant="secondary" size="xs"
      onClick={() => void useGraphStore.getState().syncChatActivity()} />}
  </div>;
  return null;
}
