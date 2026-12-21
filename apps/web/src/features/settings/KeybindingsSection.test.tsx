import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppSettingsSchema, type AppSettings } from '@orkeva/shared';
import { KeybindingsSection } from './KeybindingsSection';
import { BindingEditor } from './BindingEditor';

const fixture = vi.hoisted(() => ({ settings: null as AppSettings | null, patchSettings: vi.fn() }));
vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (select: (state: typeof fixture) => unknown) => select(fixture), { getState: () => fixture })
}));
describe('the actual Settings > Keybindings components', () => {
  it('renders inherited workspace capabilities, preserved disabled commands and named profiles without mutating settings', () => {
    fixture.settings = AppSettingsSchema.parse({
      locale: 'en-US', keymap: {
        version: 1, activeProfileId: 'p',
        profiles: [{
          id: 'p', name: 'Review keys', patches: [
            { op: 'disable', id: 'toggleSidebar' },
            { op: 'bind', binding: { id: 'review', commandId: 'autoLayout', scope: 'canvas', when: 'canvasFocus', combo: 'Hold:500:Space' } }
          ]
        }]
      }
    });
    const html = renderToStaticMarkup(createElement(KeybindingsSection));
    expect(html).toContain('Review keys'); expect(html).toContain('toggleSidebar');
    expect(html).toContain('Unbound'); expect(html).toContain('canvasFocus'); expect(html).toContain('Hold:500:Space');
    expect(html).toContain('Search by pressing keys'); expect(html).toContain('Command macros');
    expect(html).toContain('Shortcut diagnostics'); expect(html).toContain('browser or operating system');
    expect(fixture.patchSettings).not.toHaveBeenCalled();
  });
  it('shows why another rule would match and never writes automatically', () => {
    const onSave = vi.fn();
    const binding = { id: 'new', commandId: 'toggleSidebar', scope: 'global', combo: 'Mod+B' };
    const html = renderToStaticMarkup(createElement(BindingEditor, {
      initial: binding, siblings: [{ ...binding, id: 'old' }], interval: 400, onSave, onClose: vi.fn(),
    }));
    expect(html).toContain('Same shortcut and context'); expect(html).toContain('old');
    expect(html).toContain('Save and unbind exact conflicts'); expect(onSave).not.toHaveBeenCalled();
  });
});
