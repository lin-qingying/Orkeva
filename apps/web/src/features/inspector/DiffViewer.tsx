import { useMemo } from 'react';
import { FileCode2 } from 'lucide-react';

interface DiffFileBlock {
  path: string;
  additions: number;
  deletions: number;
  lines: Array<{ kind: 'hunk' | 'add' | 'del' | 'ctx'; text: string }>;
}

function parseUnifiedDiff(raw: string): DiffFileBlock[] {
  const blocks: DiffFileBlock[] = [];
  let current: DiffFileBlock | null = null;

  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const match = /^diff --git "?a\/.+?"? "?b\/(.+?)"?$/.exec(line.trim());
      current = { path: match?.[1] ?? line.replace('diff --git ', ''), additions: 0, deletions: 0, lines: [] };
      blocks.push(current);
      continue;
    }
    if (!current) continue;
    if (
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      continue;
    }
    if (line.startsWith('@@')) current.lines.push({ kind: 'hunk', text: line });
    else if (line.startsWith('+')) {
      current.additions++;
      current.lines.push({ kind: 'add', text: line });
    } else if (line.startsWith('-')) {
      current.deletions++;
      current.lines.push({ kind: 'del', text: line });
    } else {
      current.lines.push({ kind: 'ctx', text: line });
    }
  }
  return blocks;
}

export function DiffViewer({ diff }: { diff: string }) {
  const blocks = useMemo(() => parseUnifiedDiff(diff), [diff]);

  if (blocks.length === 0) {
    return (
      <pre className="overflow-x-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
        {diff}
      </pre>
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
              <span className="truncate font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                {block.path}
              </span>
            </div>
            <div className="tabular-nums flex shrink-0 items-center gap-1.5 font-mono text-[10.5px]">
              <span className="text-emerald-500">+{block.additions}</span>
              <span className="text-rose-500">-{block.deletions}</span>
            </div>
          </div>

          <div className="overflow-x-auto py-1 font-mono text-[11px] leading-[1.55]">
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
          </div>
        </div>
      ))}
    </div>
  );
}
