import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { shortcutKeyFromEvent, type ShortcutEventKey } from '../../subsystems/keybindings/input-engine';
import type { WorkbenchShortcutContext } from '../../subsystems/keybindings/runtime';
import type { EffectiveKeybinding } from '../../subsystems/keybindings/keymap';
import { ShortcutAffordance, ShortcutKeycap, shortcutAriaKeyshortcuts, shortcutHintPlacementClass, type ShortcutHintPlacement } from './ShortcutHint';

const fixture = vi.hoisted(() => ({
  bindings: [] as EffectiveKeybinding[], keys: [] as ShortcutEventKey[], context: undefined as WorkbenchShortcutContext | undefined, enabled: true,
}));
vi.mock('../../subsystems/keybindings/runtime', async (original) => {
  const { configuredShortcutIndex, shortcutPresentationIndex } = await import('../../subsystems/keybindings/shortcut-presentation');
  return {
    ...await original<typeof import('../../subsystems/keybindings/runtime')>(),
    useShortcutPresentation: () => {
      if (fixture.context) return shortcutPresentationIndex({ context: fixture.context, bindings: fixture.bindings }, () => fixture.enabled);
      const configured = configuredShortcutIndex(fixture.bindings, 'other');
      return { configured, active: configured, discovery: configured, ranked: [] };
    },
  };
});
vi.mock('../../subsystems/keybindings/reveal', async (original) => ({
  ...await original<typeof import('../../subsystems/keybindings/reveal')>(),
  useHeldShortcutKeys: () => fixture.keys,
}));
const binding = (scope: string, combo: string): EffectiveKeybinding => ({
  id: 'filePicker.confirm', commandId: 'filePicker.confirm', scope, combo, source: 'user', sourceRank: 5,
});

function Example({ commandId = 'filePicker.confirm', scope = 'file-picker', mode }: {
  commandId?: string; scope?: string; mode?: 'held' | 'always';
}) {
  return <ShortcutAffordance commandId={commandId} scope={scope} label="Select folder" mode={mode}
    variant="compact" className="absolute">
    {({ triggerProps, hint }) => <button {...triggerProps} aria-label="Select folder">Select folder {hint}</button>}
  </ShortcutAffordance>;
}

beforeEach(() => {
  fixture.bindings = [binding('global', 'F7'), binding('file-picker', 'Mod+Enter')];
  fixture.keys = [];
  fixture.context = undefined;
  fixture.enabled = true;
});
describe('shared shortcut titles and hints', () => {
  it('provides out-of-flow, bounded hint locations without reserving control width', () => {
    expect(shortcutHintPlacementClass()).toBe('');
    expect(shortcutHintPlacementClass('above-end')).toContain('absolute z-30 w-max');
    expect(shortcutHintPlacementClass('above-end')).toContain('bottom-full right-0');
    expect(shortcutHintPlacementClass('above-end')).toContain('mb-1');
    expect(shortcutHintPlacementClass('above-end')).toContain('max-w-[calc(100vw-1rem)]');
    expect(shortcutHintPlacementClass('before', 'picker')).toContain('max-w-[min(12rem,calc(100cqw-3rem))]');
    expect(shortcutHintPlacementClass('below-start', 'field')).toContain('max-w-[min(12rem,calc(100cqw-8rem))]');
  });

  it('uses the scoped configured value for native title and hides its badge and accessible text while idle', () => {
    const html = renderToStaticMarkup(<Example />);
    expect(html).toContain('title="Select folder (Ctrl+Enter)"');
    expect(html).toContain('aria-label="Select folder"');
    expect(html).toContain('aria-hidden="true" data-shortcut-command="filePicker.confirm"');
    expect(html).toContain('data-shortcut-scope="file-picker" data-shortcut-visible="false"');
    expect(html).toContain('opacity-0 absolute');
    expect(html).toContain('text-ui-9px');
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
    const html = renderToStaticMarkup(<><Example /><Example commandId="ordinary" scope="global" />
      <Example commandId="extension.claimsPicker" /></>);
    expect(html).toContain('data-shortcut-command="filePicker.confirm" data-shortcut-scope="file-picker" data-shortcut-visible="true"');
    expect(html).toContain('data-shortcut-command="ordinary" data-shortcut-scope="global" data-shortcut-visible="false"');
    expect(html).not.toContain('data-shortcut-command="extension.claimsPicker"');
    fixture.context = { ...fixture.context, values: { ...fixture.context.values, ready: false } };
    expect(renderToStaticMarkup(<Example />)).toContain('data-shortcut-visible="false"');
    fixture.context = { ...fixture.context, values: { ...fixture.context.values, ready: true } };
    fixture.enabled = false;
    const disabled = renderToStaticMarkup(<Example />);
    expect(disabled).toContain('data-shortcut-visible="false"');
    expect(disabled).toContain('title="Select folder"');
    expect(disabled).not.toContain('aria-keyshortcuts=');
  });

  it('renders a shared raw sequence label without resolving command scope', () => {
    const html = renderToStaticMarkup(<ShortcutKeycap combo="Seq:Mod+K>>Mod+C" />);
    expect(html.replace(/<[^>]+>/g, '')).toMatch(/Ctrl\+K → Ctrl\+C/);
  });
});


