import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { WorkspacePickerResponse } from '@orkeva/shared';
import { shortcutKeyFromEvent, type ShortcutEventKey } from '../../subsystems/keybindings/input-engine';
import { WorkspacePathPicker, workspacePickerActiveIndex, mergeWorkspacePickerPage, workspacePickerHistory, workspacePickerLocationReady, workspacePickerMayFocusResults, workspacePickerMove, workspacePickerSelection, workspacePickerTarget } from './WorkspacePathPicker';

vi.mock('./Dialog', () => ({
  Dialog: ({ open, ariaLabel, children }: { open: boolean; ariaLabel: string; children: ReactNode }) =>
    open ? <section role="dialog" aria-label={ariaLabel}>{children}</section> : null,
}));
const hints = vi.hoisted(() => ({ combos: new Map<string, string>(), held: [] as ShortcutEventKey[] }));
vi.mock('../../subsystems/keybindings/file-picker-shortcuts', () => ({
  installFilePickerShortcutSession: vi.fn(),
}));
vi.mock('../../subsystems/keybindings/runtime', async importOriginal => {
  const { shortcutPresentationIndex } = await import('../../subsystems/keybindings/shortcut-presentation');
  return {
    ...await importOriginal<typeof import('../../subsystems/keybindings/runtime')>(),
    useShortcutPresentation: () => shortcutPresentationIndex({
      bindings: [...hints.combos].map(([id, combo]) => ({ id, commandId: id, combo, scope: 'file-picker', source: 'default', sourceRank: 0 })),
      context: {
        values: {}, scopes: ['file-picker'], typing: false, modal: true, preview: false,
        protectedInput: false, filePickerSessionId: 1, via: 'shortcut',
      },
    }, () => true),
  };
});
vi.mock('../../subsystems/keybindings/reveal', async importOriginal => ({
  ...await importOriginal<typeof import('../../subsystems/keybindings/reveal')>(),
  useHeldShortcutKeys: () => hints.held,
}));
const i18n = vi.hoisted(() => ({ locale: 'en-US' as 'en-US' | 'zh-CN' }));
vi.mock('../../subsystems/i18n', async importOriginal => {
  const original = await importOriginal<typeof import('../../subsystems/i18n')>();
  return { ...original, useI18n: () => ({
    locale: i18n.locale, t: (key: Parameters<typeof original.translate>[1]) => original.translate(i18n.locale, key),
  }) };
});

type Listing = Extract<WorkspacePickerResponse, { status: 'listing' }>;
const entry = (path: string, kind: 'file' | 'directory' = 'directory') => ({
  path, name: path.split('/').at(-1)!, kind, hidden: false,
});
const listing = (entries: Listing['entries'], nextOffset: number | null = null): Listing => ({
  status: 'listing', path: '/工作/项目 ', parentPath: '/工作',
  breadcrumbs: [], locations: [], entries, nextOffset, truncated: false,
});

