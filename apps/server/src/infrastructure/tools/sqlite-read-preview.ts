import type { StatementSync } from 'node:sqlite';

const MAX_PREVIEW_ROWS = 200;
const MAX_ROWS_JSON_BYTES = 128 * 1024;

/**
 * Choose the bounded preview only for a known read-only subset. SQLite has
 * already prepared this statement. This is not a permission check or a general
 * SQL parser: PRAGMA, EXPLAIN and unknown forms stay on the old path.
 */
export function isOrdinaryReadQuery(stmt: StatementSync): boolean {
  const tokenPattern = /[ \t\r\n\f\v\uFEFF]+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:''|[^'])*'|"(?:[^"]|"")*"|\x60(?:\x60\x60|[^\x60])*\x60|\[[^\]]*\]|[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_$\u0080-\uFFFF]*|[\s\S]/y;
  const source = stmt.sourceSQL;
  const next = (): string | undefined => {
    for (let match = tokenPattern.exec(source); match; match = tokenPattern.exec(source)) {
      const token = match[0];
      if (/^[ \t\r\n\f\v\uFEFF]|^--|^\/\*/.test(token)) continue;
      return token.toUpperCase();
    }
    return undefined;
  };
  const isSelect = (token: string | undefined) => token === 'SELECT' || token === 'VALUES';
  const skipParentheses = (): boolean => {
    let depth = 1;
    for (let token = next(); token !== undefined; token = next()) {
      if (token === '(') depth++;
      if (token === ')' && --depth === 0) return true;
    }
    return false;
  };

  let first = next();
  while (first === ';') first = next();
  if (isSelect(first)) return true;
  if (first !== 'WITH') return false;

  let cte = next();
  if (cte === 'RECURSIVE') cte = next();
  while (cte && /^[A-Za-z_\u0080-\uFFFF'"\x60\[]/.test(cte)) {
    let token = next();
    if (token === '(') {
      if (!skipParentheses()) return false;
      token = next();
    }
    if (token !== 'AS') return false;
    token = next();
    if (token === 'NOT') {
      if (next() !== 'MATERIALIZED') return false;
      token = next();
    } else if (token === 'MATERIALIZED') {
      token = next();
    }
    if (token !== '(' || !skipParentheses()) return false;

    const command = next();
    if (command !== ',') return isSelect(command);
    cte = next();
  }
  return false;
}

function encodedRowBytes(values: unknown[], limit: number): number | undefined {
  let size = 2 + Math.max(0, values.length - 1); // brackets and commas
  if (size > limit) return;
  for (const value of values) {
    // Avoid creating a huge temporary JSON string to reject an oversized cell.
    const remaining = limit - size;
    if (
      (typeof value === 'string' && Buffer.byteLength(value) > remaining) ||
      (ArrayBuffer.isView(value) && value.byteLength > remaining)
    ) {
      return;
    }
    size += Buffer.byteLength(JSON.stringify(value) ?? 'null');
    if (size > limit) return;
  }
  return size;
}

export function readBoundedPreview(stmt: StatementSync): {
  columns: string[];
  rows: unknown[][];
  rowCount?: number;
  rowsTruncated?: true;
} {
  let columns: string[] = [];
  const rows: unknown[][] = [];
  let bytes = 2; // outer rows array
  for (const record of stmt.iterate()) {
    if (rows.length === MAX_PREVIEW_ROWS) return { columns, rows, rowsTruncated: true };
    if (rows.length === 0) columns = Object.keys(record);
    const row = columns.map((column) => record[column]);
    const separator = rows.length ? 1 : 0;
    const rowBytes = encodedRowBytes(row, MAX_ROWS_JSON_BYTES - bytes - separator);
    if (rowBytes === undefined) return { columns, rows, rowsTruncated: true };
    rows.push(row);
    bytes += rowBytes + separator;
  }
  return {
    columns: rows.length ? columns : stmt.columns().map((column) => column.name),
    rows,
    rowCount: rows.length,
  };
}
