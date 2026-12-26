import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ActionButton, ContextActionGroup, IconActionLink, IconButton } from './ActionButton';
import { fixedBindingEditorConfirmation, fixedEditorConfirmation, fixedPlainEditorConfirmation } from './fixed-editor-shortcut';

describe('shared action buttons', () => {
  it('keeps an icon-only submit native with a localized name and non-native tooltip content', () => {
    const html = renderToStaticMarkup(<IconButton label="前往" type="submit" icon={<svg aria-hidden="true" />} />);
    expect(html.match(/<button\b/g)).toHaveLength(1);
    expect(html).toContain('type="submit"');
    expect(html).toContain('aria-label="前往"');
    expect(html).toContain('data-action-touch-target="minimum"');
    expect(html).toContain('data-tooltip-content="前往"');
    expect(html).not.toMatch(/\stitle=|role="tooltip"|>前往</);
    expect(html).toMatch(/<span aria-hidden="true"[^>]*><svg/);
  });

  it('owns visible text, decorative icon and hover metadata without native title or fake shortcuts', () => {
    const before = renderToStaticMarkup(<ActionButton label="Open project" icon={<svg role="img" />} />);
    expect(before).toMatch(/<span aria-hidden="true"[^>]*><svg[^>]*><\/svg><\/span><span>Open project<\/span>/);
    expect(before).toContain('data-tooltip-content="Open project"');
    expect(before).not.toMatch(/\stitle=|aria-keyshortcuts|<kbd/);
    expect(before.match(/>Open project</g)).toHaveLength(1);
    const after = renderToStaticMarkup(<ActionButton label="Details" icon={<svg />} iconPosition="after" aria-expanded={false}>Show details</ActionButton>);
    expect(after).toMatch(/Show details<span aria-hidden="true"[^>]*><svg/);
    expect(after).toContain('aria-expanded="false"');
  });

  it('composes full hover details and accessible descriptions without changing the action name or inventing shortcuts', () => {
    const detail = '/synthetic home/文档/complete location';
    const plain = renderToStaticMarkup(<ActionButton label="Home" variant="plain" tooltipDetail={detail} icon={<svg />} aria-current="location" />);
    expect(plain).toContain('data-tooltip-content="Home · ' + detail + '"');
    expect(plain).toContain('aria-description="' + detail + '"');
    expect(plain).toContain('aria-current="location"');
    expect(plain).toContain('<span>Home</span>');
    expect(plain).not.toMatch(/\stitle=|aria-keyshortcuts|<kbd/);
    const described = renderToStaticMarkup(<ActionButton label="Home" tooltip={false} tooltipDetail={detail} description={detail} />);
    expect(described).toContain('aria-description="' + detail + '"');
    expect(described).not.toContain('data-tooltip-content');
  });

  it('preserves custom layout, base interaction classes, danger tone, and disabled/pressed state', () => {
    const html = renderToStaticMarkup(<IconButton label="Hidden items" disabled aria-pressed={false}
      size="auto" tone="danger" className="absolute right-0 h-5 w-6" icon={<svg />} />);
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('data-tooltip-content="Hidden items"');
    expect(html).toContain('absolute right-0 h-5 w-6');
    expect(html).toContain('data-action-touch-target="minimum"');
    expect(html).toContain('orkeva-action-button');
    expect(html).toContain('enabled:hover:bg-rose-500/12');
    expect(html).toContain('disabled:opacity-35');
    expect(html).not.toContain('size-7');
    expect(html).not.toMatch(/\brelative\b/);
    expect(renderToStaticMarkup(<IconButton label="Hidden" aria-pressed icon={<svg />} />))
      .toContain('bg-[var(--bg-active)]');
  });

  it('respects the primary variant foreground and square geometry', () => {
    const html = renderToStaticMarkup(<IconButton label="Submit decision" size="md" variant="primary" icon={<svg />} />);
    expect(html).toContain('size-8');
    expect(html).toContain('text-[var(--btn-primary-fg)]');
    expect(html).not.toContain('text-[var(--text-secondary)]');
    expect(html).not.toContain('px-2.5');
  });

  it('does not add shortcut metadata to disabled actions or redundant tooltips when disabled by choice', () => {
    const disabled = renderToStaticMarkup(<ActionButton label="Confirm" disabled commandId="filePicker.confirm"
      scope="file-picker">Select folder</ActionButton>);
    expect(disabled).toContain('data-tooltip-content="Confirm"');
    expect(disabled).not.toContain('aria-keyshortcuts');
    expect(disabled).not.toContain('data-shortcut-binding');
    const action = renderToStaticMarkup(<ActionButton label="Confirm" description="A directory is selected"
      aria-describedby="location-id" tooltip={false} trailing={<span>Details</span>}>Select folder</ActionButton>);
    expect(action).not.toMatch(/\stitle=|data-tooltip-content=/);
    expect(action).toContain('aria-describedby="location-id"');
    expect(action).toContain('aria-description="A directory is selected"');
    expect(action).toContain('Select folder<span>Details</span>');
  });

  it('does not turn contextual desktop visibility into disabled or remove keyboard access from touch actions', () => {
    const html = renderToStaticMarkup(<ContextActionGroup>
      <IconButton label="Archive" visibility="contextual" size="xs" icon={<svg />} />
      <IconActionLink label="Download" href="/example.png" download="chart.png" icon={<svg />} />
    </ContextActionGroup>);
    expect(html).toContain('data-context-actions=""');
    expect(html).toMatch(/<button[^>]*data-contextual-action=""[^>]*data-action-touch-target="comfortable"/);
    expect(html).not.toMatch(/tabindex="-1"|aria-hidden="true"[^>]*><button|<button[^>]* disabled=/i);
    expect(html).toMatch(/<a[^>]*href="\/example.png"[^>]*download="chart.png"[^>]*data-action-touch-target="comfortable"/);
    expect(html).not.toContain('title=');
  });

  it('keeps ordinary text action density and supports explicit comfortable targets', () => {
    const regular = renderToStaticMarkup(<ActionButton label="Save">Save</ActionButton>);
    expect(regular).not.toContain('data-action-touch-target');
    const comfortable = renderToStaticMarkup(<IconButton label="Close" touchTarget="comfortable" size="auto" icon={<svg />} />);
    expect(comfortable).toContain('data-action-touch-target="comfortable"');
  });

  it('uses native current page metadata, not toggle-pressed semantics, for navigation', () => {
    const html = renderToStaticMarkup(<ActionButton label="Keybindings" variant="navigation" size="auto"
      aria-current="page">Keybindings</ActionButton>);
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-[current=page]:bg-');
    expect(html).not.toMatch(/aria-pressed|px-2\.5/);
  });

  it('shows local editor metadata only when supplied, and a shared keycap for the held modifier or active recorder', () => {
    const control = renderToStaticMarkup(<ActionButton label="Run query" fixedShortcut={fixedEditorConfirmation}>
      Run query
    </ActionButton>);
    expect(control).toContain('aria-keyshortcuts="Control+Enter Meta+Enter"');
    expect(control).toMatch(/data-tooltip-content="Run query \([^"]*Enter\)"/);
    expect(control).not.toContain('<kbd');
    const held = renderToStaticMarkup(<ActionButton label="Run query" fixedShortcut={{ ...fixedEditorConfirmation, combo: 'Ctrl+Enter', matched: [0] }} hintPlacement="below-end">Run query</ActionButton>);
    expect(held).toMatch(/absolute z-30[^<]*><kbd/);
    expect(held).toMatch(/font-semibold[^>]*>Ctrl/);
    const inactive = renderToStaticMarkup(<ActionButton label="Run query">Run query</ActionButton>);
    expect(inactive).not.toMatch(/aria-keyshortcuts|<kbd|Ctrl/);
    const bare = renderToStaticMarkup(<ActionButton label="OK" fixedShortcut={fixedBindingEditorConfirmation}
      hintMode="always" hintClassName="fixed-hint">OK</ActionButton>);
    expect(bare).toContain('data-tooltip-content="OK (Enter)"');
    expect(bare).toContain('aria-description=');
    expect(bare).not.toContain('aria-keyshortcuts');
    expect(bare).toMatch(/aria-hidden="true" class="pointer-events-none fixed-hint"><kbd/);
    const send = renderToStaticMarkup(<ActionButton label="Send" fixedShortcut={fixedPlainEditorConfirmation}>Send</ActionButton>);
    expect(send).toContain('aria-keyshortcuts="Enter"');
    expect(send).toContain('data-tooltip-content="Send (Enter)"');
    expect(send).not.toContain('<kbd');
    const blocked = renderToStaticMarkup(<ActionButton label="Send" fixedShortcut={fixedPlainEditorConfirmation} disabled>Send</ActionButton>);
    expect(blocked).not.toMatch(/aria-keyshortcuts|<kbd|Send \(Enter\)/);
  });
});
