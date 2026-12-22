import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActionButton, IconButton } from './ActionButton';

describe('shared action buttons', () => {
  it('keeps an icon-only submit button native and exposes localized name and hover text', () => {
    const html = renderToStaticMarkup(<IconButton label="前往" type="submit" icon={<svg aria-hidden="true" />} />);
    expect(html).toContain('type="submit"');
    expect(html).toContain('aria-label="前往"');
    expect(html).toContain('title="前往"');
    expect(html).toContain('<svg');
    expect(html).not.toContain('>前往<');
  });

  it('preserves disabled and pressed states, focus description and rich trailing content', () => {
    const icon = renderToStaticMarkup(<IconButton label="Hidden items" aria-pressed={false} disabled
      icon={<svg aria-hidden="true" />} />);
    expect(icon).toContain('disabled=""');
    expect(icon).toContain('aria-pressed="false"');
    expect(icon).toContain('title="Hidden items"');
    const action = renderToStaticMarkup(<ActionButton label="Confirm" description="A directory is selected"
      aria-describedby="location-id" trailing={<span>Details</span>}>Select folder</ActionButton>);
    expect(action).toContain('aria-describedby="location-id"');
    expect(action).toContain('aria-description="A directory is selected"');
    expect(action).toContain('Select folder<span>Details</span>');
  });
});
