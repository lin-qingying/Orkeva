import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MarkdownView } from './MarkdownView';
import { inlineLinkReader } from './markdown-link';

const render = (content: string) => renderToStaticMarkup(<MarkdownView content={content} />);
const url = 'https://docs.example.invalid/api/render_(task)/options';

describe('Markdown inline link destinations', () => {
  it.each([
    [url, url],
    ['http://fixture.invalid/a(b(c)d)/e(f)', 'http://fixture.invalid/a(b(c)d)/e(f)'],
    [String.raw`https://fixture.invalid/a\)b\(c`, 'https://fixture.invalid/a)b(c'],
    ['https://fixture.invalid/a%28b%29', 'https://fixture.invalid/a%28b%29'],
  ])('consumes exactly the complete destination: %s', (source, expected) => {
    const markup = render(`[**API** reference](${source})), [next](http://fixture.invalid).`);
    expect(markup).toContain(`href="${expected}" target="_blank" rel="noopener noreferrer"`);
    expect(markup).toMatch(/<strong\b[^>]*>API<\/strong> reference<\/a>\), <a/);
    expect(markup).toContain('>next</a>.');
  });

  it.each(['[bad](https://fixture.invalid/a(b)', '[bad](https://fixture.invalid/a b)',
    '[bad](file:///not-supported)', '[bad](javascript:foo)', '[bad](https://)'])('keeps unsupported input literal: %s', source => {
    const markup = render(`${source} and [next](${url}).`);
    expect(markup).toContain(`${source} and <a`);
    expect(markup.match(/<a\b/g)).toHaveLength(1);
    expect(markup).toContain(`href="${url}"`);
  });

  it('does not turn escaped openers or code into links', () => {
    const example = `[fixture](${url})`;
    const markup = render(`\\${example} and \`${example}\`\n\n\`\`\`md\n${example}\n\`\`\``);
    expect(markup).not.toContain('<a ');
    expect(markup.split(example)).toHaveLength(4);
  });

  it('can resume after many unclosed candidates without consuming a later valid link', () => {
    const repeated = '[bad](https://x(';
    const prefix = repeated.repeat(10_000);
    const suffix = `[ok](${url})`;
    const read = inlineLinkReader(prefix + suffix);
    for (let i = 0; i < prefix.length; i += repeated.length) expect(read(i)).toBeUndefined();
    expect(read(prefix.length)).toEqual({ label: 'ok', href: url, end: prefix.length + suffix.length });
  });
});
