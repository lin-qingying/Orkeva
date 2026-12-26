import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownView } from './MarkdownView';
import { parseMarkdownBlocks } from './markdown-blocks';

const join = (...lines: string[]) => lines.join('\n');
const ol = (start: number, ...items: string[]) => ({ kind: 'ol', start, items });
const paragraph = (text: string) => ({ kind: 'paragraph', text });

describe('Markdown top-level ordered list markers', () => {
  it('uses the first marker, and conventional sequential numbering thereafter', () => {
    expect(parseMarkdownBlocks(join('7. Inspect the image', '8. Send the summary', '19. Check the result', '1. Finish')))
      .toEqual([ol(7, 'Inspect the image', 'Send the summary', 'Check the result', 'Finish')]);
    expect(parseMarkdownBlocks(join('007) First', '0) Second', '00009) Third')))
      .toEqual([ol(7, 'First', 'Second', 'Third')]);
  });

  it('recognizes zero, 1–9 digit ASCII markers, up to three leading spaces, and actual whitespace', () => {
    expect(parseMarkdownBlocks(join('   0. Zero', '   000000001. One', '   999999999. Nine digits')))
      .toEqual([ol(0, 'Zero', 'One', 'Nine digits')]);
    expect(parseMarkdownBlocks(join('999999999) Maximum', '1)\tTabbed')))
      .toEqual([ol(999999999, 'Maximum', 'Tabbed')]);
    expect(parseMarkdownBlocks(join('7.', '8. ', '9.\t', '10. Content')))
      .toEqual([ol(7, '', '', '', 'Content')]);
  });

  it.each(['1234567890. Ten digits', '-1. Negative', '+1. Positive', '1.23 Decimal',
    '1.No separator', '1)No separator', '1.\u00a0NBSP', '１. Full width', '    7. Too indented', '\t7. Tab indented'])(
    'does not convert a non-top-level or invalid marker to an ordered list: %s', line => {
      expect(parseMarkdownBlocks(line)).toEqual([paragraph(line)]);
    });

  it('only starts an ordered list inside a paragraph if the marker is 1 and the item nonempty', () => {
    expect(parseMarkdownBlocks(join('A paragraph', '7. Not an interrupt', '0) Also text', '1.', 'Still paragraph')))
      .toEqual([paragraph(join('A paragraph', '7. Not an interrupt', '0) Also text', '1.', 'Still paragraph'))]);
    expect(parseMarkdownBlocks(join('A paragraph', '01) Actual start', '9) Continuation')))
      .toEqual([paragraph('A paragraph'), ol(1, 'Actual start', 'Continuation')]);
    expect(parseMarkdownBlocks(join('A paragraph', '', '7. New block', '9. Continuation')))
      .toEqual([paragraph('A paragraph'), ol(7, 'New block', 'Continuation')]);
  });

  it('continues compatible markers across blank lines, but never across a different block or delimiter', () => {
    expect(parseMarkdownBlocks(join('3. First', '', '6. Second', '8) Third', '2) Fourth', '', 'Paragraph',
      '', '9) Later list', '', '- bullet', '', '7) Last list', '## Heading')))
      .toEqual([ol(3, 'First', 'Second'), ol(8, 'Third', 'Fourth'), paragraph('Paragraph'), ol(9, 'Later list'),
        { kind: 'ul', items: ['bullet'] }, ol(7, 'Last list'), { kind: 'heading', level: 2, text: 'Heading' }]);
  });

  it('keeps numbered source in fenced code and distinguishes a blockquote and prose', () => {
    expect(parseMarkdownBlocks(join('7. **Actual**', '~~~txt', '0. Literal', '9) Literal again', '~~~',
      '> 4. quoted', '', 'Finish')))
      .toEqual([ol(7, '**Actual**'), { kind: 'code', lang: 'txt', content: join('0. Literal', '9) Literal again') },
        { kind: 'quote', text: '4. quoted' }, paragraph('Finish')]);
  });

  it('preserves CRLF and clearly treats non-marker continuation lines as separate top-level prose', () => {
    expect(parseMarkdownBlocks('0. Start\r\n1. Continue\r\nPlain prose\r\n\r\n2. New list'))
      .toEqual([ol(0, 'Start', 'Continue'), paragraph('Plain prose'), ol(2, 'New list')]);
  });

  it('renders native ordered-list start, implicit numbering, and inline semantics', () => {
    const html = renderToStaticMarkup(<MarkdownView content={join(
      '7. **Inspect**', '40. `literal`', '', '0) [Link](https://fixture.invalid)', '', '999999999. Last number'
    )} />);
    expect([...html.matchAll(/<ol[^>]+start="(\d+)"/g)].map(m => m[1])).toEqual(['7', '0', '999999999']);
    expect(html.match(/<li\b/g)).toHaveLength(4);
    expect(html).not.toMatch(/<li[^>]+value=/);
    expect(html).toContain('>Inspect</strong>');
    expect(html).toContain('>literal</code>');
    expect(html).toContain('href="https://fixture.invalid"');
  });
});
