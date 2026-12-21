import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AppSettingsSchema, type AppSettings } from '@orkeva/shared';
import { KeybindingsSection } from './KeybindingsSection';

const fixture = vi.hoisted(() => ({ settings: null as AppSettings | null, patchSettings: vi.fn() }));
vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: Object.assign(
    (select: (state: typeof fixture) => unknown) => select(fixture), { getState: () => fixture })
}));

describe('Settings > Keybindings desktop list', () => {
  it('renders one meaningful table with recorded search, a named scheme, unbound commands and rich keycaps', () => {
    fixture.settings = AppSettingsSchema.parse({
      locale: 'en-US', keymap: {
        version: 1, activeProfileId: 'p',
        profiles: [{
          id: 'p', name: 'Review keys', patches: [
            { op: 'disable', id: 'toggleSidebar' },
            { op: 'bind', binding: { id: 'review', commandId: 'autoLayout', scope: 'canvas', when: 'canvasFocus', combo: 'Hold:500:Space' } },
            { op: 'bind', binding: { id: 'review.sequence', commandId: 'autoLayout', scope: 'canvas', combo: 'Seq:Mod+K>>Mod+C' } },
          ]
        }]
      }
    });
    const html = renderToStaticMarkup(createElement(KeybindingsSection));
    expect(html).toContain('<table aria-label="Commands &amp; shortcuts"');
    expect(html).toContain('>Command</th>'); expect(html).toContain('>Shortcut</th>'); expect(html).toContain('>Context</th>');
    expect(html).toContain('Active shortcut scheme: Review keys'); expect(html).toContain('Toggle sidebar');
    expect(html).toContain('title="Unbound"'); expect(html).toContain('Space</kbd>'); expect(html).toContain('K</kbd>'); expect(html).toContain('C</kbd>');
    expect(html).toContain('Search by pressing keys'); expect(html).toContain('More shortcut actions');
    expect(html).not.toContain('canvasFocus'); expect(html).not.toContain('>toggleSidebar<');
    expect(html).not.toContain('Command macros'); expect(html).not.toContain('Shortcut diagnostics');
    expect(html).not.toContain('browser or operating system'); expect(html).not.toContain('Replace conflicting binding');
    expect(fixture.patchSettings).not.toHaveBeenCalled();
  });

  it('uses the Chinese localization without inline help or raw condition syntax', () => {
    fixture.settings = AppSettingsSchema.parse({ locale: 'zh-CN' });
    const html = renderToStaticMarkup(createElement(KeybindingsSection));
    expect(html).toContain('>命令</th>'); expect(html).toContain('>生效范围</th>');
    expect(html).toContain('当前快捷键方案：'); expect(html).toContain('更多快捷键操作');
    expect(html).not.toContain('命令宏'); expect(fixture.patchSettings).not.toHaveBeenCalled();
  });
});
