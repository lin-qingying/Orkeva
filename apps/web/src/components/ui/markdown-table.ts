export type TableAlignment = 'left' | 'center' | 'right' | null;

/** Split a GFM row before inline parsing. An odd run of backslashes escapes
 * a pipe, even inside a code span; an even run leaves a real separator.
 * Remove only the escape belonging to the pipe, leaving other escapes for
 * the inline parser. Only actual first/last separators delimit the row. */
export function splitTableRow(line: string): { cells: string[]; hasPipe: boolean } {
  const source = line.trim();
  const cells: string[] = [];
  let cell = '', slashes = 0, first = -1, last = -1;
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!;
    if (char === '|') {
      if (slashes % 2 === 1) {
        cell = cell.slice(0, -1) + '|';
      } else {
        if (first === -1) first = i;
        last = i;
        cells.push(cell.trim());
        cell = '';
      }
    } else {
      cell += char;
    }
    slashes = char === '\\' ? slashes + 1 : 0;
  }
  cells.push(cell.trim());
  if (first === 0) cells.shift();
  if (last !== -1 && last === source.length - 1) cells.pop();
  return { cells, hasPipe: first !== -1 };
}

export function tableHeader(headerLine: string, delimiterLine: string):
  { headers: string[]; alignments: TableAlignment[] } | undefined {
  if (!headerLine.includes('|') && !delimiterLine.includes('|')) return undefined;
  const header = splitTableRow(headerLine), delimiter = splitTableRow(delimiterLine);
  if ((!header.hasPipe && !delimiter.hasPipe) || header.cells.length === 0 ||
      header.cells.length !== delimiter.cells.length ||
      !delimiter.cells.every(cell => /^:?-+:?$/.test(cell))) return undefined;
  const alignments = delimiter.cells.map<TableAlignment>(cell =>
    cell.startsWith(':') ? (cell.endsWith(':') ? 'center' : 'left') : cell.endsWith(':') ? 'right' : null);
  return { headers: header.cells, alignments };
}

/** Body rows are owned by the header columns, not their accidental width. */
export function tableBodyRow(line: string, columns: number): string[] {
  const { cells } = splitTableRow(line);
  return Array.from({ length: columns }, (_, i) => cells[i] ?? '');
}
