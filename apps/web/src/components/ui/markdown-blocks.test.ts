import { describe, expect, it } from 'vitest';
import { parseMarkdownBlocks } from './markdown-blocks';

const code = (lang: string, content: string) => ({ kind: 'code', lang, content });
const paragraph = (text: string) => ({ kind: 'paragraph', text });
const join = (...lines: string[]) => lines.join('\n');

describe('Markdown fenced code ownership', () => {
  it.each([4, 5])('uses the full opening delimiter length (%i backticks)', length => {
    const fence = '`'.repeat(length);
    const content = join('a real readme', '', '```ts', '  const x = 1;  ', '```', '', '### literal heading', '');
    expect(parseMarkdownBlocks(join('Before', fence + 'markdown title="README.md"', content, fence + '`\t ', 'After')))
      .toEqual([paragraph('Before'), code('markdown', content), paragraph('After')]);
  });

  it('treats shorter, different-character, and non-closing lines as literal content', () => {
    const content = join('```', '~~~~~~~', '````javascript', '````` trailing text', '    ````',
      '\t````', '````\u00a0', 'some ````', 'prefix ~~', '``', '**literal**', '<img src="invalid">');
    expect(parseMarkdownBlocks(join('````text', content, '   ``````  \t', 'After')))
      .toEqual([code('text', content), paragraph('After')]);
  });

  it('supports tilde fences with metadata, nested backticks and longer closing delimiters', () => {
    const body = join('# literal', '```ts', '  const y = 2;', '```', '~~~', '~~~~ more text');
    expect(parseMarkdownBlocks(join('Before', '~~~~ markdown title="literal `name`"', body, '~~~~~ \t', 'After')))
      .toEqual([paragraph('Before'), code('markdown', body), paragraph('After')]);
  });

  it('removes only the opening indentation while retaining relative indentation, blanks and trailing whitespace', () => {
    expect(parseMarkdownBlocks(join('   ```ts title="example.ts"', '     one  ', '  two', ' x', '', '    ', '   ```\t')))
      .toEqual([code('ts', join('  one  ', 'two', 'x', '', ' '))]);
    expect(parseMarkdownBlocks(join('  ```', '\tpartial tab\tcontent', ' \tmore', '  \tfull tab', '```')))
      .toEqual([code('', join('  partial tab\tcontent', '  more', '\tfull tab'))]);
    expect(parseMarkdownBlocks(join('```', '\tkeep tab', '  keep spaces  ', '```')))
      .toEqual([code('', join('\tkeep tab', '  keep spaces  '))]);
  });

  it('recognizes only legal top-level fence openers and keeps invalid marker lines in a paragraph', () => {
    const ordinary = join('Ordinary text', '``short', '    ```text', '\t~~~text', '```bad`info', 'inline ```', '~~~');
    // The final line is a valid empty unclosed tilde fence, unlike prior lines.
    expect(parseMarkdownBlocks(ordinary)).toEqual([
      paragraph(join('Ordinary text', '``short', '    ```text', '\t~~~text', '```bad`info', 'inline ```')),
      code('', ''),
    ]);
  });

  it('handles unclosed and empty fences, including streaming tail newlines', () => {
    const unclosed = join('line', '```ts', '~~~', '    indentation  ', '', '');
    expect(parseMarkdownBlocks(join('````md', unclosed))).toEqual([code('md', unclosed)]);
    expect(parseMarkdownBlocks(join('```', '```', '~~~', '', '~~~'))).toEqual([code('', ''), code('', '')]);
    expect(parseMarkdownBlocks('````text')).toEqual([code('text', '')]);
  });

  it('preserves the established LF body/copy contract for both LF and CRLF inputs', () => {
    expect(parseMarkdownBlocks('```ts\r\nline A  \r\n\r\nline B\r\n\r\n```\r\n'))
      .toEqual([code('ts', 'line A  \n\nline B\n')]);
    expect(parseMarkdownBlocks('```ts\rline A\rline B\r```')).toEqual([code('ts', 'line A\nline B')]);
  });

  it('interrupts adjacent paragraphs and tables at real fences, preserving surrounding block semantics', () => {
    const text = join('# Heading', 'Paragraph', '~~~txt title="pipe|example"', 'first', '~~~',
      '| A | B |', '| --- | --- |', '| C | D |', '```js title="pipe|name"', 'second', '```', '- item', 'Tail');
    expect(parseMarkdownBlocks(text)).toEqual([
      { kind: 'heading', level: 1, text: 'Heading' }, paragraph('Paragraph'), code('txt', 'first'),
      { kind: 'table', headers: ['A', 'B'], alignments: [null, null], rows: [['C', 'D']] }, code('js', 'second'),
      { kind: 'ul', items: ['item'] }, paragraph('Tail'),
    ]);
  });
});
