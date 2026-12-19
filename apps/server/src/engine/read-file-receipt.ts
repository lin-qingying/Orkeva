import type { ToolResult } from '@orkeva/core';
import type { ReadFileReceipt } from '@orkeva/shared';

function record(value: unknown): Record<string, unknown> | undefined {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

/**
 * Projects the trusted built-in read_file result. Callers must authenticate the
 * registered definition, not its display name. This is pre-message-truncation
 * evidence and contains no paths, bodies, errors, fingerprints or timestamps.
 * The optional sink is for the separate automatic artifact list, not the manifest.
 */
export function readFileReceipt(result: ToolResult, onTextFile?: (reportedPath: string, index: number) => void): ReadFileReceipt {
  const data = record(result.data);
  if (!result.ok || result.guardRequired || !data) {
    return { outcome: 'no-confirmed-result', resourceVersion: 'not-recorded', items: [] };
  }
  const values = Array.isArray(data.results) ? data.results.slice(0, 12) : [data];
  if (values.length === 0) {
    return { outcome: 'no-confirmed-result', resourceVersion: 'not-recorded', items: [] };
  }
  return {
    outcome: 'returned-items',
    resourceVersion: 'not-recorded',
    items: values.map((value, index) => {
      const item = index + 1;
      const payload = record(value);
      if (!payload) return { item, outcome: 'unknown' };
      if (typeof payload.error === 'string') return { item, outcome: 'error' };
      if (payload.isBinary === true) return { item, outcome: 'binary-omitted' };
      if (payload.isBinary !== false || typeof payload.content !== 'string') return { item, outcome: 'unknown' };
      if (payload.content.length === 0) return { item, outcome: 'empty-range' };

      const { startLine, endLine, totalLines } = payload;
      // For the separate artifact list only: read_file numbers even the single
      // empty line of a zero-byte file. A selected blank line of a longer file
      // remains a meaningful range. Keep the original tool receipt unchanged below.
      const emptyFileDisplay = totalLines === 1 && startLine === 1 && endLine === 1 && payload.content === '1 | ';
      if (!emptyFileDisplay && typeof payload.path === 'string' && payload.path.length) onTextFile?.(payload.path, index);
      return positiveInteger(startLine) && positiveInteger(endLine) && startLine <= endLine &&
        positiveInteger(totalLines) && endLine <= totalLines
        ? { item, outcome: 'text', range: { startLine, endLine, partial: startLine > 1 || endLine < totalLines } }
        : { item, outcome: 'text' };
    }),
  };
}