describe('workspace path picker model', () => {
  it('keeps page order without duplicate rows and handles a scan-limit indication', () => {
    const first = listing([entry('/a'), entry('/b')], 2);
    const last = { ...listing([entry('/b'), entry('/c')]), truncated: true };
    expect(mergeWorkspacePickerPage(first, last)).toEqual({ ...last, entries: [entry('/a'), entry('/b'), entry('/c')] });
    expect(mergeWorkspacePickerPage(first, { ...last, path: '/elsewhere' }).entries).toEqual(last.entries);
  });

  it('moves the active option with a single listbox keyboard stop', () => {
    const rows = [{ path: '/a' }, { path: '/b' }];
    expect(workspacePickerActiveIndex([], null)).toBe(-1);
    for (const highlight of [null, '/filtered-out']) {
      const active = workspacePickerActiveIndex(rows, highlight);
      expect(active).toBe(0);
      expect(workspacePickerMove(active, rows.length, 'ArrowDown')).toBe(1);
      expect(workspacePickerMove(active, rows.length, 'ArrowUp')).toBe(0);
    }
    expect(workspacePickerActiveIndex(rows, '/b')).toBe(1);
    expect(workspacePickerMove(-1, 4, 'ArrowDown')).toBe(0);
    expect(workspacePickerMove(-1, 4, 'ArrowUp')).toBe(3);
    expect(workspacePickerMove(3, 4, 'ArrowDown')).toBe(3);
    expect(workspacePickerMove(2, 4, 'Home')).toBe(0);
    expect(workspacePickerMove(0, 4, 'End')).toBe(3);
    expect(workspacePickerMove(0, 0, 'Home')).toBe(-1);
  });

  it('records only a valid navigation, supports back and clears history after branching', () => {
    const start = workspacePickerHistory({ paths: [], index: -1 }, '/工作 ');
    const next = workspacePickerHistory(start, '/工作 /notes');
    const back = workspacePickerHistory(next, '/工作 ', 0);
    expect(back).toEqual({ paths: ['/工作 ', '/工作 /notes'], index: 0 });
    expect(workspacePickerHistory(back, '/elsewhere')).toEqual({ paths: ['/工作 ', '/elsewhere'], index: 1 });
  });

  it('keeps explicit selections and never adds a directory to a file range', () => {
    const a = entry('/a', 'file'), folder = entry('/folder'), final = entry('/c ', 'file');
    const rows = [a, folder, final];
    expect(workspacePickerSelection([a], rows, final, 'file', 'range', a.path)).toEqual([a, final]);
    expect(workspacePickerSelection([a, final], rows, a, 'file', 'toggle')).toEqual([final]);
    expect(workspacePickerSelection([a], rows, folder, 'file', 'replace')).toEqual([a]);
  });

  it('never substitutes a different directory for an unresolved address; explicit selection preserves path bytes', () => {
    const folder = '/工作/项目 ';
    const file = '/工作/项目 /spec e\u0301.md';
    expect(workspacePickerTarget('directory', folder, folder)).toBe(folder);
    expect(workspacePickerTarget('directory', folder, folder.trim())).toBeUndefined();
    expect(workspacePickerTarget('directory', folder, '/bad', entry(folder + '/子 '))).toBeUndefined();
    expect(workspacePickerTarget('directory', folder, folder, entry(folder + '/子 '))).toBe(folder);
    expect(workspacePickerTarget('file', folder, folder, entry(folder))).toBeUndefined();
    expect(workspacePickerTarget('file', folder, folder, entry(file, 'file'))).toBe(file);
    expect(workspacePickerTarget('file', folder, '/pending', entry(file, 'file'))).toBeUndefined();
  });

  it('returns to results after success without taking over a newer edit, different control, or another window', () => {
    const source = {} as Element, other = {} as Element, body = {} as HTMLElement;
    const pending = { source, addressRevision: 4 };
    expect(workspacePickerMayFocusResults(pending, source, body, 4, false, true)).toBe(true);
    expect(workspacePickerMayFocusResults(pending, body, body, 4, false, true)).toBe(true);
    expect(workspacePickerMayFocusResults(pending, other, body, 4, false, true)).toBe(false);
    expect(workspacePickerMayFocusResults(pending, source, body, 5, false, true)).toBe(false);
    expect(workspacePickerMayFocusResults(pending, source, body, 4, true, true)).toBe(false);
    expect(workspacePickerMayFocusResults(pending, body, body, 4, false, false)).toBe(false);
  });

  it('requires matching verified address, no in-flight navigation and no error before confirming', () => {
    const path = '/测试/folder ';
    expect(workspacePickerLocationReady(path, path, false, false)).toBe(true);
    expect(workspacePickerLocationReady(path, path, true, false)).toBe(false);
    expect(workspacePickerLocationReady(path, path, false, true)).toBe(false);
    expect(workspacePickerLocationReady(path, path.trim(), false, false)).toBe(false);
    expect(workspacePickerLocationReady(undefined, path, false, false)).toBe(false);
  });
});

