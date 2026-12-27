import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EmptyChoiceAction } from './EmptyChoiceAction';

describe('ordinary action for an empty selector', () => {
  it.each(['inline', 'block'] as const)('composes %s actions without impersonating a list option or shortcut', layout => {
    const onClick = vi.fn();
    const markup = renderToStaticMarkup(<EmptyChoiceAction label="Configure choices" layout={layout} onClick={onClick} />);
    expect(markup).toContain('<button');
    expect(markup).toContain('orkeva-action-button');
    expect(markup).toContain('data-tooltip-content="Configure choices"');
    expect(markup).toContain('Configure choices</span>');
    expect(markup).not.toMatch(/ title=|role="option"|aria-keyshortcuts|<kbd/);
    expect(onClick).not.toHaveBeenCalled();
  });
});
