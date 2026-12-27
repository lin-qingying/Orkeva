import { tableBodyRow, tableHeader, type TableAlignment } from './markdown-table';

interface Fence {
  marker: '`' | '~';
  length: number;
  indent: number;
  lang: string;
}

// MarkdownView supports top-level Markdown blocks. Fences permit up to three
// leading spaces, a run of >=3 identical markers, and optional info metadata.
// A backtick opener cannot itself contain a backtick in its info string.
function openingFence(line: string): Fence | undefined {
  const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return undefined;
  const indent = match[1]!, run = match[2]!, info = match[3]!;
  const marker = run[0] === '`' ? '`' : '~';
  if (marker === '`' && info.includes('`')) return undefined;
  return { marker, length: run.length, indent: indent.length, lang: info.trim().split(/\s+/)[0] ?? '' };
}

function closingFence(line: string, fence: Fence): boolean {
  const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
  return close !== undefined && close[0] === fence.marker && close.length >= fence.length;
}

function removeFenceIndent(line: string, indent: number): string {
  let removed = 0;
  while (removed < indent && line[removed] === ' ') removed++;
  // The opening indentation is <4 columns. A leading tab that crosses
  // its boundary consumes only the structural columns; keep the remainder
  // as spaces, and preserve every subsequent tab literally.
  if (removed < indent && line[removed] === '\t') return ' '.repeat(4 - indent) + line.slice(removed + 1);
  return line.slice(removed);
}

export type MarkdownBlock =
  | { kind: 'code'; lang: string; content: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'table'; headers: string[]; alignments: TableAlignment[]; rows: string[][] }
  | { kind: 'hr' }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; start: number; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'paragraph'; text: string };

// A table is a leaf block and stops at a blank line or another supported
// block structure. In particular, a pipe inside a fenced example is not a row.
function startsTableTerminatingBlock(line: string): boolean {
  return !line.trim() || Boolean(openingFence(line)) ||
    /^\s*([-*_])\1{2,}\s*$/.test(line) ||
    /^(#{1,6})\s+/.test(line) ||
    line.trimStart().startsWith('>') ||
    /^\s*[-*•]\s+/.test(line) ||
    Boolean(orderedListMarker(line));
}

function tableHeaderAt(lines: string[], index: number) {
  if (index + 1 >= lines.length || startsTableTerminatingBlock(lines[index]!)) return undefined;
  return tableHeader(lines[index]!, lines[index + 1]!);
}

interface OrderedListMarker {
  start: number;
  delimiter: '.' | ')';
  text: string;
}

// MarkdownView is a top-level, single-line-item reader, not a nested list
// parser. Recognize CommonMark's ordered marker syntax (1–9 ASCII digits,
// . or ), up to three leading spaces, ASCII space/tab or end of line).
// Leading zeroes and the number 0 are legal. The first marker sets the
// list start; subsequent markers are conventional sequential numbering.
function orderedListMarker(line: string): OrderedListMarker | undefined {
  const match = /^ {0,3}([0-9]{1,9})([.)])(?:[ \t]+(.*)|$)/.exec(line);
  if (!match) return undefined;
  return {
    start: Number(match[1]),
    delimiter: match[2] === '.' ? '.' : ')',
    text: match[3] ?? '',
  };
}

// A non-1 ordered marker or an empty item cannot interrupt a paragraph.
// At a new block either marker is accepted, including starts such as 0 or 7.
function orderedListInterruptsParagraph(line: string): boolean {
  const marker = orderedListMarker(line);
  return marker?.start === 1 && marker.text.length > 0;
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Only a legal opening fence establishes the delimiter and its length.
    const fence = openingFence(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closingFence(lines[i]!, fence)) {
        // Remove at most the opening fence's indentation, leaving relative
        // indentation, whitespace-only lines, and trailing spaces intact.
        codeLines.push(removeFenceIndent(lines[i]!, fence.indent));
        i++;
      }
      if (i < lines.length) i++;
      // Keep the existing copy contract: line breaks inside the body belong
      // to the code, but the structural separator before a closing fence
      // does not. A deliberate final blank line (or EOF newline) survives.
      blocks.push({ kind: 'code', lang: fence.lang, content: codeLines.join('\n') });
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push({ kind: 'hr' });
      i++;
      continue;
    }

    // GFM table: require matching header and delimiter column counts.
    const table = tableHeaderAt(lines, i);
    if (table) {
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && !startsTableTerminatingBlock(lines[i]!)) {
        rows.push(tableBodyRow(lines[i]!, table.headers.length));
        i++;
      }
      blocks.push({ kind: 'table', ...table, rows });
      continue;
    }

    // Heading (handle empty trailing-space headings safely without infinite loops)
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const text = heading[2]!.trim();
      if (text) {
        blocks.push({ kind: 'heading', level: heading[1]!.length, text });
      }
      i++;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith('> ')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('> ')) {
        qLines.push(lines[i]!.trimStart().slice(2));
        i++;
      }
      blocks.push({ kind: 'quote', text: qLines.join('\n') });
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    // Ordered list. Different marker styles begin different lists; blank
    // lines between otherwise compatible single-line items don't restart
    // numbering. Other blocks retain their own parsing/precedence.
    const ordered = orderedListMarker(line);
    if (ordered) {
      const items: string[] = [];
      while (i < lines.length) {
        const marker = orderedListMarker(lines[i]!);
        if (!marker || marker.delimiter !== ordered.delimiter) break;
        items.push(marker.text);
        i++;
        let next = i;
        while (next < lines.length && !lines[next]!.trim()) next++;
        if (next > i && next < lines.length &&
            orderedListMarker(lines[next]!)?.delimiter === ordered.delimiter) i = next;
      }
      blocks.push({ kind: 'ol', start: ordered.start, items });
      continue;
    }

    // Paragraph (stop at next structural block; always guarantee forward progress)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      (paraLines.length === 0 ||
        (!openingFence(lines[i]!) &&
          !tableHeaderAt(lines, i) &&
          !/^(#{1,6})\s+/.test(lines[i]!) &&
          !/^\s*[-*•]\s+/.test(lines[i]!) &&
          !orderedListInterruptsParagraph(lines[i]!) &&
          !lines[i]!.trimStart().startsWith('> ')))
    ) {
      paraLines.push(lines[i]!);
      i++;
    }
    if (paraLines.length === 0) {
      i++;
      continue;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}
