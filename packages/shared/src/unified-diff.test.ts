import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from './unified-diff.js';

describe('unified diff rendering and fallback statistics', () => {
  it('keeps header-looking code as edits after a hunk starts, including consecutive hunks', () => {
    const rows = ['diff --git a/db.sql b/db.sql', 'index 73..11 100644', '--- a/db.sql', '+++ b/db.sql',
      '@@ -1 +1 @@', '--- PREVIOUS_SQL_COMMENT', '+++ counter;', '@@ -7,2 +7,2 @@ section', ' context',
      '---- a/not-a-header', '+updated', '\\ No newline at end of file'];
    const [file] = parseUnifiedDiff(rows.join('\r\n') + '\r\n');
    expect(file).toMatchObject({ path: 'db.sql', role: 'modified', additions: 2, deletions: 2 });
    expect(file?.lines).toEqual(rows.slice(4).map((text, i) => ({
      kind: ['hunk', 'del', 'add', 'hunk', 'ctx', 'del', 'add', 'ctx'][i], text,
    })));
  });

  it('resets range counts at each file and uses zero ranges for creation and deletion', () => {
    const blocks = parseUnifiedDiff(['diff --git a/old file b/old file', 'deleted file mode 100644', '--- a/old file',
      '+++ /dev/null', '@@ -1 +0,0 @@', '--- /dev/null', '\\ No newline at end of file',
      'diff --git "a/new file" "b/new file"', 'new file mode 100644', '--- /dev/null', '+++ b/new file',
      '@@ -0,0 +1 @@', '+++ b/new file', 'diff --git a/end b/end', 'old mode 100644', 'new mode 100755'].join('\n'));
    expect(blocks.map(({ lines, ...summary }) => summary)).toEqual([
      { path: 'old file', role: 'deleted', additions: 0, deletions: 1 },
      { path: 'new file', role: 'created', additions: 1, deletions: 0 },
      { path: 'end', role: 'modified', additions: 0, deletions: 0 },
    ]);
    expect(blocks[2]?.lines.map(line => line.text)).toEqual(['old mode 100644', 'new mode 100755']);
  });

  it('shows binary/rename/truncation notices without counting non-hunk text or declared missing lines', () => {
    const [binary, renamed, cut] = parseUnifiedDiff(['diff --git a/file b/file', 'new file mode 100644',
      'Binary files /dev/null and b/file differ', 'diff --git a/old b/new', 'similarity index 100%',
      'rename from old', 'rename to new', 'diff --git a/f b/f', '+outside a hunk',
      '@@ -1,3 +1,2 @@', '-one', '\\ No newline at end of file', '+one', '... [truncated]'].join('\n'));
    expect(binary).toMatchObject({ role: 'created', additions: 0, deletions: 0,
      lines: [{ kind: 'ctx', text: 'Binary files /dev/null and b/file differ' }] });
    expect(renamed).toMatchObject({ path: 'new', additions: 0, deletions: 0 });
    expect(renamed?.lines.map(line => line.text)).toContain('rename to new');
    expect(cut).toMatchObject({ additions: 1, deletions: 1 });
    expect(cut?.lines.at(-1)).toEqual({ kind: 'ctx', text: '... [truncated]' });
  });

  it('leaves patches without git boundaries available to the raw reader', () => {
    expect(parseUnifiedDiff('raw preview\n--- a/file\n+++ b/file')).toEqual([]);
  });
});
