import type { ChatToolStep } from '@orkeva/shared';
import { CheckCircle2, Loader2, XCircle, type LucideIcon } from 'lucide-react';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';

const statusPresentation: Record<ChatToolStep['status'], {
  Icon: LucideIcon;
  label: TranslationKey;
  tone: string;
}> = {
  running: { Icon: Loader2, label: 'toolStep.running', tone: 'text-[var(--accent)]' },
  ok: { Icon: CheckCircle2, label: 'toolStep.succeeded', tone: 'text-emerald-500' },
  error: { Icon: XCircle, label: 'toolStep.failed', tone: 'text-rose-500' },
};

/** One concise status in the surrounding disclosure name or static text.
 * The icon is decorative and the label is not a separate live announcement. */
export function ToolStepStatus({ status, live, size = 'compact', className = '' }: {
  status: ChatToolStep['status']; live: boolean; size?: 'compact' | 'regular'; className?: string;
}) {
  const { t } = useI18n();
  const presentation = statusPresentation[status];
  if (!presentation) return null;
  const { Icon, label, tone } = presentation;
  // An interrupted run or turn can persist a running step. Only a live
  // source may claim that it is currently running.
  const running = status === 'running';
  const runningLive = running && live;
  return (
    <span className={'inline-flex shrink-0 items-center ' + className}>
      <Icon aria-hidden="true" className={[size === 'regular' ? 'h-3.5 w-3.5' : 'h-3 w-3', 'shrink-0', runningLive ? 'animate-spin' : '', tone].join(' ')} />
      <span className="sr-only">{t(running && !live ? 'toolStep.recordedRunning' : label)}</span>
    </span>
  );
}
