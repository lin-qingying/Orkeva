import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Disclosure } from './Disclosure';

const change = vi.fn();
const fixture = (label: string, expanded: boolean, panel: string | null) =>
  <Disclosure expanded={expanded} onExpandedChange={change} header={label} panel={panel} />;

describe('controlled native disclosure', () => {
  it('provides a resolvable distinct id for every native button, even when collapsed', () => {
    const markup = renderToStaticMarkup(<>
      {fixture('Reasoning', false, 'Hidden body')}
      {fixture('A tool step', true, 'Visible detail')}
      {fixture('Another tool step', false, 'Another hidden body')}
    </>);
    const ids = [...markup.matchAll(/aria-controls="([^"]+)"/g)].map(([, id]) => id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(markup).toContain(`aria-expanded="false" aria-controls="${ids[0]}"`);
    expect(markup).toContain(`id="${ids[0]}" hidden=""`);
    expect(markup).toContain(`aria-expanded="true" aria-controls="${ids[1]}"`);
    expect(markup).toContain(`id="${ids[1]}">Visible detail`);
    expect(markup).not.toContain('Hidden body');
    expect(markup).not.toContain('Another hidden body');
    expect(change).not.toHaveBeenCalled();
  });

  it('renders an empty status without a false button or keyboard stop', () => {
    const markup = renderToStaticMarkup(fixture('Status with no details', true, null));
    expect(markup).toContain('Status with no details');
    expect(markup).not.toMatch(/<button|aria-controls|aria-expanded|tabindex/);
  });
});
