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

describe('Settings > Keybindings action tree', () => {
  it('groups alternatives together under one command, displays inheritance, and keeps raw details out of the catalog', () => {
    fixture.settings = AppSettingsSchema.parse({
      locale: 'en-US', keymap: {
        version: 1, presetId: 'intellij', activeProfileId: 'p',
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
    expect(html).toContain('role="tree" aria-label="Commands &amp; shortcuts"');
    expect(html).toMatch(/aria-label="Canvas" aria-expanded="true" data-keymap-category="canvas"/);
    expect(html).toMatch(/aria-label="Conversation" aria-expanded="false" data-keymap-category="conversation"/);
    expect(html).toContain('Active shortcut scheme: Review keys (IntelliJ style)');
    expect(html.match(/data-keymap-command="autoLayout"/g)).toHaveLength(1);
    expect(html).toContain('data-keymap-binding="review"'); expect(html).toContain('data-keymap-binding="review.sequence"');
    expect(html).toContain('>or</span>'); expect(html).toContain('Space</kbd>'); expect(html).toContain('K</kbd>'); expect(html).toContain('C</kbd>');
    expect(html).toMatch(/aria-label="Toggle sidebar" aria-description="Unbound"/);
    expect(html).toContain('Search by pressing keys'); expect(html).toContain('More shortcut actions');
    expect(html).not.toContain('data-keymap-command="toggleAssistant"');
    expect(html).not.toContain('canvasFocus');
    expect(html).not.toContain('Shortcut diagnostics');
    expect(html).not.toContain('<table');
    expect(fixture.patchSettings).not.toHaveBeenCalled();
  });

  it('uses localized categories and alternative separators in Chinese', () => {
    fixture.settings = AppSettingsSchema.parse({ locale: 'zh-CN', keymap: {
      version: 1, user: [{ op: 'bind', binding: { id: 'review', commandId: 'autoLayout', combo: 'Ctrl+K', scope: 'canvas' } }],
    } });
    const html = renderToStaticMarkup(createElement(KeybindingsSection));
    expect(html).toContain('role="tree" aria-label="命令与快捷键"');
    expect(html).toContain('aria-label="工作台"'); expect(html).toContain('aria-label="画布"');
    expect(html).toContain('>或</span>');
    expect(html).toContain('当前快捷键方案：'); expect(html).toContain('更多快捷键操作');
    expect(fixture.patchSettings).not.toHaveBeenCalled();
  });
});
