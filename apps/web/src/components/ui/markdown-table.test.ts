import { describe, expect, it } from 'vitest';
import { splitTableRow, tableHeader, tableBodyRow } from './markdown-table';
import { parseMarkdownBlocks } from './markdown-blocks';

const join = (...lines: string[]) => lines.join('\n');

describe('shared Markdown table row lexer', () => {
  it('uses escape parity, not code delimiter state, to identify real pipes', () => {
    expect(splitTableRow('| `draft\\|ready` | Dana |')).toEqual({ cells: ['`draft|ready`', 'Dana'], hasPipe: true });
    expect(splitTableRow('| `draft|ready` | Dana |').cells).toEqual(['`draft', 'ready`', 'Dana']);
    for (const n of [0, 1, 2, 3, 4, 5, 6]) {
      const slashes = '\\'.repeat(n);
      const row = splitTableRow('| A' + slashes + '|B | C |');
      expect(row.cells).toEqual(n % 2 ? ['A' + slashes.slice(1) + '|B', 'C'] : ['A' + slashes, 'B', 'C']);
    }
  });

  it('does not strip escaped first or last content pipes and retains empty interior cells', () => {
    expect(splitTableRow('\\|left | right\\|').cells).toEqual(['|left', 'right|']);
    expect(splitTableRow('  || middle ||  ').cells).toEqual(['', 'middle', '']);
    expect(splitTableRow('| left | right |').cells).toEqual(['left', 'right']);
    expect(splitTableRow('literal\\|only')).toEqual({ cells: ['literal|only'], hasPipe: false });
    expect(tableBodyRow('|', 2)).toEqual(['', '']);
  });

  it('validates equal header width and delimiter alignment, including single-column form', () => {
    expect(tableHeader('| Left\\|Header | Center | Right | Default |', ':-- | :-: | --: | --'))
      .toEqual({ headers: ['Left|Header','Center','Right','Default'], alignments: ['left','center','right',null] });
    expect(tableHeader('| Single |','| --- |')).toEqual({ headers: ['Single'], alignments: [null] });
    expect(tableHeader('| A | B |','| --- |')).toBeUndefined();
    expect(tableHeader('| A | B |','| --- | : bad |')).toBeUndefined();
    expect(tableHeader('| A | B |','| --- | : : |')).toBeUndefined();
    expect(tableHeader('Ordinary text','---')).toBeUndefined();
    expect(tableHeader('escaped\\|only','---')).toBeUndefined();
  });

  it('normalizes body cells to the header column count, never shifting the owner', () => {
    expect(tableBodyRow('only left', 2)).toEqual(['only left', '']);
    expect(tableBodyRow('| A | B | surplus |', 2)).toEqual(['A', 'B']);
    expect(tableBodyRow('| `draft\\|ready` | Dana |', 2)).toEqual(['`draft|ready`', 'Dana']);
  });
});

describe('Markdown table block ownership', () => {
  const table = { kind:'table', headers:['Filter','Owner'], alignments:['left','right'], rows:[['`draft|ready`','Dana'],['only one',''],['extra','owner']] };
  it('interrupts a preceding paragraph and stops before a heading, literal fence or blank', () => {
    const lines=join('Introduction','| Filter | Owner |','| :--- | ---: |','| `draft\\|ready` | Dana |','only one','| extra | owner | ignored |',
      '# Next heading','````md','| A | B |','| --- | --- |','| contents | literal |','````');
    expect(parseMarkdownBlocks(lines)).toEqual([
      {kind:'paragraph',text:'Introduction'},table,{kind:'heading',level:1,text:'Next heading'},
      {kind:'code',lang:'md',content:join('| A | B |','| --- | --- |','| contents | literal |')},
    ]);
  });
  it('stops before other existing top-level blocks and leaves mismatched tables literal', () => {
    expect(parseMarkdownBlocks(join('| A | B |','| --- | --- |','| x | y |','> quoted | line')))
      .toEqual([{kind:'table',headers:['A','B'],alignments:[null,null],rows:[['x','y']]},{kind:'quote',text:'quoted | line'}]);
    expect(parseMarkdownBlocks(join('| A | B |','| --- |','| x |'))).toEqual([{kind:'paragraph',text:join('| A | B |','| --- |','| x |')}]);
    expect(parseMarkdownBlocks(join('| A | B |','| --- | --- |','','ordinary paragraph')))
      .toEqual([{kind:'table',headers:['A','B'],alignments:[null,null],rows:[]},{kind:'paragraph',text:'ordinary paragraph'}]);
  });
});

it('ends the table at a legal ordered list but keeps text with an overlong numeric marker in its cell', () => {
  const blocks = parseMarkdownBlocks(['| Column | Owner |', '| --- | --- |', '1234567890. Identifier', '007) continued', '23) next'].join('\n'));
  expect(blocks.map(block => block.kind)).toEqual(['table', 'ol']);
  expect(blocks[0]).toMatchObject({ rows: [['1234567890. Identifier', '']] });
  expect(blocks[1]).toEqual({ kind: 'ol', start: 7, items: ['continued', 'next'] });
});
