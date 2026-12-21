import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shortcutKeyFromEvent, type ShortcutEventKey } from '../../subsystems/keybindings/input-engine';
import type { WorkbenchShortcutContext } from '../../subsystems/keybindings/runtime';
import type { EffectiveKeybinding } from '../../subsystems/keybindings/keymap';
import { ShortcutHint, ShortcutKeycap, useShortcutTitles } from './ShortcutHint';

const fixture = vi.hoisted(() => ({
  bindings: [] as EffectiveKeybinding[], keys: [] as ShortcutEventKey[], context: undefined as WorkbenchShortcutContext | undefined,
}));
vi.mock('../../subsystems/keybindings/runtime', async (original) => ({
  ...await original<typeof import('../../subsystems/keybindings/runtime')>(),
  useEffectiveShortcutBindings: () => fixture.bindings,
  currentWorkbenchShortcutContext: () => fixture.context,
  shortcutCommands: { isEnabled: () => true },
}));
vi.mock('../../subsystems/keybindings/reveal', async (original) => ({
  ...await original<typeof import('../../subsystems/keybindings/reveal')>(),
  useHeldShortcutKeys: () => fixture.keys,
}));
const binding = (scope: string, combo: string): EffectiveKeybinding => ({
  id: 'filePicker.confirm', commandId: 'filePicker.confirm', scope, combo, source: 'user', sourceRank: 5,
});

function Example({ mode }: { mode?: 'held' | 'always' }) {
  const title = useShortcutTitles('file-picker');
  return <button aria-label="Select folder" title={title('filePicker.confirm', 'Select folder')}>
    Select folder <ShortcutHint commandId="filePicker.confirm" scope="file-picker" mode={mode}
      variant="compact" className="absolute" />
  </button>;
}

beforeEach(() => {
  fixture.bindings = [binding('global', 'F7'), binding('file-picker', 'Mod+Enter')];
  fixture.keys = [];
  fixture.context = undefined;
});
describe('shared shortcut titles and hints', () => {
  it('uses the scoped configured value for native title and hides its badge and accessible text while idle', () => {
    const html = renderToStaticMarkup(<Example />);
    expect(html).toContain('title="Select folder (Ctrl+Enter)"');
    expect(html).toContain('aria-label="Select folder"');
    expect(html).toContain('aria-hidden="true" data-shortcut-command="filePicker.confirm"');
    expect(html).toContain('data-shortcut-scope="file-picker" data-shortcut-visible="false"');
    expect(html).toContain('opacity-0 absolute');
    expect(html).toContain('text-[9px]');
    expect(html).not.toContain('F7');
  });

  it('keeps unbound descriptions clean and supports intentional always-discoverable mode', () => {
    const explicit = renderToStaticMarkup(<Example mode="always" />);
    expect(explicit).toContain('data-shortcut-visible="true"');
    fixture.bindings = [binding('global', 'F7')];
    const unbound = renderToStaticMarkup(<Example />);
    expect(unbound).toContain('title="Select folder"');
    expect(unbound).not.toContain('data-shortcut-command');
  });

  it('reveals only enabled, condition-matching picker actions while the picker owns focus', () => {
    fixture.context = {
      values: { filePickerOpen: true, ready: true, platform: 'linux' }, scopes: ['file-picker'], typing: false,
      modal: true, preview: false, protectedInput: false, via: 'shortcut', filePickerSessionId: 1,
    };
    fixture.keys = [shortcutKeyFromEvent({ key: 'Control', code: 'ControlLeft' }, false)];
    fixture.bindings = [
      { ...binding('file-picker', 'Mod+Enter'), when: 'ready == true' },
      { ...binding('file-picker', 'Mod+F7'), id: 'extension.claimsPicker', commandId: 'extension.claimsPicker' },
      { ...binding('global', 'Mod+F8'), id: 'ordinary', commandId: 'ordinary', allowWithModal: true },
    ];
    const html = renderToStaticMarkup(<><Example /><ShortcutHint commandId="ordinary" />
      <ShortcutHint commandId="extension.claimsPicker" scope="file-picker" /></>);
    expect(html).toContain('data-shortcut-command="filePicker.confirm" data-shortcut-scope="file-picker" data-shortcut-visible="true"');
    expect(html).toContain('data-shortcut-command="ordinary" data-shortcut-scope="global" data-shortcut-visible="false"');
    expect(html).toContain('data-shortcut-command="extension.claimsPicker" data-shortcut-scope="file-picker" data-shortcut-visible="false"');
    fixture.context = { ...fixture.context, values: { ...fixture.context.values, ready: false } };
    expect(renderToStaticMarkup(<Example />)).toContain('data-shortcut-visible="false"');
  });

  it('renders a shared raw sequence label without resolving command scope', () => {
    const html = renderToStaticMarkup(<ShortcutKeycap combo="Seq:Mod+K>>Mod+C" />);
    expect(html).toMatch(/Ctrl\+K → Ctrl\+C/);
  });
});
