import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));

function appFiles(dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? appFiles(path) :
      entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : [];
  });
}

function findUnguarded(text: string): number[] {
  const ast = ts.createSourceFile('editor.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const scopes = new Map<ts.Node, Map<string, ts.Node>>();
  const fields = new Set(['input', 'textarea', 'Input', 'Textarea']);
  const focusSpecificAdapters = new Set(['useEditorComposition', 'useFixedEditorConfirmation']);
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const alias = node.importClause?.namedBindings;
    if (!alias || !ts.isNamedImports(alias)) continue;
    for (const binding of alias.elements) {
      const name = (binding.propertyName ?? binding.name).text;
      if (/(?:^|\/)Input$/.test(node.moduleSpecifier.text) && ['Input', 'Textarea'].includes(name)) fields.add(binding.name.text);
      if (/(?:^|\/)(?:editor-composition|use-fixed-editor-confirmation)(?:\.[jt]sx?)?$/.test(node.moduleSpecifier.text) &&
          focusSpecificAdapters.has(name)) focusSpecificAdapters.add(binding.name.text);
    }
  }

  function bind(node: ts.Node, name: string, value: ts.Node) {
    let scope = node.parent;
    while (scope && !ts.isSourceFile(scope) && !ts.isBlock(scope)) scope = scope.parent;
    if (!scope) return;
    const bindings = scopes.get(scope) ?? new Map<string, ts.Node>();
    bindings.set(name, value);
    scopes.set(scope, bindings);
  }
  function resolveLocal(identifier: ts.Identifier): ts.Node | undefined {
    for (let ancestor: ts.Node | undefined = identifier.parent; ancestor; ancestor = ancestor.parent) {
      const declaration = scopes.get(ancestor)?.get(identifier.text);
      if (declaration) return declaration;
    }
  }
  function record(node: ts.Node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      bind(node, node.name.text, node.initializer);
    }
    if (ts.isFunctionDeclaration(node) && node.name) bind(node, node.name.text, node);
    ts.forEachChild(node, record);
  }
  record(ast);

  const approvedMembers = new Set(['isProtected', 'plainEnterDecision', 'handleKeyDown']);
  const usesSharedAdapter = (node: ts.Node): boolean => {
    if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
    const { name, expression } = node.expression;
    if (!approvedMembers.has(name.text) || !ts.isIdentifier(expression)) return false;
    const declaration = resolveLocal(expression);
    return Boolean(declaration && ts.isCallExpression(declaration) && ts.isIdentifier(declaration.expression) &&
      focusSpecificAdapters.has(declaration.expression.text));
  };
  const containsEnterComparison = (node: ts.Node): boolean => {
    if (!ts.isBinaryExpression(node) || ![ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.operatorToken.kind)) return false;
    return [[node.left, node.right], [node.right, node.left]].some(([left, right]) =>
      left && right && ts.isPropertyAccessExpression(left) && left.name.text === 'key' &&
      ts.isStringLiteralLike(right) && right.text === 'Enter');
  };
  const findings: number[] = [];
  function walk(node: ts.Node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && fields.has(node.tagName.getText(ast))) {
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute) || !['onKeyDown', 'onKeyDownCapture'].includes(attribute.name.getText(ast)) ||
            !attribute.initializer || !ts.isJsxExpression(attribute.initializer) || !attribute.initializer.expression) continue;
        const expression = attribute.initializer.expression;
        const body = ts.isIdentifier(expression) ? resolveLocal(expression) : expression;
        if (!body) continue;
        let firstEnter = Infinity;
        let firstGuard = Infinity;
        function inspect(child: ts.Node) {
          if (usesSharedAdapter(child)) firstGuard = Math.min(firstGuard, child.getStart(ast));
          if (containsEnterComparison(child)) firstEnter = Math.min(firstEnter, child.getStart(ast));
          ts.forEachChild(child, inspect);
        }
        inspect(body);
        // Look for the concrete former bypass, not a proof of arbitrary
        // callbacks: raw same-file key comparisons must go behind composition.
        if (firstEnter < Infinity && firstGuard >= firstEnter) {
          findings.push(ast.getLineAndCharacterOfPosition(firstEnter).line + 1);
        }
      }
    }
    ts.forEachChild(node, walk);
  }
  walk(ast);
  return findings;
}

describe('text editor Enter boundary', () => {
  it('keeps direct consumers on Input.onCommit or a shared composition-aware decision', () => {
    const findings = appFiles().flatMap(path => {
      const name = relative(root, path).split(sep).join('/');
      // Location's composing, stale form and alternate-path behavior is
      // separately exercised by the real WorkspacePathPicker browser gate.
      return name === 'components/ui/WorkspacePathPicker.tsx' ? [] :
        findUnguarded(readFileSync(path, 'utf8')).map(line => name + ':' + line);
    });
    expect(findings).toEqual([]);
  });

  it('rejects the former ad-hoc input commit patterns', () => {
    expect(findUnguarded(`const view = <Input onKeyDown={e => { if (e.key === 'Enter') addModel(); }} />;`)).toHaveLength(1);
    expect(findUnguarded(`const save = e => { if ('Enter' === e.key) e.currentTarget.blur(); };
      const view = <textarea onKeyDown={save} />;`)).toHaveLength(1);
    expect(findUnguarded(`import { Input as Field } from './Input';
      const view = <Field onKeyDown={e => { if (e.key !== 'Enter') return; register(); }} />;`)).toHaveLength(1);
    expect(findUnguarded(`
      function Unsafe() {
        const key = e => { if (e.key === 'Enter') addModel(); };
        return <Input onKeyDown={key} />;
      }
      function Safe() {
        const composition = useEditorComposition();
        const key = e => { if (composition.isProtected(e)) return; if (e.key === 'Enter') addModel(); };
        return <Input onKeyDown={key} />;
      }
    `)).toHaveLength(1);
  });

  it('allows semantic fields, native navigation and an editor with a real shared guard', () => {
    expect(findUnguarded(`
      function Editor() {
        const composition = useEditorComposition();
        const handle = e => {
          if (composition.isProtected(e)) return;
          if (e.key === 'Enter') choose();
        };
        return <><Input onCommit={save} /><input onKeyDown={handle} />
          <button onKeyDown={e => e.key === 'Enter' && send()} /></>;
      }
    `)).toEqual([]);
  });
});
