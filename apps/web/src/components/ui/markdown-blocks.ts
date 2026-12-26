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
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'hr' }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'quote'; text: string }
  | { kind: 'paragraph'; text: string };

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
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

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[i + 1]!)
    ) {
      const headers = splitTableRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && !openingFence(lines[i]!) && lines[i]!.trim() !== '' && lines[i]!.includes('|')) {
        rows.push(splitTableRow(lines[i]!));
        i++;
      }
      blocks.push({ kind: 'table', headers, rows });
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

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    // Paragraph (stop at next structural block; always guarantee forward progress)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      (paraLines.length === 0 ||
        (!openingFence(lines[i]!) &&
          !/^(#{1,6})\s+/.test(lines[i]!) &&
          !/^\s*[-*•]\s+/.test(lines[i]!) &&
          !/^\s*\d+\.\s+/.test(lines[i]!) &&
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
