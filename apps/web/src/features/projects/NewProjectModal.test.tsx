import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NewProjectDialog, NewProjectModal, selectNewProjectDirectory } from './NewProjectModal';
import { useProjectRegistrationStore } from '../../stores/projectRegistrationStore';

vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ open, ariaLabel, children }: { open: boolean; ariaLabel: string; children: ReactNode }) =>
    open ? <section role="dialog" aria-label={ariaLabel}>{children}</section> : null,
}));
const chooser = vi.hoisted(() => ({ choose: vi.fn() }));
vi.mock('../../subsystems/file-chooser', () => ({ chooseFile: chooser.choose }));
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
  it('requests a directory centrally before showing any registration form', async () => {
    const store = useProjectRegistrationStore.getState();
    store.start();
    try {
      const request = useProjectRegistrationStore.getState().request!;
      const controller = new AbortController();
      const path = '/tmp/项目/new';
      chooser.choose.mockResolvedValueOnce({ status: 'selected', path });
      expect(renderToStaticMarkup(<NewProjectModal />)).not.toContain('Add local project');
      await selectNewProjectDirectory(request.id, request.returnFocus, controller.signal);
      expect(chooser.choose).toHaveBeenLastCalledWith({ kind: 'directory', returnFocus: null }, { signal: controller.signal });
      expect(renderToStaticMarkup(<NewProjectModal />)).toContain('aria-label="Add local project"');
    } finally { store.dismiss(); }
  });

  it('ends a cancelled first choice without creating or showing a project draft', async () => {
    const store = useProjectRegistrationStore.getState();
    store.start();
    try {
      const request = useProjectRegistrationStore.getState().request!;
      chooser.choose.mockResolvedValueOnce({ status: 'cancelled' });
      await selectNewProjectDirectory(request.id, null, new AbortController().signal);
      expect(useProjectRegistrationStore.getState().request).toBeNull();
      expect(renderToStaticMarkup(<NewProjectModal />)).toBe('');
    } finally { store.dismiss(); }
  });

  it('ends a centrally reported error without a duplicate project message or form', async () => {
    const store = useProjectRegistrationStore.getState();
    store.start();
    try {
      const request = useProjectRegistrationStore.getState().request!;
      const notify = vi.fn();
      chooser.choose.mockResolvedValueOnce({ status: 'error', reason: 'unavailable', reported: true });
      await selectNewProjectDirectory(request.id, null, new AbortController().signal, notify);
      expect(useProjectRegistrationStore.getState().request).toBeNull();
      expect(notify).not.toHaveBeenCalled();
      expect(renderToStaticMarkup(<NewProjectModal />)).toBe('');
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
    const chooseButtons = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)]
      .filter(([, attrs]) => attrs?.includes('data-tooltip-content="Choose folder…"'));
    expect(chooseButtons).toHaveLength(1);
    const [, attributes, contents] = chooseButtons[0]!;
    expect(attributes).toContain('type="button"');
    expect(contents?.replace(/<[^>]+>/g, '')).toBe('Choose folder…');
    expect(contents).toMatch(/<span\b[^>]*aria-hidden="true"[^>]*><svg\b/);
    expect(html.match(/<button type="submit"[^>]*>/)?.[0]).not.toContain(' disabled=""');
  });
});