function Control(options: { disabled?: boolean; title?: string; tooltip?: boolean; description?: string; placement?: ShortcutHintPlacement } = {}) {
  return <ShortcutAffordance commandId="filePicker.confirm" scope="file-picker" label="Select folder"
    className="absolute" {...options}>
    {({ triggerProps, hint }) => <button {...triggerProps} aria-label="Select folder" disabled={options.disabled}>{hint}</button>}
  </ShortcutAffordance>;
}

describe('one shortcut affordance per control', () => {
  it('uses the same rebound scope for title, exact ARIA shortcut, and hidden stationary badge', () => {
    const html = renderToStaticMarkup(<Control />);
    expect(html).toContain('title="Select folder (Ctrl+Enter)"');
    expect(html).toContain('aria-keyshortcuts="Control+Enter"');
    expect(html).toContain('aria-label="Select folder"');
    expect(html).toContain('data-shortcut-scope="file-picker" data-shortcut-visible="false"');
    expect(html).toContain('opacity-0 absolute');
    fixture.bindings = [binding('global', 'F9'), binding('file-picker', 'Alt+F8')];
    const rebound = renderToStaticMarkup(<Control />);
    expect(rebound).toContain('title="Select folder (Alt+F8)"');
    expect(rebound).toContain('aria-keyshortcuts="Alt+F8"');
    expect(rebound).not.toContain('F9');
  });

  it('retains custom path titles and descriptions without claiming sequences are ARIA alternatives', () => {
    fixture.bindings = [binding('file-picker', 'Seq:F2>>F4')];
    const render = renderToStaticMarkup(<Control title="/user/folder" description="Directory" />);
    expect(render).toContain('title="/user/folder"');
    expect(render).toContain('aria-description="Directory. Shortcut: F2 → F4"');
    expect(render).not.toContain('aria-keyshortcuts=');
    expect(renderToStaticMarkup(<Control tooltip={false} />)).not.toContain('title=');
  });

  it('does not advertise shortcuts for disabled, unbound, or native-only keys', () => {
    const disabled = renderToStaticMarkup(<Control disabled description="Directory" />);
    expect(disabled).toContain('title="Select folder"');
    expect(disabled).toContain('aria-description="Directory"');
    expect(disabled).not.toContain('aria-keyshortcuts=');
    expect(disabled).not.toContain('data-shortcut-command');
    for (const bindings of [[], [binding('file-picker', 'Shift+Code:Tab')], [binding('file-picker', 'Alt+F4')]]) {
      fixture.bindings = bindings;
      const html = renderToStaticMarkup(<Control />);
      expect(html).toContain('title="Select folder"');
      expect(html).not.toContain('aria-keyshortcuts=');
      expect(html).not.toContain('data-shortcut-command');
    }
  });

  it('uses a working alternative when a higher-priority assignment cannot dispatch', () => {
    fixture.bindings = [
      binding('file-picker', 'Alt+F4'),
      { ...binding('file-picker', 'F2'), id: 'filePicker.confirm.extra' },
    ];
    const usable = renderToStaticMarkup(<Control />);
    expect(usable).toContain('title="Select folder (F2)"');
    expect(usable).not.toContain('Alt+F4');
  });

  it('reveals an actually held eligible alternative, retaining a stable primary geometry', () => {
    const alternative = { ...binding('file-picker', 'Shift+Alt+ArrowLeft'), id: 'filePicker.confirm.extra' };
    fixture.bindings = [{ ...binding('file-picker', 'Mod+Enter'), when: 'ready == true' }, alternative];
    fixture.context = {
      values: { filePickerOpen: true, ready: false, platform: 'linux' }, scopes: ['file-picker'], typing: false,
      modal: true, preview: false, protectedInput: false, via: 'shortcut', filePickerSessionId: 1,
    };
    fixture.keys = [shortcutKeyFromEvent({ key: 'Shift', code: 'ShiftLeft' }, false)];
    const held = renderToStaticMarkup(<Control />);
    expect(held).toContain('title="Select folder (Shift+Alt+ArrowLeft)"');
    expect(held).toContain('data-shortcut-visible="true" data-shortcut-binding="filePicker.confirm.extra"');
    expect(held).toMatch(/<kbd[^>]+invisible[^>]*>.*?<kbd[^>]+absolute right-0 top-0/);
    const positioned = renderToStaticMarkup(<Control placement="before" />);
    expect(positioned).toContain('data-shortcut-visible="true" data-shortcut-binding="filePicker.confirm.extra"');
    expect(positioned).toContain('w-max overflow-hidden whitespace-nowrap right-full');
    expect(positioned.match(/<kbd/g)).toHaveLength(1);
    expect(positioned).toContain('flex-wrap whitespace-normal!');
    expect(positioned).toMatch(/<kbd[^>]*>.*>ArrowLeft<.*<\/kbd>/);
    expect(positioned).not.toMatch(/<kbd[^>]*>.*>Enter<.*<\/kbd>/);

    fixture.keys = [shortcutKeyFromEvent({ key: 'Control', code: 'ControlLeft' }, false)];
    expect(renderToStaticMarkup(<Control />)).toContain('data-shortcut-visible="false"');
    fixture.context = { ...fixture.context, values: { ...fixture.context.values, ready: true } };
    expect(renderToStaticMarkup(<Control />)).toContain('data-shortcut-visible="true" data-shortcut-binding="filePicker.confirm"');

    fixture.keys = [shortcutKeyFromEvent({ key: 'Alt', code: 'AltLeft' }, false)];
    expect(renderToStaticMarkup(<Control />)).toContain('data-shortcut-visible="true" data-shortcut-binding="filePicker.confirm.extra"');
    fixture.enabled = false;
    expect(renderToStaticMarkup(<Control />)).not.toContain('aria-keyshortcuts=');
    expect(renderToStaticMarkup(<Control />)).toContain('data-shortcut-visible="false"');
  });

  it('only aliases actual logical ARIA keys, not side, physical, tap, phase or pointer gestures', () => {
    expect(shortcutAriaKeyshortcuts('Mod+Enter', 'mac')).toBe('Meta+Enter');
    expect(shortcutAriaKeyshortcuts('Ctrl+Space', 'other')).toBe('Control+Space');
    expect(shortcutAriaKeyshortcuts('Alt+Shift+ArrowLeft', 'other')).toBe('Shift+Alt+ArrowLeft');
    expect(shortcutAriaKeyshortcuts('Control+Plus', 'other')).toBe('Control+Plus');
    for (const gesture of ['Ctrl+Mod+K', 'Code:F2', 'LeftCtrl+K', 'Tap:2:Shift',
      'Up:Enter', 'Hold:500:K', 'Repeat:K', 'Mouse:Right', 'Seq:F2>>F8', 'NumpadEnter', 'Shift']) {
      expect(shortcutAriaKeyshortcuts(gesture, 'other')).toBeUndefined();
    }
  });
});
