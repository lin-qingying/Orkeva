import type { KeymapBinding } from '@orkeva/shared';
import { describe, expect, it } from 'vitest';
import { buildKeybindingTree, keybindingProductCategory, type KeybindingTreeRow } from './keybinding-tree';

function row(
  id: string,
  combo: string,
  options: Partial<Omit<KeybindingTreeRow, 'binding'>> &
    { commandId?: string; scope?: string; args?: KeymapBinding['args'] } = {},
): KeybindingTreeRow {
  const { commandId = id, scope = 'global', args, ...metadata } = options;
  return {
    binding: { id, commandId, scope, combo, args },
    title: commandId,
    category: 'global',
    source: combo ? 'default' : 'unbound',
    registered: true,
    editable: true,
    ...metadata,
  };
}

describe('Keymap command tree', () => {
  it('keeps all alternatives and reports only matching binding IDs for text search', () => {
    const primary = row('redoCanvas', 'Mod+Shift+Z', { title: 'Redo' });
    const alternative = row('redoCanvas.alternate', 'Mod+Y', { commandId: 'redoCanvas', title: 'Redo', scope: 'canvas' });
    const groups = buildKeybindingTree([alternative, primary], {
      locale: 'en-US',
      query: 'Redo localized-key',
      searchFields: (entry) => [entry === alternative ? 'localized-key' : undefined],
      categoryLabel: (category) => category === 'canvas' ? '画布' : category,
    });
    expect(groups).toEqual([{
      id: 'canvas', label: '画布', commands: [{
        id: 'redoCanvas', title: 'Redo', rows: [primary, alternative], matchedBindingIds: ['redoCanvas.alternate'],
      }],
    }]);
  });

  it('uses platform-aware exact reverse lookup, not prefixes or layout-only overlaps', () => {
    const primary = row('toggleSidebar', 'Mod+B');
    const alternative = row('sidebar.extra', 'F7', { commandId: 'toggleSidebar' });
    const prefix = row('extension.prefix', 'Seq:Meta+B>>F4');
    const layoutPossible = row('extension.code', 'Meta+Code:KeyB');
    const rows = [primary, alternative, prefix, layoutPossible];
    const mac = buildKeybindingTree(rows, { locale: 'en', query: '⌘ + B', reverseGesture: 'Cmd+B', platform: 'mac' });
    expect(mac.flatMap(group => group.commands)).toEqual([{
      id: 'toggleSidebar', title: 'toggleSidebar', rows: [primary, alternative], matchedBindingIds: ['toggleSidebar'],
    }]);
    expect(buildKeybindingTree(rows, { locale: 'en', reverseGesture: 'Cmd+B', platform: 'other' })).toEqual([]);
  });

  it('filters by command state and deduplicates a synthetic row shadowed by its actual binding', () => {
    const synthetic = row('newTask', '', { title: 'New task' });
    const primary = row('newTask', 'F3', { source: 'user', title: 'New task' });
    const disabled = row('newTask.other', '', { commandId: 'newTask', title: 'New task' });
    const unbound = row('openSettings', '');
    const rows = [synthetic, disabled, unbound, primary];
    const ids = (filter: 'modified' | 'unbound') => buildKeybindingTree(rows, {
      locale: 'en-US', filter, isModified: (id) => id === disabled.binding.id,
    }).flatMap(group => group.commands);
    expect(ids('unbound').map(command => command.id)).toEqual(['openSettings']);
    expect(ids('modified')).toEqual([{
      id: 'newTask', title: 'New task', rows: [primary, disabled],
      matchedBindingIds: ['newTask', 'newTask.other'],
    }]);
  });

  it('uses semantic IDs for named macros and preserves that macro’s alternative bindings', () => {
    const review = row('macro.review.a', 'F4', {
      commandId: 'shortcut.runMacro', args: { id: 'review' }, title: 'Review',
    });
    const reviewAgain = row('macro.review.b', 'F6', {
      commandId: 'shortcut.runMacro', args: { id: 'review' }, title: 'Review',
    });
    const layout = row('macro.layout.a', '', {
      commandId: 'shortcut.runMacro', args: { id: 'layout' }, title: 'Layout',
    });
    const groups = buildKeybindingTree([reviewAgain, review, layout], { locale: 'en-US' });
    expect(groups[0]?.id).toBe('macro');
    expect(groups[0]?.commands.map(command => [command.id, command.rows.length])).toEqual([
      ['shortcut.runMacro:layout', 1], ['shortcut.runMacro:review', 2],
    ]);
    expect(buildKeybindingTree([reviewAgain, review, layout], { locale: 'en-US', filter: 'unbound' })[0]?.commands[0]?.id)
      .toBe('shortcut.runMacro:layout');
  });

  it('categorizes runtime-only workbench commands without depending on a filtered tree', () => {
    expect(keybindingProductCategory('newProject', 'global')).toBe('project');
    expect(keybindingProductCategory('showChanges', 'global')).toBe('project');
    expect(keybindingProductCategory('stopGraph', 'global')).toBe('canvas');
    expect(keybindingProductCategory('shortcut.setMode', 'global')).toBe('workbench');
    expect(keybindingProductCategory('shortcut.undoMacro', 'global')).toBe('macro');
    expect(keybindingProductCategory('example.extension', 'custom category')).toBe('extension');
  });

  it('groups localized file picker commands, including unassigned defaults', () => {
    const rows = [
      row('filePicker.focusLocation', 'F2', { title: '聚焦位置栏', category: 'file-picker', scope: 'file-picker' }),
      row('filePicker.cancel', '', { title: '取消', category: 'file-picker', scope: 'file-picker' }),
    ];
    const result = buildKeybindingTree(rows, { locale: 'zh-CN', filter: 'unbound',
      categoryLabel: id => id === 'file-picker' ? '文件选择器' : id,
    });
    expect(result).toMatchObject([{ id: 'file-picker', label: '文件选择器', commands: [{ id: 'filePicker.cancel' }] }]);
  });

  it('sorts localized categories and command titles with deterministic ID tie breaks', () => {
    const rows = [
      row('zo.extension', 'F2', { category: 'plugin-category', title: 'Tool 10' }),
      row('zz.extension', 'F3', { category: 'plugin-category', title: 'Tool 2' }),
      row('aa.extension', 'F4', { category: 'plugin-category', title: 'tool 2' }),
      row('toggleAssistant', 'F5'),
    ];
    const build = (order: readonly KeybindingTreeRow[]) => buildKeybindingTree(order, {
      locale: 'en-US',
      categoryLabel: (id) => id === 'extension' ? 'A. Extensions' : 'B. Conversations',
    });
    const result = build(rows);
    expect(result).toEqual(build([...rows].reverse()));
    expect(result.map(group => group.id)).toEqual(['extension', 'conversation']);
    expect(result[0]?.commands.map(command => command.id)).toEqual(['aa.extension', 'zz.extension', 'zo.extension']);
  });
});
