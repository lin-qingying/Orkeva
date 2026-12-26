import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FullPathText } from './FullPathText';

describe('complete selectable filesystem path', () => {
  it.each(['/synthetic/' + 'x'.repeat(180) + '  ', '\\\\server\\共享目录\\项目  #name&data'])('renders literal path text without decorating or adding a tab stop', path => {
    const markup = renderToStaticMarkup(<FullPathText path={path} />);
    expect(markup).toContain('select-text');
    expect(markup).toContain('whitespace-break-spaces');
    expect(markup).toContain('[overflow-wrap:anywhere]');
    expect(markup).not.toContain('tabindex');
    expect(markup).not.toContain('truncate');
    expect(markup).not.toContain('aria-hidden');
    expect(markup.replace(/<[^>]*>/g, '').replaceAll('&amp;', '&')).toBe(path);
  });
});
