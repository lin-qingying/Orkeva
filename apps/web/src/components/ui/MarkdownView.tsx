import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { platformBridge } from '../../services/platform-bridge';
import { useI18n } from '../../subsystems/i18n';
import { ActionButton } from './ActionButton';
import { ScrollableReadingRegion } from './ScrollableReadingRegion';

type Block =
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

function parseMarkdownBlocks(raw: string): Block[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Fenced code block (supports optional info string like ```ts title="foo.ts")
    const fence = /^```([^\n]*)$/.exec(line.trim());
    if (fence) {
      const lang = (fence[1] ?? '').trim().split(/\s+/)[0] ?? '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: 'code', lang, content: codeLines.join('\n') });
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
      while (i < lines.length && lines[i]!.trim() !== '' && lines[i]!.includes('|')) {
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
        (!lines[i]!.trim().startsWith('```') &&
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

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  // Matches `inline code`, **bold**, [label](https://...), or *italic*
  const tokenRe = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*[^*\n]+\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(<Fragment key={key++}>{text.slice(lastIdx, match.index)}</Fragment>);
    }
    const token = match[0]!;
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[0.9em] text-[var(--text-primary)]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[var(--text-primary)]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('[') && token.endsWith(')')) {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      if (m) {
        nodes.push(
          <a
            key={key++}
            href={m[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[var(--accent)] underline underline-offset-2 hover:opacity-85"
          >
            {m[1]}
          </a>,
        );
      } else {
        nodes.push(<Fragment key={key++}>{token}</Fragment>);
      }
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIdx = match.index + token.length;
  }

  if (lastIdx < text.length) {
    nodes.push(<Fragment key={key++}>{text.slice(lastIdx)}</Fragment>);
  }
  return nodes;
}

function CodeBlock({ lang, content, number, replyNumber, artifactTarget }: {
  lang: string; content: string; number: number; replyNumber?: number; artifactTarget?: string;
}) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const [copied, setCopied] = useState(false);
  const label = isZh ? (copied ? '已复制' : '复制') : (copied ? 'Copied' : 'Copy');
  const source = replyNumber !== undefined
    ? (isZh ? `第 ${replyNumber} 条回复` : `reply ${replyNumber}`)
    : artifactTarget;
  const target = isZh
    ? (source ? `${source}中的` : '') + `第 ${number} 个代码块`
    : ` code block ${number}` + (source ? ` in ${source}` : '');

  const handleCopy = () => {
    void platformBridge.copyText(content).then((ok) => {
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      }
    });
  };

  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)]">
      <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1">
        <span className="font-mono text-ui-10px text-[var(--text-muted)]">{lang || (isZh ? '代码' : 'code')}</span>
        <ActionButton variant="ghost" size="xs" label={label} aria-label={label + target}
          onClick={handleCopy}>
          {copied ? (
            <Check aria-hidden="true" className="h-2.5 w-2.5 text-emerald-500" />
          ) : (
            <Copy aria-hidden="true" className="h-2.5 w-2.5" />
          )}
          <span>{label}</span>
        </ActionButton>
      </div>
      <ScrollableReadingRegion label={(isZh ? '阅读' : 'Read') + target} resetKey={target}>
        <pre className="p-2.5 font-mono text-ui-11px leading-[1.55] text-[var(--text-secondary)]">
          <code>{content}</code>
        </pre>
      </ScrollableReadingRegion>
    </div>
  );
}

export function MarkdownView({
  content,
  replyNumber,
  artifactTarget,
  className = 'text-ui-12-5px leading-[1.65] text-[var(--text-primary)]',
}: {
  content: string;
  /** Visible reply ordinal for code-copy actions in a conversation. */
  replyNumber?: number;
  /** Visible canvas card target for code-copy actions; never its path or internal ID. */
  artifactTarget?: string;
  className?: string;
}) {
  const blocks = useMemo(() => parseMarkdownBlocks(content), [content]);
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const source = replyNumber !== undefined ? (isZh ? `第 ${replyNumber} 条回复` : `reply ${replyNumber}`) : artifactTarget;
  const headings = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const;
  let codeNumber = 0, tableNumber = 0;

  return (
    <div className={`space-y-2 break-words ${className}`}>
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'code':
            return <CodeBlock key={idx} lang={block.lang} content={block.content} number={++codeNumber}
              replyNumber={replyNumber} artifactTarget={artifactTarget} />;
          case 'heading': {
            const Heading = headings[block.level - 1]!;
            return (
              <Heading
                key={idx}
                className={`font-semibold text-[var(--text-primary)] ${
                  block.level <= 2 ? 'text-ui-13-5px pt-1' : 'text-ui-12-5px pt-0.5'
                }`}
              >
                {renderInline(block.text)}
              </Heading>
            );
          }
          case 'hr':
            return <hr key={idx} className="my-2 border-t border-[var(--border-subtle)]" />;
          case 'table': {
            const number = ++tableNumber;
            const label = isZh ? `阅读${source ? source + '中的' : ''}第 ${number} 个表格`
              : `Read table ${number}${source ? ' in ' + source : ''}`;
            return (
              <ScrollableReadingRegion key={idx} label={label} resetKey={label}
                className="my-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]"
              >
                <table className="w-full text-left text-ui-12px">
                  <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-ui-11px font-medium text-[var(--text-secondary)]">
                    <tr>
                      {block.headers.map((h, hi) => (
                        <th key={hi} className="px-3 py-2">
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {block.rows.map((r, ri) => (
                      <tr key={ri} className="hover:bg-[var(--bg-hover)]">
                        {r.map((cell, ci) => (
                          <td key={ci} className="px-3 py-1.5 text-[var(--text-primary)]">
                            {renderInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollableReadingRegion>
            );
          }
          case 'quote':
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-[var(--border-strong)] pl-2.5 text-[var(--text-secondary)]"
              >
                {renderInline(block.text)}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={idx} className="list-disc space-y-1 pl-4">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInline(item)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="list-decimal space-y-1 pl-4">
                {block.items.map((item, j) => (
                  <li key={j}>{renderInline(item)}</li>
                ))}
              </ol>
            );
          case 'paragraph':
            return (
              <p key={idx} className="whitespace-pre-wrap">
                {renderInline(block.text)}
              </p>
            );
        }
      })}
    </div>
  );
}
