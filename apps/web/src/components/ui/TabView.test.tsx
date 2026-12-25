import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { nextTabPosition, TabView } from './TabView';

const options = [{ id: 'a', label: 'Alpha', count: 1 }, { id: 'b', label: 'Beta' }, { id: 'c', label: 'Gamma' }];
const markup = () => renderToStaticMarkup(<TabView value="b" options={options} ariaLabel="Example pages" onChange={vi.fn()}>
  <p>Only current panel content</p>
</TabView>);
const attr = (tag: string, name: string) => tag.match(new RegExp(name + '="([^"]+)"'))?.[1];

describe('shared tab navigation', () => {
  it('links every tab to its own panel; only the selected tab is in the native tab order', () => {
    const html = markup();
    expect(html).toContain('role="tablist" aria-label="Example pages"');
    const tabs = html.match(/<button[^>]*role="tab"[^>]*>/g) ?? [];
    const panels = html.match(/<div[^>]*role="tabpanel"[^>]*>/g) ?? [];
    expect(tabs).toHaveLength(3); expect(panels).toHaveLength(3);
    for (let i = 0; i < 3; i++) {
      expect(attr(tabs[i]!, 'aria-controls')).toBe(attr(panels[i]!, 'id'));
      expect(attr(panels[i]!, 'aria-labelledby')).toBe(attr(tabs[i]!, 'id'));
      expect(attr(tabs[i]!, 'aria-selected')).toBe(i === 1 ? 'true' : 'false');
      expect(attr(tabs[i]!, 'tabindex')).toBe(i === 1 ? '0' : '-1');
      expect(panels[i]!.includes('hidden=""')).toBe(i !== 1);
    }
    expect(attr(panels[1]!, 'tabindex')).toBe('0');
    expect(html.match(/Only current panel content/g)).toHaveLength(1);
  });

  it('does not advertise a fictitious tablist when there is only one page', () => {
    const html = renderToStaticMarkup(<TabView value="a" options={[options[0]!]} onChange={vi.fn()} ariaLabel="Only page">
      <p>Content</p>
    </TabView>);
    expect(html).not.toContain('role="tab');
    expect(html).toContain('<p>Content</p>');
  });

  it('moves horizontally with wrap and Home/End, preserving unrelated keys', () => {
    expect(nextTabPosition('ArrowRight', 2, 3)).toBe(0);
    expect(nextTabPosition('ArrowLeft', 0, 3)).toBe(2);
    expect(nextTabPosition('ArrowRight', 0, 3, true)).toBe(2);
    expect(nextTabPosition('Home', 2, 3)).toBe(0);
    expect(nextTabPosition('End', 0, 3)).toBe(2);
    for (const key of ['Tab', 'Enter', 'Space', 'ArrowDown', 'Escape']) expect(nextTabPosition(key, 1, 3)).toBeNull();
    expect(nextTabPosition('ArrowRight', 0, 1)).toBeNull();
  });
});
