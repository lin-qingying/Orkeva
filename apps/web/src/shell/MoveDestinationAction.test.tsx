import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MoveDestinationAction } from './MoveDestinationAction';

describe('project move destination', () => {
  it.each([
    [null, null, true],
    [null, 'project-a', false],
    ['project-a', 'project-a', true],
    ['project-b', 'project-a', false],
    [null, undefined, false],
  ] as const)('shares selected semantics for %s / current %s', (projectId, currentProjectId, selected) => {
    const label = projectId ?? 'Unassigned';
    const onSelect = vi.fn();
    const markup = renderToStaticMarkup(<MoveDestinationAction projectId={projectId}
      currentProjectId={currentProjectId} label={label} onSelect={onSelect} />);
    expect(markup).toContain('orkeva-action-button');
    expect(markup).toContain(`data-tooltip-content="${label}"`);
    expect(markup).toContain(`aria-pressed="${selected}"`);
    expect(markup).not.toContain('✓');
    expect(markup.includes('lucide-check')).toBe(selected);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
