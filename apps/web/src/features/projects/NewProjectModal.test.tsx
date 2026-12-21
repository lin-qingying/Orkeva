import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { isAbsoluteProjectPath, NewProjectDialog } from './NewProjectModal';

vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ open, ariaLabel, children }: { open: boolean; ariaLabel: string; children: ReactNode }) =>
    open ? <section role="dialog" aria-label={ariaLabel}>{children}</section> : null,
}));
vi.mock('../../subsystems/i18n', async importOriginal => {
  const original = await importOriginal<typeof import('../../subsystems/i18n')>();
  return { ...original, useI18n: () => ({ t: (key: Parameters<typeof original.translate>[1]) => original.translate('en-US', key) }) };
});

describe('add local project folder form', () => {
  it.each(['/home/you/项目', 'D:\\代码\\项目', 'Z:/work', '\\\\host\\share\\项目', 'D:\\', '/'])(
    'accepts an absolute path on any supported host without assuming the browser OS: %s',
    (value) => expect(isAbsoluteProjectPath(value)).toBe(true),
  );

  it.each(['', '.', 'relative/folder', 'C:relative', '\\root-on-current-drive', '\\\\host', 'file:///tmp/project', '/ba\0d'])(
    'does not accept a relative, incomplete, URI or malformed folder value: %s',
    (value) => expect(isAbsoluteProjectPath(value)).toBe(false),
  );

  it('starts with an empty path, an explicit non-submit picker button, and an independent disabled Create button', () => {
    const html = renderToStaticMarkup(<NewProjectDialog open trapFocus onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(html).toContain('aria-label="Add local project"');
    expect(html).toContain('>Directory path</label>');
    expect(html).toContain('placeholder="Absolute folder path"');
    expect(html).toContain('>Display name</label>');
    expect(html).toMatch(/<input[^>]*data-dialog-initial-focus=""[^>]*placeholder="Absolute folder path"/);
    expect(html).toMatch(/<button type="button"[^>]*>.*Choose folder…<\/button>/);
    expect(html).toMatch(/<button type="submit"[^>]*disabled=""[^>]*>Create<\/button>/);
    expect(html).not.toContain('Select this folder');
  });

  it('prefills the exact selected folder and keeps explicit Create eligible', () => {
    const path = 'C:\\项目';
    const html = renderToStaticMarkup(<NewProjectDialog open trapFocus initialPath={path}
      onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(html).toContain('value="' + path + '"');
    expect(html).toMatch(/<input[^>]*data-dialog-initial-focus=""[^>]*placeholder="Defaults to folder name"/);
    expect(html.match(/<button type="submit"[^>]*>/)?.[0]).not.toContain(' disabled=""');
  });

  it('keeps the manual fallback alongside a non-submit retry button', () => {
    const html = renderToStaticMarkup(<NewProjectDialog open initialFolderNote="unavailable"
      onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(html).toContain('role="status"');
    expect(html).toContain('The system folder picker is unavailable. Enter the path manually.');
    expect(html).toContain('Choose folder…');
  });
});
