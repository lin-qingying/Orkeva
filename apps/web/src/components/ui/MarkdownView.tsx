import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import { platformBridge } from '../../services/platform-bridge';
import { useI18n } from '../../subsystems/i18n';
import { ActionButton } from './ActionButton';
import { ScrollableReadingRegion } from './ScrollableReadingRegion';

import { inlineLinkReader } from './markdown-link';
import { parseMarkdownBlocks } from './markdown-blocks';

/** Retain the existing lightweight emphasis/link dialect, but parse code
 * spans with their actual delimiter length and process escapes only outside
 * code. A table's escaped pipe has already been unescaped by the row lexer. */
function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRe = /\\[!-/:-@[-`{-~]|`+|\*\*[^*\n]+\*\*|\[|\*[^*\n]+\*/g;
  const readLink = inlineLinkReader(text);
  const codeRuns = new Map<number, number[]>();
  for (const match of text.matchAll(/`+/g)) {
    const length = match[0].length;
    const positions = codeRuns.get(length) ?? [];
    positions.push(match.index!);
    codeRuns.set(length, positions);
  }
  // Exact maximal matching run. Binary search avoids repeatedly scanning
  // long replies containing many unmatched delimiters of different lengths.
  const nextCodeRun = (length: number, after: number): number | undefined => {
    const positions = codeRuns.get(length);
    if (!positions) return undefined;
    let lo = 0, hi = positions.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (positions[mid]! < after) lo = mid + 1;
      else hi = mid;
    }
    return positions[lo];
  };
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    const token = match[0]!;
    const link = token === '[' ? readLink(match.index) : undefined;
    if (token === '[' && !link) continue; // unmatched punctuation stays ordinary text
    if (match.index > lastIdx) nodes.push(<Fragment key={key++}>{text.slice(lastIdx, match.index)}</Fragment>);
    lastIdx = match.index + token.length;
    if (token.startsWith('\\')) {
      nodes.push(<Fragment key={key++}>{token.slice(1)}</Fragment>);
    } else if (token.startsWith('`')) {
      const close = nextCodeRun(token.length, lastIdx);
      if (close === undefined) {
        nodes.push(<Fragment key={key++}>{token}</Fragment>);
        continue;
      }
      let literal = text.slice(lastIdx, close).replace(/\n/g, ' ');
      if (literal.startsWith(' ') && literal.endsWith(' ') && /[^ ]/.test(literal)) literal = literal.slice(1, -1);
      lastIdx = close + token.length;
      tokenRe.lastIndex = lastIdx;
      nodes.push(
        <code key={key++} className="rounded bg-[var(--bg-elevated)] px-1 py-0.5 font-mono text-[0.9em] text-[var(--text-primary)]">
          {literal}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-[var(--text-primary)]">
          {renderInline(token.slice(2, -2))}
        </strong>,
      );
    } else if (link) {
      lastIdx = tokenRe.lastIndex = link.end;
      nodes.push(
        <a key={key++} href={link.href} target="_blank" rel="noopener noreferrer"
          className="text-[var(--accent)] underline underline-offset-2 hover:opacity-85">
          {renderInline(link.label)}
        </a>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key++} className="italic">{renderInline(token.slice(1, -1))}</em>);
    }
  }
  if (lastIdx < text.length) nodes.push(<Fragment key={key++}>{text.slice(lastIdx)}</Fragment>);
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
                        <th key={hi} scope="col" className="px-3 py-2" style={{ textAlign: block.alignments[hi] ?? undefined }}>
                          {renderInline(h)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  {block.rows.length > 0 && <tbody className="divide-y divide-[var(--border-subtle)]">
                    {block.rows.map((r, ri) => (
                      <tr key={ri} className="hover:bg-[var(--bg-hover)]">
                        {r.map((cell, ci) => (
                          <td key={ci} className="px-3 py-1.5 text-[var(--text-primary)]" style={{ textAlign: block.alignments[ci] ?? undefined }}>
                            {renderInline(cell)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>}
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
              <ol key={idx} start={block.start} className="list-inside list-decimal space-y-1 pl-1">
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
