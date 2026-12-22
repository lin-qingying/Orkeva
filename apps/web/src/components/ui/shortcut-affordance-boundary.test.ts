import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { matchesFixedEditorConfirmation } from './fixed-editor-shortcut';
import { describeShortcutTrigger } from './shortcut-trigger-props';

const sourceRoot = fileURLToPath(new URL('../../', import.meta.url));
const sharedPrimitives = new Set([
  'components/ui/Kbd.tsx',
  'components/ui/ShortcutHint.tsx',
  'components/ui/ShortcutGesturePreview.tsx',
]);
const rawExpressionConsumers = new Set([
  // "Next stroke" is a sequence-engine reply, not a command lookup.
  'shell/DesktopShell.tsx',
  // Enter confirms the editor, not a configured command binding.
  'features/settings/BindingEditor.tsx',
]);

function sourceFiles(dir = sourceRoot): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /(?<!\.test)\.tsx$/.test(entry.name) ? [path] : [];
  });
}

describe('shared shortcut presentation', () => {
  it('owns trigger text and accessible metadata without overwriting caller descriptions', () => {
    expect(describeShortcutTrigger('Back', 'Shift+Alt+←', 'Shift+Alt+ArrowLeft', 'Go to the prior folder')).toEqual({
      title: 'Back (Shift+Alt+←)', 'aria-keyshortcuts': 'Shift+Alt+ArrowLeft', 'aria-description': 'Go to the prior folder',
    });
    expect(describeShortcutTrigger('Search', 'Double Shift', undefined, 'Find commands', {
      tooltip: false, shortcutCaption: 'Shortcut',
    })).toEqual({
      title: undefined, 'aria-keyshortcuts': undefined, 'aria-description': 'Find commands. Shortcut: Double Shift',
    });
    expect(describeShortcutTrigger('File', undefined, undefined, undefined, { title: '/path/file' }).title).toBe('/path/file');
  });

  it('keeps fixed editor confirmation inside its keyboard event and protects composition', () => {
    const keyboard = {
      key: 'Enter', ctrlKey: false, metaKey: false, keyCode: 13, isComposing: false, getModifierState: () => false,
    };
    expect(matchesFixedEditorConfirmation(keyboard)).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true })).toBe(true);
    expect(matchesFixedEditorConfirmation({ ...keyboard, metaKey: true })).toBe(true);
    expect(matchesFixedEditorConfirmation({ ...keyboard, key: 'ArrowDown', ctrlKey: true })).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true, isComposing: true })).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true, keyCode: 229 })).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true, getModifierState: key => key === 'AltGraph' })).toBe(false);
  });

  it('keeps executable command consumers from splitting tooltip, aria and badge presentation', () => {
    const violations: string[] = [];
    for (const path of sourceFiles()) {
      const name = relative(sourceRoot, path).split(sep).join('/');
      if (sharedPrimitives.has(name)) continue;
      const contents = readFileSync(path, 'utf8');
      if (/<(?:Kbd|kbd|ShortcutHint|ShortcutTooltip)\b|\buseShortcut(?:Labels|Titles)\s*\(/.test(contents) ||
          (!rawExpressionConsumers.has(name) && /<ShortcutKeycap\b/.test(contents)) ||
          /aria-keyshortcuts\s*=\s*["'][^"']*\+/.test(contents)) {
        violations.push(name);
      }
    }
    expect(violations).toEqual([]);
  });

  it('keeps command buttons composed inside the shared action components', () => {
    const violations: string[] = [];
    const actuation = new Set(['button', 'Button', 'ActionButton', 'IconButton']);
    for (const path of sourceFiles()) {
      const name = relative(sourceRoot, path).split(sep).join('/');
      if (name === 'components/ui/ActionButton.tsx') continue;
      const contents = readFileSync(path, 'utf8');
      if (!contents.includes('ShortcutAffordance')) continue;
      const file = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      function visit(node: ts.Node, insideAffordance = false) {
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
          const opening = ts.isJsxElement(node) ? node.openingElement : node;
          const tag = opening.tagName.getText(file);
          if (insideAffordance && actuation.has(tag)) violations.push(name);
          insideAffordance ||= tag === 'ShortcutAffordance';
        }
        ts.forEachChild(node, child => visit(child, insideAffordance));
      }
      visit(file);
    }
    expect(violations).toEqual([]);
  });
});
