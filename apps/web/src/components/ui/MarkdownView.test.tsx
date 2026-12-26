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
