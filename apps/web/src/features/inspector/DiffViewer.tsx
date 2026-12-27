import { useMemo } from 'react';
import { FileCode2 } from 'lucide-react';
import { parseUnifiedDiff } from '@orkeva/shared';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { useI18n } from '../../subsystems/i18n';

export function DiffViewer({ diff }: { diff: string }) {
  const { t } = useI18n();
  const blocks = useMemo(() => parseUnifiedDiff(diff), [diff]);

  if (blocks.length === 0) {
    return (
      <ScrollableReadingRegion label={t('changes.diffContent')} resetKey={diff} className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-ui-11px leading-relaxed text-[var(--text-secondary)]">
        <pre>{diff}</pre>
      </ScrollableReadingRegion>
    );
  }

  return (
    <div className="space-y-2.5">
      {blocks.map((block, idx) => (
        <div
          key={`${block.path}-${idx}`}
          className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
        >
          <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate font-mono text-ui-11-5px font-medium text-[var(--text-primary)]">
                {block.path}
              </span>
            </div>
            <div className="tabular-nums flex shrink-0 items-center gap-1.5 font-mono text-ui-10-5px">
              <span className="text-emerald-500">+{block.additions}</span>
              <span className="text-rose-500">-{block.deletions}</span>
            </div>
          </div>

          <ScrollableReadingRegion label={t('changes.fileDiffContent', { file: block.path })} resetKey={diff} className="py-1 font-mono text-ui-11px leading-[1.55]">
            {block.lines.map((line, i) => {
              const style =
                line.kind === 'hunk'
                  ? { background: 'var(--diff-hunk-bg)', color: 'var(--diff-hunk-fg)' }
                  : line.kind === 'add'
                    ? { background: 'var(--diff-add-bg)', color: 'var(--diff-add-fg)' }
                    : line.kind === 'del'
                      ? { background: 'var(--diff-del-bg)', color: 'var(--diff-del-fg)' }
                      : undefined;
              return (
                <div
                  key={i}
                  style={style}
                  className="whitespace-pre px-3 text-[var(--text-secondary)]"
                >
                  {line.text || ' '}
                </div>
              );
            })}
          </ScrollableReadingRegion>
        </div>
      ))}
    </div>
  );
}
