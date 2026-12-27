import { createElement, type ComponentProps, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { KeymapBinding } from '@orkeva/shared';
import { describe, expect, it, vi } from 'vitest';
import { BindingEditor, shortcutEditorExpression, shortcutEditorScope, shortcutEditorSteps } from './BindingEditor';

const fixture = vi.hoisted(() => ({ locale: 'en-US' as 'en-US' | 'zh-CN' }));
vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: (select: (state: { settings: typeof fixture }) => unknown) => select({ settings: fixture }),
}));
vi.mock('../../components/ui/Dialog', () => ({
  Dialog: ({ title, ariaLabel, children }: { title: string; ariaLabel: string; children: ReactNode }) =>
    createElement('section', { role: 'dialog', 'aria-label': ariaLabel }, createElement('h2', null, title), children),
}));

describe('shortcut editor gesture model', () => {
  it('repairs an imported picker binding in the editor without changing ordinary scope choices', () => {
    expect(shortcutEditorScope('filePicker.confirm', 'global')).toBe('file-picker');
    expect(shortcutEditorScope('filePicker.cancel', 'customScope')).toBe('file-picker');
    expect(shortcutEditorScope('editor.deleteToEnd', ' customScope ')).toBe('customScope');
  });
  it('preserves and edits existing single, hold, release and repeat expressions', () => {
    for (const expression of ['Mod+K', 'Hold:500:Space', 'Up:Enter', 'Repeat:ArrowDown', 'Tap:2:Shift']) {
      expect(shortcutEditorExpression(shortcutEditorSteps(expression))).toBe(expression);
    }
  });
  it('uses distinct slots for sequence strokes, supports special keys and refuses incomplete sequences', () => {
    expect(shortcutEditorSteps('Seq:Mod+K>>Mod+C')).toEqual(['Mod+K', 'Mod+C']);
    expect(shortcutEditorExpression(['Mod+K', 'Tab'])).toBe('Seq:Mod+K>>Tab');
    expect(shortcutEditorExpression(['G', 'G'])).toBe('Seq:G>>G');
    expect(shortcutEditorExpression(['Mod+K', ''])).toBeNull();
    expect(shortcutEditorExpression(['Tap:2:Shift', 'Enter'])).toBeNull();
    expect(shortcutEditorExpression([''])).toBeNull();
  });
});

const initial: KeymapBinding = { id: 'delete.line', commandId: 'editor.deleteToEnd', combo: 'Backspace', scope: 'canvas' };
const conflict: KeymapBinding = { id: 'internal-duplicate', commandId: 'editor.deleteSelection', combo: 'Backspace', scope: 'canvas' };

function renderBindingEditor(overrides: Partial<ComponentProps<typeof BindingEditor>> = {}) {
  return renderToStaticMarkup(createElement(BindingEditor, {
    initial,
    siblings: [],
    interval: 400,
    commandLabel: 'Delete to Line End',
    commandGroup: 'Editor Actions',
    bindingLabel: () => 'Delete Selection',
    bindingGroup: () => 'Editor Actions / Selection',
    onSave: vi.fn(() => Promise.resolve(true)),
    onClose: vi.fn(),
    ...overrides,
  }));
}

