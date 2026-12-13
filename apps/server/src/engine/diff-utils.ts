import type { ArtifactFile } from '@orkeva/shared';

interface DiffOp {
  kind: 'equal' | 'add' | 'del';
  line: string;
}

/**
 * Computes a line-level diff between `before` and `after` using LCS with a safe
 * cap for very large files so memory/CPU stay bounded.
 */
function diffLines(beforeLines: string[], afterLines: string[]): DiffOp[] {
  const n = beforeLines.length;
  const m = afterLines.length;

  // Guard against O(N*M) blowup on huge generated files
  if (n * m > 400_000) {
    const ops: DiffOp[] = [];
    for (const l of beforeLines) ops.push({ kind: 'del', line: l });
    for (const l of afterLines) ops.push({ kind: 'add', line: l });
    return ops;
  }

  // Trim common prefix and suffix to keep DP matrix tiny on typical single-hunk edits
  let prefix = 0;
  while (prefix < n && prefix < m && beforeLines[prefix] === afterLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < n - prefix &&
    suffix < m - prefix &&
    beforeLines[n - 1 - suffix] === afterLines[m - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = beforeLines.slice(prefix, n - suffix);
  const midB = afterLines.slice(prefix, m - suffix);
  const aLen = midA.length;
  const bLen = midB.length;

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ kind: 'equal', line: beforeLines[i]! });

  if (aLen === 0) {
    for (const line of midB) ops.push({ kind: 'add', line });
  } else if (bLen === 0) {
    for (const line of midA) ops.push({ kind: 'del', line });
  } else {
    const dp: Uint32Array[] = Array.from({ length: aLen + 1 }, () => new Uint32Array(bLen + 1));
    for (let i = aLen - 1; i >= 0; i--) {
      const row = dp[i]!;
      const nextRow = dp[i + 1]!;
      for (let j = bLen - 1; j >= 0; j--) {
        if (midA[i] === midB[j]) {
          row[j] = nextRow[j + 1]! + 1;
        } else {
          row[j] = nextRow[j]! >= row[j + 1]! ? nextRow[j]! : row[j + 1]!;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < aLen && j < bLen) {
      if (midA[i] === midB[j]) {
        ops.push({ kind: 'equal', line: midA[i]! });
        i++;
        j++;
      } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
        ops.push({ kind: 'del', line: midA[i]! });
        i++;
      } else {
        ops.push({ kind: 'add', line: midB[j]! });
        j++;
      }
    }
    while (i < aLen) ops.push({ kind: 'del', line: midA[i++]! });
    while (j < bLen) ops.push({ kind: 'add', line: midB[j++]! });
  }

  for (let i = n - suffix; i < n; i++) ops.push({ kind: 'equal', line: beforeLines[i]! });
  return ops;
}

function splitContentLines(content: string): string[] {
  if (!content) return [];
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

export interface FileDiffSummary {
  patch: string;
  file: ArtifactFile;
  insertions: number;
  deletions: number;
}

/**
 * Generates a standard Git-compatible unified diff for a single file strictly
 * comparing its pre-node content (`before === null` means newly created) vs
 * post-node content (`after === null` means deleted).
 */
export function buildUnifiedFileDiff(
  relPath: string,
  before: string | null,
  after: string | null,
  contextLines = 3,
): FileDiffSummary | null {
  const cleanPath = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (before === after) return null;

  const beforeLines = before === null ? [] : splitContentLines(before);
  const afterLines = after === null ? [] : splitContentLines(after);

  // Newly created file
  if (before === null && after !== null) {
    const header = [
      `diff --git a/${cleanPath} b/${cleanPath}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${cleanPath}`,
      `@@ -0,0 +1,${afterLines.length} @@`,
    ];
    const body = afterLines.map((l) => `+${l}`);
    return {
      patch: [...header, ...body].join('\n'),
      file: {
        path: cleanPath,
        additions: afterLines.length,
        deletions: 0,
        role: 'created',
      },
      insertions: afterLines.length,
      deletions: 0,
    };
  }

  // Deleted file
  if (before !== null && after === null) {
    const header = [
      `diff --git a/${cleanPath} b/${cleanPath}`,
      'deleted file mode 100644',
      `--- a/${cleanPath}`,
      '+++ /dev/null',
      `@@ -1,${beforeLines.length} +0,0 @@`,
    ];
    const body = beforeLines.map((l) => `-${l}`);
    return {
      patch: [...header, ...body].join('\n'),
      file: {
        path: cleanPath,
        additions: 0,
        deletions: beforeLines.length,
        role: 'deleted',
      },
      insertions: 0,
      deletions: beforeLines.length,
    };
  }

  // Modified file: compute hunked unified diff
  const ops = diffLines(beforeLines, afterLines);
  const changeIndices: number[] = [];
  let insertions = 0;
  let deletions = 0;

  ops.forEach((op, idx) => {
    if (op.kind !== 'equal') {
      changeIndices.push(idx);
      if (op.kind === 'add') insertions++;
      else deletions++;
    }
  });

  if (changeIndices.length === 0) return null;

  // Group changes into hunks separated by > 2 * contextLines equal lines
  const hunkRanges: Array<{ start: number; end: number }> = [];
  for (const idx of changeIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(ops.length - 1, idx + contextLines);
    const prev = hunkRanges[hunkRanges.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = Math.max(prev.end, end);
    } else {
      hunkRanges.push({ start, end });
    }
  }

  const lines: string[] = [
    `diff --git a/${cleanPath} b/${cleanPath}`,
    `--- a/${cleanPath}`,
    `+++ b/${cleanPath}`,
  ];

  for (const range of hunkRanges) {
    let oldStart = 1;
    let newStart = 1;
    for (let k = 0; k < range.start; k++) {
      const op = ops[k]!;
      if (op.kind === 'equal' || op.kind === 'del') oldStart++;
      if (op.kind === 'equal' || op.kind === 'add') newStart++;
    }
    let oldCount = 0;
    let newCount = 0;
    const hunkLines: string[] = [];
    for (let k = range.start; k <= range.end; k++) {
      const op = ops[k]!;
      if (op.kind === 'equal') {
        oldCount++;
        newCount++;
        hunkLines.push(` ${op.line}`);
      } else if (op.kind === 'del') {
        oldCount++;
        hunkLines.push(`-${op.line}`);
      } else {
        newCount++;
        hunkLines.push(`+${op.line}`);
      }
    }
    lines.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    lines.push(...hunkLines);
  }

  return {
    patch: lines.join('\n'),
    file: {
      path: cleanPath,
      additions: insertions,
      deletions,
      role: 'modified',
    },
    insertions,
    deletions,
  };
}
