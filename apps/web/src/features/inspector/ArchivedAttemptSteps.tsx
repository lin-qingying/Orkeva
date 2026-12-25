import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ActionButton } from '../../components/ui/ActionButton';
import type { Run, RunStep } from '@orkeva/shared';

type StepRow =
  | { kind: 'thinking' | 'text' }
  | { kind: 'tool'; status: Extract<RunStep, { kind: 'tool' }>['status'] };

type SavedSteps =
  | { state: 'unavailable' }
  | { state: 'empty' }
  | { state: 'ready'; identity: string; rows: StepRow[] };

/** Produce a read-only index of the selected archived run, not a copy of its step details. */
export function archivedAttemptSteps(scope: string, selectedRunId: string, run: Run | undefined): SavedSteps {
  if (!run || run.id !== selectedRunId || run.id.startsWith('run_preview_')
    || run.nodeId !== run.compiledContext.nodeId
    || !['completed', 'failed', 'stale'].includes(run.status)
    || typeof run.endedAt !== 'number' || !Number.isFinite(run.endedAt)
    || !Number.isFinite(run.startedAt) || run.startedAt > run.endedAt) {
    return { state: 'unavailable' };
  }
  if (!run.steps.length) return { state: 'empty' };

  const rows: StepRow[] = [];
  const stepIds: string[] = [];
  for (const step of run.steps) {
    stepIds.push(step.id);
    // A tool step can store the model's requested name even if the call was denied.
    // Never read that name or the arguments/preview in this archived index.
    rows.push(step.kind === 'tool' ? { kind: 'tool', status: step.status } : { kind: step.kind });
  }
  return {
    state: 'ready',
    identity: JSON.stringify([scope, run.id, run.startedAt, run.endedAt, run.status, stepIds, rows]),
    rows,
  };
}

export function ArchivedAttemptSteps({ scope, selectedRunId, run, isZh, allowLocalEscape }: {
  scope: string; selectedRunId: string; run: Run | undefined; isZh: boolean; allowLocalEscape: boolean;
}) {
  const id = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const saved = archivedAttemptSteps(scope, selectedRunId, run);
  const identity = saved.state === 'ready' ? saved.identity : null;
  const open = openedFor !== null && openedFor === identity;
  // Retire the old disclosure if its data is observed to disappear or change.
  // A restored snapshot needs its own explicit activation.
  useLayoutEffect(() => {
    if (openedFor !== null && openedFor !== identity) setOpenedFor(null);
  }, [identity, openedFor]);

  const unactionable = saved.state !== 'ready';
  const local = (zh: string, en: string) => isZh ? zh : en;
  const disclosureLabel = open ? local('收起这次执行的已存步骤', 'Hide saved steps for this run')
    : local('查看这次执行的已存步骤', 'View saved steps for this run');
  return (
    <div
      className="nokey space-y-1 rounded-md border border-[var(--border-subtle)] p-2"
      data-canvas-read-only-preview
      onKeyDown={(e) => {
        // Expanded Focus View uses the dialog's existing Escape priority.
        if (!allowLocalEscape || !open || e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        setOpenedFor(null);
        toggle.current?.focus();
      }}
    >
      <ActionButton
        ref={toggle}
        label={disclosureLabel}
        variant="plain"
        size="auto"
        tooltip={false}
        aria-expanded={open}
        aria-controls={id}
        aria-disabled={unactionable || undefined}
        aria-describedby={unactionable ? id + '-status' : undefined}
        onClick={() => {
          if (identity !== null) setOpenedFor((current) => current === identity ? null : identity);
        }}
        className="break-all text-left font-medium underline underline-offset-2 aria-disabled:opacity-60"
      />
      {unactionable && (
        <p id={id + '-status'} role="status">
          {saved.state === 'empty' ? local('这次执行没有已保存的步骤。', 'No steps were saved for this run.')
            : local('这次历史执行的步骤暂不可用。', 'Saved steps for this run are unavailable.')}
        </p>
      )}
      <section id={id} hidden={!open} aria-label={local('这次执行的已存步骤', 'Saved steps for this run')}>
        {open && saved.state === 'ready' && (
          <>
            <p className="break-all">{local('执行记录', 'Run')}: <code>{selectedRunId}</code></p>
            <p>{local('只显示步骤类型和记录的工具状态，不显示工具名称、正文、参数或文件路径。',
              'This view shows step types and recorded tool statuses, not tool names, text, arguments, or file paths.')}</p>
            <ol className="list-decimal space-y-0.5 pl-5">
              {saved.rows.map((step, index) => (
                <li key={index} className="break-all">
                  {step.kind === 'tool' ? (
                    <>
                      {local('工具步骤', 'Tool step')} · {step.status === 'ok' ? local('记录为成功', 'Recorded as successful')
                        : step.status === 'error' ? local('记录为失败', 'Recorded as failed')
                          : local('最后记录时仍在运行', 'Still running at last record')}
                    </>
                  ) : step.kind === 'thinking' ? local('思考步骤', 'Reasoning step') : local('文本步骤', 'Text step')}
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}