describe('desktop shortcut dialog presentation', () => {
  it('orders action, first-keystroke recorder, optional second stroke, and footer', () => {
    fixture.locale = 'en-US';
    const html = renderBindingEditor();
    expect(html).toContain('aria-label="Keyboard Shortcut"');
    expect(html).toContain('Delete to Line End');
    expect(html).toContain('in Editor Actions');
    const first = html.indexOf('aria-label="First stroke"');
    const second = html.indexOf('Second stroke', first);
    const saveButton = /<button\b[^>]*data-tooltip-content="OK"[^>]*>OK[\s\S]*?<\/button>/.exec(html);
    const footer = saveButton?.index ?? -1;
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first);
    expect(footer).toBeGreaterThan(second);
    expect(saveButton?.[0]).not.toContain('<kbd');
    expect(saveButton?.[0]).not.toContain('aria-keyshortcuts');
    const firstButton = /<button\b[^>]*aria-label="First stroke"[^>]*>/.exec(html)?.[0];
    const firstStatus = /aria-describedby="([^"]+)"/.exec(firstButton ?? '');
    expect(firstButton).toContain('type="button"');
    expect(firstButton).toContain('aria-keyshortcuts="Enter Space"');
    expect(firstButton).toContain('data-shortcut-capture="idle"');
    expect(firstButton).toContain('data-capture-state="idle"');
    expect(firstStatus?.[1]).toBeDefined();
    expect(html).toContain(`id="${firstStatus?.[1]}" role="status" class="sr-only">Click to record: Backspace`);
    expect(html).toContain('tabindex="-1" data-dialog-initial-focus="true"');
    expect(html).not.toContain('title="Recording"');
    expect(html).toContain('aria-label="Special keys for first stroke"');
    expect(html).toContain('aria-label="Special keys for second stroke"');
    expect(html).not.toContain('aria-label="Second stroke"');
    expect(html).not.toContain('Hold:500:Space');
  });

  it('renders both strokes and titled conflict groups without leaking command identifiers', () => {
    fixture.locale = 'zh-CN';
    const combo = 'Seq:Backspace>>D';
    const html = renderBindingEditor({
      initial: { ...initial, combo },
      siblings: [{ ...conflict, combo }],
      commandLabel: '删除到行尾',
      commandGroup: '编辑器操作',
      bindingLabel: () => '删除选区',
      bindingGroup: () => '编辑器操作 / 选区',
    });
    expect(html).toContain('aria-label="键盘快捷键"');
    expect(html).toContain('在 编辑器操作 中');
    expect(html).toContain('aria-label="第二次按下"');
    expect(html).toContain('aria-label="第二次按下的特殊键"');
    expect(html.match(/role="status" class="sr-only">点击录入/g)).toHaveLength(2);
    expect(html).toContain('>D</kbd>');
    expect(html).toContain('已分配给：');
    expect(html).toContain('删除选区');
    expect(html).toContain('编辑器操作 / 选区');
    expect(html).toContain('替换已有绑定');
    expect(html).toContain('同时保留');
    expect(html).not.toMatch(/data-tooltip-content="同时保留\s*\(/);
    expect(html).not.toContain('internal-duplicate');
    expect(html).not.toContain('editor.deleteSelection');
  });

  it('does not call a partial replacement “Replace existing” or put extra slots in the default dialog', () => {
    fixture.locale = 'en-US';
    const combo = 'Seq:Backspace>>D>>F6';
    const html = renderBindingEditor({
      initial: { ...initial, combo },
      siblings: [{ ...conflict, combo }, { ...conflict, id: 'locked-conflict', combo }],
      canReplace: id => id !== 'locked-conflict',
    });
    expect(html).toContain('Keep both');
    expect(html).not.toContain('Replace existing');
    expect(html).not.toContain('aria-label="Stroke 3"');
    expect(html).not.toContain('F6</kbd>');
    expect(html).toContain('· +1');
  });
});

describe('shortcut editor exclusive picker scope', () => {
  it.each(['en-US', 'zh-CN'] as const)('does not label reused F8 as a conflict (%s)', locale => {
    fixture.locale = locale;
    const zh = locale === 'zh-CN';
    const global: KeymapBinding = { id: 'toggleSidebar', commandId: 'toggleSidebar', combo: 'F8', scope: 'global' };
    const refresh: KeymapBinding = { id: 'filePicker.refresh', commandId: 'filePicker.refresh', combo: 'F8', scope: 'file-picker' };
    for (const [initial, other] of [[global, refresh], [refresh, global]] as const) {
      const html = renderBindingEditor({ initial, siblings: [other] });
      expect(html).not.toContain(zh ? '已分配给：' : 'Already assigned to:');
      expect(html).not.toContain(zh ? '可能冲突：' : 'Potential conflicts:');
      expect(html).not.toContain(zh ? '替换已有绑定' : 'Replace existing');
      expect(html).not.toContain(zh ? '同时保留' : 'Keep both');
      expect(html).toContain(`data-tooltip-content="${zh ? '确定' : 'OK'}"`);
    }
  });
});
