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
  'components/ui/ActionButton.tsx',
  'components/ui/ShortcutHint.tsx',
  'components/ui/ShortcutGesturePreview.tsx',
]);
const rawExpressionConsumers = new Set([
  // "Next stroke" is a sequence-engine reply, not a command lookup.
  'shell/DesktopShell.tsx',
]);

function sourceFiles(dir = sourceRoot): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /(?<!\.test)\.tsx$/.test(entry.name) ? [path] : [];
  });
}

type ViolationKind = 'wrapped-button' | 'raw-icon-action' | 'local-icon-button' | 'fixed-props-spread' |
  'manually-declared-shortcut' | 'raw-command-action' | 'missing-icon-label' | 'erases-icon-focus' | 'missing-icon-tooltip';
type Violation = { line: number; kind: ViolationKind };
const auditedButtonTags = new Set(['button', 'Button', 'ActionButton', 'IconButton']);
const applicationCommand = /\b(?:invokeShortcutCommand|shortcutCommands\.dispatch)\s*\(/;

function auditActionButtons(path: string, contents: string): Violation[] {
  const file = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations: Violation[] = [];
  const iconNames = new Set(['svg']);
  const names = new Map<string, string>();
  const componentNamespaces = new Set<string>();
  const iconNamespaces = new Set<string>();
  const definitions = new Map<string, ts.Expression | undefined>();
  const functionDefinitions = new Map<string, ts.FunctionDeclaration | undefined>();
  for (const node of file.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const bindings = node.importClause?.namedBindings;
    const icons = node.moduleSpecifier.text === 'lucide-react';
    const controls = /(?:^|\/)(?:ActionButton|Button|Tooltip|ShortcutHint)$/.test(node.moduleSpecifier.text);
    if (bindings && ts.isNamespaceImport(bindings)) {
      if (icons) iconNamespaces.add(bindings.name.text);
      if (controls) componentNamespaces.add(bindings.name.text);
    }
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const binding of bindings.elements) {
      const exported = (binding.propertyName ?? binding.name).text;
      if (icons) iconNames.add(binding.name.text);
      if (controls) names.set(binding.name.text, exported);
    }
  }
  // Recognize hand-spread shortcut props through a local alias, not only if
  // the author used one particular variable name. Ambiguous shadowed variables
  // are not treated as the outer definition.
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const name = node.name.text;
      definitions.set(name, definitions.has(name) ? undefined : node.initializer);
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      functionDefinitions.set(name, functionDefinitions.has(name) ? undefined : node);
    }
    ts.forEachChild(node, collect);
  };
  collect(file);
  const hasFixedShortcutProps = (node: ts.Expression, visited = new Set<string>()): boolean => {
    if (/\.\s*triggerProps\b|\b(?:useFixedEditorConfirmation|describeShortcutTrigger)\s*\(/.test(node.getText(file))) return true;
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some(prop => prop.name?.getText(file).replace(/["']/g, '') === 'aria-keyshortcuts' ||
        ts.isSpreadAssignment(prop) && hasFixedShortcutProps(prop.expression, visited));
    }
    if (ts.isIdentifier(node) && !visited.has(node.text)) {
      visited.add(node.text);
      const declaration = definitions.get(node.text);
      return Boolean(declaration && hasFixedShortcutProps(declaration, visited));
    }
    return ts.isParenthesizedExpression(node) && hasFixedShortcutProps(node.expression, visited);
  };
  function unalias(spelling: string, visited = new Set<string>()): string {
    if (visited.has(spelling)) return spelling;
    visited.add(spelling);
    const declaration = definitions.get(spelling);
    if (declaration && (ts.isIdentifier(declaration) || ts.isPropertyAccessExpression(declaration))) {
      return unalias(declaration.getText(file), visited);
    }
    return spelling;
  }
  function tagName(tag: ts.JsxTagNameExpression): string {
    const spelling = unalias(tag.getText(file));
    const [owner, member] = spelling.split('.');
    return member && owner && componentNamespaces.has(owner) ? member : names.get(spelling) ?? spelling;
  }
  const attrValue = (attr?: ts.JsxAttributeLike): ts.Expression | undefined => {
    if (!attr || !ts.isJsxAttribute(attr)) return undefined;
    const value = attr.initializer;
    return !value ? undefined : ts.isJsxExpression(value) ? value.expression : value;
  };
  const stringLiteral = (value?: ts.Expression) =>
    value && (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) ? value.text : undefined;

  function dispatchesCommand(value: ts.Node | undefined, seen = new Set<string>()): boolean {
    if (!value) return false;
    if (applicationCommand.test(value.getText(file))) return true;
    if (!ts.isIdentifier(value) || seen.has(value.text)) return false;
    seen.add(value.text);
    return dispatchesCommand(definitions.get(value.text) ?? functionDefinitions.get(value.text), seen);
  }
  const add = (node: ts.Node, kind: ViolationKind) => violations.push({
    line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
    kind,
  });

  // Classify children using imported or SVG glyphs rather than lexical JSX
  // count. Conditional icon/state renderers and formatting spans still qualify;
  // any visible text/unknown formatted value prevents a raw-icon diagnosis.
  const visual = (node: ts.Node): 'glyph' | 'empty' | 'text' => {
    const combine = (children: readonly ts.Node[]) => {
      const values = children.map(visual);
      return values.includes('text') ? 'text' : values.includes('glyph') ? 'glyph' : 'empty';
    };
    if (ts.isJsxText(node) || ts.isStringLiteral(node)) {
      const value = node.text.trim();
      return !value ? 'empty' : /^(?:×|⋯|…|⨯|↗|＋|\+)$/.test(value) ? 'glyph' : 'text';
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = tagName(opening.tagName);
      const spelling = unalias(opening.tagName.getText(file));
      const [owner, member] = spelling.split('.');
      if (iconNames.has(spelling) || Boolean(member && owner && iconNamespaces.has(owner))) return 'glyph';
      if (ts.isJsxElement(node) && ['span', 'div', 'i'].includes(tag)) {
        const className = stringLiteral(attrValue(opening.attributes.properties.find(prop =>
          ts.isJsxAttribute(prop) && prop.name.getText(file) === 'className')));
        const tokens = className?.split(/\s+/) ?? [];
        if (tokens.includes('sr-only') && !tokens.some(token => token.endsWith('not-sr-only'))) return 'empty';
        return combine(node.children);
      }
      return 'text';
    }
    if (ts.isJsxFragment(node)) return combine(node.children);
    if (ts.isJsxExpression(node)) return node.expression ? visual(node.expression) : 'empty';
    if (ts.isConditionalExpression(node)) return combine([node.whenTrue, node.whenFalse]);
    if (ts.isParenthesizedExpression(node)) return visual(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return visual(node.right);
    if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return 'empty';
    return 'text';
  };

  function visit(node: ts.Node, tooltip = false, affordance = false) {
    if (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) {
      const name = node.name;
      if (name && ts.isIdentifier(name) && /IconButton$/.test(name.text) && !path.endsWith('/ActionButton.tsx')) {
        add(node, 'local-icon-button');
      }
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = tagName(opening.tagName);
      if (auditedButtonTags.has(tag)) {
        const attrs = opening.attributes.properties;
        const attr = (key: string) => attrs.find(node => ts.isJsxAttribute(node) && node.name.getText(file) === key);
        const raw = tag === 'button' || tag === 'Button';
        if (tooltip || affordance) add(opening, 'wrapped-button');
        if (raw && ts.isJsxElement(node) && node.children.some(child => visual(child) === 'glyph') &&
            !node.children.some(child => visual(child) === 'text')) add(opening, 'raw-icon-action');
        if (attr('aria-keyshortcuts') && !(path.endsWith('ShortcutCaptureField.tsx') && attr('data-shortcut-capture'))) {
          add(opening, 'manually-declared-shortcut');
        }
        if (tag === 'IconButton') {
          const label = attr('label');
          const labelValue = attrValue(label);
          const labelText = stringLiteral(labelValue);
          if (!labelValue || labelText !== undefined && !labelText.trim() ||
              labelValue.kind === ts.SyntaxKind.NullKeyword || labelValue.kind === ts.SyntaxKind.FalseKeyword) add(opening, 'missing-icon-label');
          if (attrValue(attr('tooltip'))?.kind === ts.SyntaxKind.FalseKeyword) add(opening, 'missing-icon-tooltip');
        }
        if (tag === 'IconButton' && /(?:^|[\s:"'!`])outline-(?:none|hidden|0|transparent)(?:[\s"'`!]|$)/.test(attr('className')?.getText(file) ?? '')) {
          add(opening, 'erases-icon-focus');
        }
        if (attrs.some(node => ts.isJsxSpreadAttribute(node) &&
            hasFixedShortcutProps(node.expression))) add(opening, 'fixed-props-spread');
        if (raw && dispatchesCommand(attrValue(attr('onClick')))) add(opening, 'raw-command-action');
      }
      tooltip ||= tag === 'Tooltip';
      affordance ||= tag === 'ShortcutAffordance';
    }
    ts.forEachChild(node, child => visit(child, tooltip, affordance));
  }
  visit(file);
  return violations;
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

  it('keeps production action, icon and shortcut composition in shared components', () => {
    const violations: string[] = [];
    for (const path of sourceFiles()) {
      const name = relative(sourceRoot, path).split(sep).join('/');
      // Only ActionButton owns the low-level button/tooltip/shortcut assembly.
      if (name === 'components/ui/ActionButton.tsx') continue;
      for (const { line, kind } of auditActionButtons(name, readFileSync(path, 'utf8'))) {
        violations.push(name + ':' + line + ' ' + kind);
      }
    }
    expect(violations).toEqual([]);
  });

  it.each([
    ['<Tooltip content="Copy"><button>Copy</button></Tooltip>', 'wrapped-button'],
    ['import { Tooltip as Tip } from "./Tooltip"; <Tip content="Copy"><ActionButton label="Copy">Copy</ActionButton></Tip>', 'wrapped-button'],
    ['const LocalIconButton = () => <button>Do it</button>;', 'local-icon-button'],
    ['<Button {...confirm.triggerProps}>Run</Button>', 'fixed-props-spread'],
    ['const props = confirm.triggerProps; <Button {...props}>Run</Button>', 'fixed-props-spread'],
    ['const props = { "aria-keyshortcuts": "Control+Enter" }; <button {...props}>Run</button>', 'fixed-props-spread'],
    ['<button aria-keyshortcuts="Control+Enter">Run</button>', 'manually-declared-shortcut'],
    ['import { X as CloseGlyph } from "lucide-react"; <button>{open ? <CloseGlyph /> : null}</button>', 'raw-icon-action'],
    ['<button onClick={() => invokeShortcutCommand("newTask")}>New task</button>', 'raw-command-action'],
    ['<IconButton icon={<svg />} />', 'missing-icon-label'],
    ['<IconButton label="Open" icon={<svg />} className="focus-visible:outline-none" />', 'erases-icon-focus'],
    ['import { Tooltip } from "./Tooltip"; const Tip = Tooltip; <Tip><button>Copy</button></Tip>', 'wrapped-button'],
    ['import * as Icons from "lucide-react"; const Glyph = Icons.X; <button><Glyph /></button>', 'raw-icon-action'],
    ['import { X } from "lucide-react"; <button><X /><span className="sr-only">Close</span></button>', 'raw-icon-action'],
    ['const clicked = () => invokeShortcutCommand("newTask"); <button onClick={clicked}>New task</button>', 'raw-command-action'],
    ['function clicked() { shortcutCommands.dispatch("newTask"); } <Button onClick={clicked}>New task</Button>', 'raw-command-action'],
    ['<IconButton label="   " icon={<svg />} />', 'missing-icon-label'],
    ['<IconButton label="Open" tooltip={false} icon={<svg />} />', 'missing-icon-tooltip'],
  ] as const)('rejects an injected production bypass: %s', (source, kind) => {
    expect(auditActionButtons('features/probe.tsx', source).map(item => item.kind)).toContain(kind);
  });

  it('keeps text fields, native previews and non-interactive tooltip glyphs out of the action rule', () => {
    const source = `import { Info } from 'lucide-react';
      <><ShortcutAffordance>{({ triggerProps }) => <input {...triggerProps} />}</ShortcutAffordance>
      <Tooltip content="Model capability"><span><Info /></span></Tooltip>
      <button role="option"><Info />Local project</button>
      <button><TextBearingIcon /></button>
      <ActionButton label="Run" fixedShortcut={fixedEditorConfirmation}>Run</ActionButton></>`;
    expect(auditActionButtons('features/probe.tsx', source)).toEqual([]);
  });
});
