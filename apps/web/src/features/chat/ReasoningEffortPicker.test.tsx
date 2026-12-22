import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { effortIndexByKey, ReasoningEffortPicker } from './ReasoningEffortPicker';

describe('reasoning effort slider', () => {
  it('moves only for slider navigation keys and clamps non-wrapping ends', () => {
    expect(effortIndexByKey('ArrowRight', 1, 3)).toBe(2);
    expect(effortIndexByKey('ArrowUp', 2, 3)).toBe(2);
    expect(effortIndexByKey('ArrowLeft', 1, 3)).toBe(0);
    expect(effortIndexByKey('ArrowDown', 0, 3)).toBe(0);
    expect(effortIndexByKey('Home', 1, 3)).toBe(0);
    expect(effortIndexByKey('End', 1, 3)).toBe(2);
    expect(effortIndexByKey('Enter', 1, 3)).toBeUndefined();
    expect(effortIndexByKey('Tab', 1, 3)).toBeUndefined();
    expect(effortIndexByKey('ArrowRight', 0, 1)).toBeUndefined();
  });

  it('exposes the current stop and collapsed dialog launcher without an invented shortcut', () => {
    const markup = renderToStaticMarkup(<ReasoningEffortPicker
      levels={['low', 'medium', 'high']} value="" defaultEffort="medium" onChange={vi.fn()} />);
    expect(markup).toContain('aria-label="Reasoning effort: Med" aria-haspopup="dialog" aria-expanded="false"');
    expect(markup).not.toContain('aria-keyshortcuts');
    expect(markup).not.toContain('role="slider"');
  });

  it('does not expose a slider for less than two distinct usable stops', () => {
    expect(renderToStaticMarkup(<ReasoningEffortPicker levels={['high', 'high', '']} value="high" onChange={vi.fn()} />)).toBe('');
  });
});
