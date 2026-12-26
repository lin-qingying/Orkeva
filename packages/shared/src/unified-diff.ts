export interface DiffFileBlock {
  path: string;
  role: 'created' | 'deleted' | 'modified';
  additions: number;
  deletions: number;
  lines: Array<{ kind: 'hunk' | 'add' | 'del' | 'ctx'; text: string }>;
}

// Omitted counts mean one line; a zero count is a real empty side.
const hunkHeader = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: |$)/;

/** Parse ordinary git unified patches. Only hunk content contributes to
 * statistics. Keep other displayable records (e.g. rename/binary notices,
 * missing final newline or truncation) without interpreting them as edits. */
export function parseUnifiedDiff(raw: string): DiffFileBlock[] {
  const blocks: DiffFileBlock[] = [];
  let file: DiffFileBlock | undefined;
  let oldRemaining = 0;
  let newRemaining = 0;
  const records = raw.split(/\r?\n/);
  if (records.at(-1) === '') records.pop(); // final record terminator, not a line
  for (const text of records) {
    if (text.startsWith('diff --git ')) {
      const match = /^diff --git "?a\/.+?"? "?b\/(.+?)"?$/.exec(text);
      file = { path: match?.[1] ?? text.slice(11), role: 'modified', additions: 0, deletions: 0, lines: [] };
      blocks.push(file);
      oldRemaining = newRemaining = 0;
      continue;
    }
    if (!file) continue;
    const hunk = hunkHeader.exec(text);
    if (hunk) {
      oldRemaining = Number(hunk[1] ?? 1);
      newRemaining = Number(hunk[2] ?? 1);
      file.lines.push({ kind: 'hunk', text });
      continue;
    }
    if (oldRemaining || newRemaining) {
      if (text[0] === '-' && oldRemaining > 0) {
        oldRemaining--;
        file.deletions++;
        file.lines.push({ kind: 'del', text });
        continue;
      }
      if (text[0] === '+' && newRemaining > 0) {
        newRemaining--;
        file.additions++;
        file.lines.push({ kind: 'add', text });
        continue;
      }
      if (text[0] === ' ' && oldRemaining > 0 && newRemaining > 0) {
        oldRemaining--;
        newRemaining--;
      }
    } else if (text.startsWith('new file mode ')) {
      file.role = 'created';
      continue;
    } else if (text.startsWith('deleted file mode ')) {
      file.role = 'deleted';
      continue;
    } else if (text.startsWith('index ') || text.startsWith('--- ') || text.startsWith('+++ ')) {
      continue;
    }
    file.lines.push({ kind: 'ctx', text });
  }
  return blocks;
}
