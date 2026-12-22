import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const shared = 'components/ui/Dialog.tsx';

function sourceFiles(dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : [];
  });
}

type Violation = { line: number; message: string };

function inspectDialogBoundary(contents: string): Violation[] {
  const source = ts.createSourceFile('fixture.tsx', contents, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations: Violation[] = [];
  const names = new Set(['Dialog']);
  const namespaces = new Set<string>();
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier) ||
        !/(?:^|\/)Dialog$/.test(node.moduleSpecifier.text)) continue;
    const bindings = node.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    if (bindings && ts.isNamedImports(bindings)) for (const binding of bindings.elements) {
      if ((binding.propertyName ?? binding.name).text === 'Dialog') names.add(binding.name.text);
    }
  }
  const add = (node: ts.Node, message: string) => violations.push({
    line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
    message,
  });
  function walk(node: ts.Node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText(source);
      const attributes = new Map<string, ts.JsxAttribute>(node.attributes.properties.flatMap(attr =>
        ts.isJsxAttribute(attr) ? [[attr.name.getText(source), attr]] : []));
      const value = (name: string) => attributes.get(name)?.initializer?.getText(source) ?? '';
      const bareValue = (name: string) => value(name).replace(/[{}'"\s]/g, '');
      const isDialog = names.has(tag) || tag.endsWith('.Dialog') && namespaces.has(tag.slice(0, -7));
      if (isDialog) {
        if (attributes.has('isolateFocus') || attributes.has('trapFocus')) add(node, 'focus isolation must not be opt-in');
        const hidden = attributes.has('hideHeader') && bareValue('hideHeader') !== 'false';
        const label = hidden ? 'ariaLabel' : 'title';
        // The Dialog props also enforce this for computed values and spreads.
        if ((!value(label) || !bareValue(label)) && !node.attributes.properties.some(ts.isJsxSpreadAttribute)) {
          add(node, 'provide a visible title or an accessible hidden title');
        }
      } else {
        // Look for the concrete former bypass: a full fixed, pointer-interactive
        // viewport shield painted by an ordinary JSX element. Deliberate
        // nonmodal popovers do not intercept hits across the viewport.
        const classValue = value('className');
        const coversViewport = /\bfixed\b/.test(classValue) && /\binset-0\b/.test(classValue);
        const interactive = [...attributes.keys()].some(attribute =>
          /^on(?:Click|MouseDown|PointerDown|TouchStart)(?:Capture)?$/.test(attribute));
        const visuallyBlocking = coversViewport && interactive && /(?:\bbg-|\bbackdrop-)/.test(classValue) &&
          !/\bpointer-events-none\b/.test(classValue);
        const declaredModal = attributes.has('aria-modal') && bareValue('aria-modal') !== 'false';
        if (visuallyBlocking || declaredModal) add(node, 'use the shared Dialog for a blocking modal surface');
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(source);
  return violations;
}

describe('workbench modal component boundary', () => {
  it('keeps side-effecting native forms behind the common composing-Enter boundary', () => {
    const approved = new Set([
      'components/ui/EditorForm.tsx',
      // Address navigation owns a separate compose, modified Enter and apply-path contract.
      'components/ui/WorkspacePathPicker.tsx',
    ]);
    const findings: string[] = [];
    for (const path of sourceFiles()) {
      const name = relative(root, path).split(sep).join('/');
      if (approved.has(name)) continue;
      const source = ts.createSourceFile(name, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const walk = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(source) === 'form' &&
            node.attributes.properties.some(attribute => ts.isJsxAttribute(attribute) && attribute.name.getText(source) === 'onSubmit')) {
          findings.push(name + ':' + (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1));
        }
        ts.forEachChild(node, walk);
      };
      walk(source);
    }
    expect(findings).toEqual([]);
  });

  it('requires one modal composition, safe default focus isolation and a name in app production', () => {
    const findings = sourceFiles().flatMap(path => {
      const name = relative(root, path).split(sep).join('/');
      if (name === shared) return [];
      return inspectDialogBoundary(readFileSync(path, 'utf8')).map(item => name + ':' + item.line + ' ' + item.message);
    });
    expect(findings).toEqual([]);
  });

  it('rejects the concrete viewport overlay and explicitly declared hand-made modal without blocking nonmodal popovers', () => {
    const oldDrawer = '<div className="fixed inset-0 z-40 bg-black/45 backdrop-blur-[2px]" onMouseDown={close} />';
    expect(inspectDialogBoundary(oldDrawer)).toHaveLength(1);
    expect(inspectDialogBoundary('<aside role="dialog" aria-modal={true} aria-label="Pane" />')).toHaveLength(1);
    expect(inspectDialogBoundary('<div className="pointer-events-none fixed inset-0 bg-black/30" />')).toEqual([]);
    expect(inspectDialogBoundary('<div role="dialog" aria-label="Find project" className="fixed z-50 max-w-64" />')).toEqual([]);
  });

  it('detects prior opt-in and nameless controls through imported variants', () => {
    const source = `import { Dialog as Popup } from '../../components/ui/Dialog';
      import * as Shared from './Dialog';
      <><Popup open title="Move to project" trapFocus />
      <Shared.Dialog open hideHeader />
      <Shared.Dialog open hideHeader ariaLabel="Search" />
      <Popup open title={t("projects.label")} /></>`;
    expect(inspectDialogBoundary(source).map(item => item.message)).toEqual([
      'focus isolation must not be opt-in',
      'provide a visible title or an accessible hidden title',
    ]);
  });
});
