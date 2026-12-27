import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MarkdownView } from './MarkdownView';

const markdown = ['A note', '', '```text', 'fixture body A', '```',
  '', 'Another paragraph', '', '```text', 'fixture body B', '```'].join('\n');

describe('Markdown code-copy action names', () => {
  it.each(['en-US', 'zh-CN'])('uses the visible document and code-block order, without affecting other views (%s)', language => {
    vi.stubGlobal('navigator', { language });
    try {
      const en = language === 'en-US';
      const docNames = (title: string) => [1, 2].map(number =>
        en ? `Copy code block ${number} in ${title}` : `复制${title}中的第 ${number} 个代码块`);
      const buttons = (html: string) => Array.from(html.matchAll(/<button\b[^>]+>/g), m => m[0]);
      const names = (html: string) => buttons(html).map(button => button.match(/aria-label="([^"]+)"/)?.[1]);
      const documents = renderToStaticMarkup(<>
        <MarkdownView artifactTarget="Alpine" content={markdown} />
        <MarkdownView artifactTarget="Beach" content={markdown} />
      </>);
      expect(names(documents)).toEqual([...docNames('Alpine'), ...docNames('Beach')]);
      expect(buttons(documents).every(button => button.includes(en ? 'data-tooltip-content="Copy"' : 'data-tooltip-content="复制"'))).toBe(true);
      expect(buttons(documents).join('')).not.toContain('fixture body');
      expect(names(renderToStaticMarkup(<MarkdownView content={markdown} />))).toEqual([1, 2].map(number =>
        en ? `Copy code block ${number}` : `复制第 ${number} 个代码块`));
      expect(names(renderToStaticMarkup(<MarkdownView content={markdown} replyNumber={3} />))).toEqual([1, 2].map(number =>
        en ? `Copy code block ${number} in reply 3` : `复制第 3 条回复中的第 ${number} 个代码块`));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Markdown reading semantics', () => {
  it('preserves native heading levels 1–6 and native code, table and link semantics inside the shared reading region', () => {
    const input = ['# One', '## Two', '### Three', '#### Four', '##### Five', '###### Six', '',
      '```ts', 'fixture <code>', '```', '', '| A | B |', '| -- | -- |', '| [nested](https://fixture.invalid) | C |'].join('\n');
    const html = renderToStaticMarkup(<MarkdownView content={input} replyNumber={1} />);
    for (const [index, name] of ['One','Two','Three','Four','Five','Six'].entries()) {
      const level = index + 1;
      expect(html).toMatch(new RegExp(`<h${level}[^>]*>${name}</h${level}>`));
    }
    expect(html.match(/data-reading-scroll-region/g)).toHaveLength(2);
    expect(html).toContain('<pre');
    expect(html).toContain('<code>fixture &lt;code&gt;</code>');
    expect(html).toContain('<table');
    expect(html).toContain('<th');
    expect(html).toContain('href="https://fixture.invalid"');
  });
});

describe('Markdown literal fenced examples', () => {
  it('renders nested Markdown as a single inert native code block, retaining all source lines', () => {
    const source = ['a real readme', '', '```ts', '  const sample = "<b>literal</b>";  ', '```', '',
      '### Not a heading', '[not a link](https://fixture.invalid)', ''].join('\n');
    const html = renderToStaticMarkup(<MarkdownView content={'````markdown meta="readme"\n' + source + '\n````'} replyNumber={1} />);
    expect(html.match(/<pre\b/g)).toHaveLength(1);
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain('a real readme\n\n```ts\n  const sample = &quot;&lt;b&gt;literal&lt;/b&gt;&quot;;  \n```');
    expect(html).toContain('### Not a heading\n[not a link](https://fixture.invalid)\n</code>');
    expect(html).not.toContain('<h3');
    expect(html).not.toContain('href="https://fixture.invalid"');
  });
});

describe('Markdown table and inline code rendering', () => {
  it('renders the escaped pipe inside native inline code without changing cell ownership', () => {
    const html = renderToStaticMarkup(<MarkdownView content={['| Filter | Owner |','| :---: | ---: |','| `draft\\|ready` | Dana |'].join('\n')} />);
    expect(html.match(/<th\b/g)).toHaveLength(2);
    expect(html.match(/<td\b/g)).toHaveLength(2);
    expect(html).toMatch(/<th[^>]+scope="col"[^>]+style="text-align:center"[^>]*>Filter<\/th>/);
    expect(html).toContain('>draft|ready</code>');
    expect(html).toMatch(/<td[^>]+style="text-align:right"[^>]*>Dana<\/td>/);
  });

  it('uses exact inline code delimiter runs and preserves non-table literal escapes in code', () => {
    const html = renderToStaticMarkup(<MarkdownView content={'Plain \\| escape; ``a`b|c``; `x\\|y`; ` padded `; \\*literal\\*.'} />);
    expect(html).toContain('Plain | escape;');
    expect(html).toContain('>a`b|c</code>');
    expect(html).toContain('>x\\|y</code>');
    expect(html).toContain('>padded</code>');
    expect(html).toContain('*literal*.');
  });
});
