import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NewProjectDialog, NewProjectModal } from './NewProjectModal';
import { useProjectRegistrationStore } from '../../stores/projectRegistrationStore';

vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ open, ariaLabel, children }: { open: boolean; ariaLabel: string; children: ReactNode }) =>
    open ? <section role="dialog" aria-label={ariaLabel}>{children}</section> : null,
}));
vi.mock('../../components/ui/WorkspacePathPicker', () => ({
  WorkspacePathPicker: ({ mode }: { mode: string }) => <div data-mode={mode}>Workspace picker</div>,
}));
vi.mock('../../stores/projectRegistrationStore', async importOriginal => {
  const actual = await importOriginal<typeof import('../../stores/projectRegistrationStore')>();
  const store = actual.useProjectRegistrationStore;
  // SSR itself uses Zustand's initial snapshot; this case tests rendering the live picker state.
  const useProjectRegistrationStore = Object.assign(
    (select: (state: ReturnType<typeof store.getState>) => unknown) => select(store.getState()), store,
  );
  return { ...actual, useProjectRegistrationStore };
});
vi.mock('../../subsystems/i18n', async importOriginal => {
  const original = await importOriginal<typeof import('../../subsystems/i18n')>();
  return { ...original, useI18n: () => ({ t: (key: Parameters<typeof original.translate>[1]) => original.translate('en-US', key) }) };
});

describe('add local project with the internal picker', () => {
  it('shows the directory picker before showing any registration form', () => {
    const store = useProjectRegistrationStore.getState();
    store.start();
    try {
      const html = renderToStaticMarkup(<NewProjectModal />);
      expect(html).toContain('data-mode="directory"');
      expect(html).not.toContain('Add local project');
    } finally { store.dismiss(); }
  });

  it('keeps the selected directory exact and read-only in the registration form', () => {
    const path = '/tmp/项目/Unicode e\u0301 ';
    const html = renderToStaticMarkup(<NewProjectDialog open initialPath={path} onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(html).toContain('aria-label="Add local project"');
    expect(html).toContain('>Directory path</label>');
    expect(html).toContain('value="' + path + '"');
    expect(html).toMatch(/<input[^>]*readOnly=""/);
    expect(html).toMatch(/<input[^>]*data-dialog-initial-focus=""[^>]*placeholder="Defaults to folder name"/);
    expect(html).toMatch(/<button type="button"[^>]*>.*Choose folder…<\/button>/);
    expect(html.match(/<button type="submit"[^>]*>/)?.[0]).not.toContain(' disabled=""');
  });
});