describe('workspace path picker dialog', () => {
  it('exposes an editable location, a listbox, and an independent explicit folder confirmation', () => {
    i18n.locale = 'en-US';
    const html = renderToStaticMarkup(<WorkspacePathPicker open mode="directory" initialPath="/repo " requestPicker={vi.fn()}
      onSelect={vi.fn()} onClose={vi.fn()} />);
    expect(html).toContain('role="dialog" aria-label="Select folder"');
    expect(html).toMatch(/<input[^>]*aria-label="Location"[^>]*value="\/repo "/);
    expect(html).not.toMatch(/<input[^>]*data-dialog-initial-focus/);
    expect(html).not.toContain('Edit location');
    expect(html).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*aria-label="Go")(?=[^>]*data-tooltip-content="Go")[^>]*>(?:(?!<\/button>).)*lucide-corner-down-left/);
    expect(html).not.toContain('>Go</button>');
    expect(html).toContain('role="listbox" tabindex="0" data-dialog-initial-focus="true"');
    expect(html).toContain('aria-label="Folders"');
    expect(html).toContain('aria-label="Show hidden items"');
    expect(html).toContain('aria-label="Refresh location"');
    expect(html).toMatch(/<button type="button"[^>]+disabled=""[^>]*>Select folder<\/button>/);
  });

  it('uses the scoped affordance for both cancel controls and the location field, not for unavailable commands', () => {
    i18n.locale = 'en-US';
    const draw = () => renderToStaticMarkup(<WorkspacePathPicker open mode="directory" requestPicker={vi.fn()}
      onSelect={vi.fn()} onClose={vi.fn()} />);
    const action = (html: string, label: string) => html.match(/<button\b[^>]*>/g)
      ?.find(tag => tag.includes('aria-label="' + label + '"')) ?? '';
    hints.combos = new Map([
      ['filePicker.confirm', 'Mod+Enter'], ['filePicker.cancel', 'Escape'], ['filePicker.focusLocation', 'F2'],
      ['filePicker.refresh', 'F8'], ['filePicker.back', 'Shift+Alt+ArrowLeft'], ['filePicker.forward', 'Shift+Alt+ArrowRight'],
      ['filePicker.up', 'Alt+ArrowUp'], ['filePicker.focusFilter', '/'], ['filePicker.activate', 'Enter'],
    ]);
    try {
      const before = draw();
      expect(before).toContain('title="Location (F2)" aria-keyshortcuts="F2"');
      expect(action(before, 'Close')).toContain('data-tooltip-content="Close (Esc)"');
      expect(action(before, 'Close')).toContain('aria-keyshortcuts="Escape"');
      expect(action(before, 'Cancel')).toContain('data-tooltip-content="Cancel (Esc)"');
      expect(action(before, 'Cancel')).toContain('aria-keyshortcuts="Escape"');
      expect(before.match(/data-shortcut-command="filePicker.cancel"/g)).toHaveLength(2);
      expect(before).toContain('data-shortcut-scope="file-picker"');
      expect(before).toContain('data-shortcut-visible="false"');
      expect(before).not.toContain('data-shortcut-visible="true"');
      for (const label of ['Select folder', 'Refresh location', 'Back', 'Forward', 'Up']) {
        expect(before).toContain('data-tooltip-content="' + label + '"');
      }
      for (const command of ['confirm', 'back', 'forward', 'up', 'refresh', 'focusFilter', 'activate']) {
        expect(before).not.toContain('data-shortcut-command="filePicker.' + command + '"');
      }
      expect(before).not.toContain('Ctrl+Enter');
      expect(before).not.toContain('F8');

      hints.combos = new Map([['filePicker.cancel', 'F4'], ['filePicker.focusLocation', 'F6']]);
      const after = draw();
      for (const label of ['Close', 'Cancel']) {
        expect(action(after, label)).toContain('data-tooltip-content="' + label + ' (F4)"');
        expect(action(after, label)).toContain('aria-keyshortcuts="F4"');
      }
      expect(after).toContain('title="Location (F6)" aria-keyshortcuts="F6"');
      expect(after).not.toContain('title="Location (F2)"');
      expect(after).not.toContain('data-shortcut-visible="true"');
      hints.held = [shortcutKeyFromEvent({ key: 'F6', code: 'F6', location: 0 }, false)];
      expect(draw()).toMatch(/data-shortcut-command="filePicker.focusLocation"[^>]*data-shortcut-visible="true"/);
      hints.held = [];
      expect(draw()).not.toContain('data-shortcut-visible="true"');

      hints.combos.delete('filePicker.cancel');
      expect(action(draw(), 'Cancel')).toContain('data-tooltip-content="Cancel"');
      expect(draw()).not.toContain('data-shortcut-command="filePicker.cancel"');
    } finally {
      hints.held = [];
      hints.combos = new Map();
    }
  });

  it('uses its file mode and localizes the Chinese dialog, search and confirmation', () => {
    i18n.locale = 'zh-CN';
    const html = renderToStaticMarkup(<WorkspacePathPicker open mode="file" projectId="project" multiple maxSelections={4} requestPicker={vi.fn()}
      extensions={['md']} onSelect={vi.fn()} onSelectMany={vi.fn()} sourceNotice={<p>Profile fallback</p>} onClose={vi.fn()} />);
    expect(html).toContain('role="dialog" aria-label="选择文件"');
    expect(html).toContain('aria-label="文件夹和文件"');
    expect(html).toContain('role="listbox" tabindex="0" data-dialog-initial-focus="true"');
    expect(html).toContain('aria-multiselectable="true"');
    expect(html).toContain('Profile fallback');
    expect(html).toContain('aria-label="按名称筛选"');
    expect(html).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*aria-label="前往")(?=[^>]*data-tooltip-content="前往")[^>]*disabled=""/);
    expect(html).not.toContain('>前往</button>');
    expect(html).toContain('>选择文件</button>');
    const browserGranted = renderToStaticMarkup(<WorkspacePathPicker open mode="file" requestPicker={vi.fn()}
      onClose={vi.fn()} onSelect={vi.fn()} />);
    expect(browserGranted).toContain('role="listbox" tabindex="0" data-dialog-initial-focus="true"');
    expect(browserGranted).not.toMatch(/<input[^>]*data-dialog-initial-focus/);
    expect(renderToStaticMarkup(<WorkspacePathPicker open={false} mode="file" requestPicker={vi.fn()} onClose={vi.fn()} onSelect={vi.fn()} />)).toBe('');
  });
});
