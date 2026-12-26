import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ReadFeedback } from './ReadFeedback';

const render = (error: boolean, retrying = false) => renderToStaticMarkup(
  <ReadFeedback error={error} retrying={retrying} comfortable retryVariant="secondary"
    message={error ? 'Could not read' : 'Loading'} retryLabel="Retry this file" onRetry={() => {}} />,
);

describe('shared read feedback', () => {
  it('only a failed or explicitly retried read supplies an action, not cold loading', () => {
    expect(render(false)).toContain('role="status"');
    expect(render(false)).not.toContain('<button');
    const html = render(true);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Retry this file');
    expect(html).toContain('data-action-touch-target="comfortable"');
    expect(html).not.toContain('aria-disabled="true"');
  });
  it('keeps the same accessible retry action present and pending without a native disable/blur', () => {
    const html = render(false, true);
    expect(html).toContain('role="status"');
    expect(html).toContain('Retry this file');
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('aria-busy="true"');
    expect(html).not.toMatch(/<button[^>]*\sdisabled(?:\s|=|>)/);
  });
});
