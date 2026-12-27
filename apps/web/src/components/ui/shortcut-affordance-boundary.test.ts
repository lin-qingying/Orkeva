import { readdirSync, readFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { fixedEditorConfirmationDecision, matchesFixedEditorConfirmation } from './fixed-editor-shortcut';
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

type ViolationKind = 'wrapped-button' | 'raw-icon-action' | 'raw-labeled-glyph-action' | 'local-icon-button' | 'fixed-props-spread' |
  'manually-declared-shortcut' | 'raw-command-action' | 'missing-icon-label' | 'erases-icon-focus' |
  'missing-icon-tooltip' | 'transparent-hit-target' | 'local-touch-target-policy' | 'exposed-action-glyph' | 'uncomposed-native-action';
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

  // Follow local functions invoked by the handler (and named aliases), not
  // arbitrary command-name strings or nested declarations never invoked.
  function dispatchesCommand(value: ts.Node | undefined, seen = new Set<string>()): boolean {
    if (!value) return false;
    if (ts.isIdentifier(value)) {
      if (seen.has(value.text)) return false;
      seen.add(value.text);
      return dispatchesCommand(definitions.get(value.text) ?? functionDefinitions.get(value.text), seen);
    }
    if (ts.isCallExpression(value)) {
      if (applicationCommand.test(value.expression.getText(file) + '(')) return true;
      if (ts.isIdentifier(value.expression) && dispatchesCommand(value.expression, seen)) return true;
      if (value.arguments.some(argument => ts.isArrowFunction(argument) && dispatchesCommand(argument.body, seen))) return true;
    }
    if (ts.isFunctionDeclaration(value) || ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
      return dispatchesCommand(value.body, seen);
    }
    // Do not classify data reads within arbitrary calls as command dispatches.
    if (ts.isCallExpression(value)) return false;
    return ts.forEachChild(value, child => ts.isIdentifier(child) || ts.isFunctionDeclaration(child)
      ? undefined : dispatchesCommand(child, seen) || undefined) === true;
  }

  function staticClassText(value?: ts.Expression): string {
    if (!value) return '';
    if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
    if (ts.isTemplateExpression(value)) return [value.head.text, ...value.templateSpans.flatMap(span =>
      [staticClassText(span.expression), span.literal.text])].join(' ');
    if (ts.isConditionalExpression(value)) return [staticClassText(value.whenTrue), staticClassText(value.whenFalse)].join(' ');
    if (ts.isParenthesizedExpression(value)) return staticClassText(value.expression);
    if (ts.isBinaryExpression(value)) return [staticClassText(value.left), staticClassText(value.right)].join(' ');
    // Bounded common class builders: leave dynamically imported CSS to UI tests.
    if (ts.isCallExpression(value) && /^(?:clsx|cn|classNames)$/.test(value.expression.getText(file))) {
      return value.arguments.map(staticClassText).join(' ');
    }
    return '';
  }
  function parseClassTokens(attrs: ts.JsxAttributes) {
    return staticClassText(attrValue(attrs.properties.find(prop =>
      ts.isJsxAttribute(prop) && prop.name.getText(file) === 'className'))).split(/\s+/).filter(Boolean);
  }
  const utility = (token: string) => (token.split(':').at(-1) ?? '').replace(/^!|!$/g, '');
  const zeroOpacity = (token: string) => /^(?:opacity-0|opacity-\[(?:0|0%|0\.0+)\])$/.test(utility(token));
  const erasesFocus = (token: string) => {
    const declaration = utility(token);
    const focus = /(?:^|:)(?:focus|focus-visible|focus-within):/.test(token);
    return /^(?:outline-(?:none|hidden|0|transparent)|outline:0)$/.test(declaration) ||
      focus && (zeroOpacity(token) || /^(?:invisible|hidden|ring-(?:0|transparent)|outline-\[0\])$/.test(declaration));
  };
  const hasTransparentSurface = (classes: string[]) =>
    classes.some(token => zeroOpacity(token) && !/^(?:hover|focus|active|disabled|aria-|data-)/.test(token)) &&
      !classes.some(token => /^!?pointer-events-none!?$/.test(token));

  function resolveStatic(value: ts.Expression, seen = new Set<string>()): ts.Expression | undefined {
    if (ts.isAsExpression(value) || ts.isParenthesizedExpression(value) || ts.isSatisfiesExpression(value)) {
      return resolveStatic(value.expression, seen);
    }
    if (!ts.isIdentifier(value)) return value;
    if (seen.has(value.text)) return undefined;
    seen.add(value.text);
    const declaration = definitions.get(value.text);
    return declaration ? resolveStatic(declaration, seen) : value;
  }

  // Filtering a static catalogue changes membership but not an entry's shape.
  // Do not treat map/flatMap or arbitrary calls as transparent transforms.
  function staticCatalogue(value: ts.Expression, depth = 0): ts.Expression | undefined {
    if (depth > 16) return undefined;
    const expression = resolveStatic(value);
    if (expression && ts.isCallExpression(expression) &&
        ts.isPropertyAccessExpression(expression.expression) && expression.expression.name.text === 'filter') {
      return staticCatalogue(expression.expression.expression, depth + 1);
    }
    if (expression && ts.isCallExpression(expression) && /^(?:React\.)?useMemo$/.test(expression.expression.getText(file))) {
      const callback = expression.arguments[0];
      if (callback && (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback))) {
        const returns = ts.isBlock(callback.body)
          ? callback.body.statements.flatMap(stmt => ts.isReturnStatement(stmt) && stmt.expression ? [stmt.expression] : [])
          : [callback.body];
        if (returns.length === 1) return staticCatalogue(returns[0]!, depth + 1);
      }
    }
    return expression;
  }

  function isImportedGlyph(spelling: string): boolean {
    const name = unalias(spelling);
    const [owner, member] = name.split('.');
    if (iconNames.has(name) || Boolean(member && owner && iconNamespaces.has(owner))) return true;
    const declaration = definitions.get(name);
    // Conditional icon state is still a glyph, not a new semantic image.
    const known = (value: ts.Expression, seen: Set<string>): boolean => {
      if (ts.isParenthesizedExpression(value) || ts.isAsExpression(value)) return known(value.expression, seen);
      if (ts.isConditionalExpression(value)) return known(value.whenTrue, seen) && known(value.whenFalse, seen);
      if (!ts.isIdentifier(value) && !ts.isPropertyAccessExpression(value)) return false;
      const spelling = unalias(value.getText(file));
      const [namespace, glyph] = spelling.split('.');
      if (iconNames.has(spelling) || Boolean(glyph && namespace && iconNamespaces.has(namespace))) return true;
      if (seen.has(spelling)) return false;
      const target = definitions.get(spelling);
      return Boolean(target && known(target, new Set([...seen, spelling])));
    };
    return Boolean(declaration && known(declaration, new Set([name])));
  }

  // Catch common statically defined icon catalogues used with Array.map:
  // <entry.Icon /> or ({ icon: Glyph }) => <Glyph />. Keep unexplained custom
  // components and prop-driven values out of a glyph diagnosis.
  function mappedGlyph(tag: ts.JsxTagNameExpression): boolean {
    let start: ts.Node = tag;
    let direct = tag.getText(file);
    // The same local icon name may exist in distinct map callbacks.
    let declaration: ts.Expression | undefined;
    for (let scope: ts.Node | undefined = tag.parent; scope; scope = scope.parent) {
      if (!ts.isBlock(scope)) continue;
      const local = scope.statements.flatMap(stmt => ts.isVariableStatement(stmt) ? [...stmt.declarationList.declarations] : [])
        .find(item => ts.isIdentifier(item.name) && item.name.text === direct && item.getStart(file) < tag.getStart(file));
      if (local) { declaration = local.initializer; break; }
    }
    declaration ??= definitions.get(direct);
    if (declaration && ts.isPropertyAccessExpression(declaration)) {
      direct = declaration.getText(file);
      start = declaration;
    }
    const [binding, member] = direct.split('.');
    for (let parent: ts.Node | undefined = start.parent; parent; parent = parent.parent) {
      if (!ts.isArrowFunction(parent) && !ts.isFunctionExpression(parent)) continue;
      const call: ts.Node = parent.parent;
      const parameter = parent.parameters[0]?.name;
      if (!parameter || !ts.isCallExpression(call) || call.arguments[0] !== parent ||
          !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'map') continue;
      let property: string | undefined;
      if (ts.isIdentifier(parameter) && parameter.text === binding) property = member;
      if (ts.isObjectBindingPattern(parameter) && !member) {
        const part = parameter.elements.find(item => ts.isIdentifier(item.name) && item.name.text === binding);
        property = part?.propertyName?.getText(file).replace(/['"]/g, '') ?? (part ? direct : undefined);
      }
      // Tuple catalogues (e.g. [id, displayName, Glyph]) have the same
      // decorative glyph ownership as object catalogues.
      const tupleIndex = ts.isArrayBindingPattern(parameter) && !member
        ? parameter.elements.findIndex(element => ts.isBindingElement(element) && ts.isIdentifier(element.name) && element.name.text === binding) : -1;
      if (tupleIndex >= 0) {
        const catalog = staticCatalogue(call.expression.expression);
        return !!catalog && ts.isArrayLiteralExpression(catalog) && catalog.elements.length > 0 &&
          catalog.elements.every(element => {
            const row = resolveStatic(element);
            return !!row && ts.isArrayLiteralExpression(row) && !!row.elements[tupleIndex] &&
              isImportedGlyph(row.elements[tupleIndex]!.getText(file));
          });
      }
      if (!property) continue;
      const catalog = staticCatalogue(call.expression.expression);
      return !!catalog && ts.isArrayLiteralExpression(catalog) && catalog.elements.length > 0 &&
        catalog.elements.every(element => {
          const entry = resolveStatic(element);
          if (!entry || !ts.isObjectLiteralExpression(entry)) return false;
          const field = entry.properties.find(item => item.name?.getText(file).replace(/['"]/g, '') === property);
          return !!field && (ts.isPropertyAssignment(field)
            ? isImportedGlyph(field.initializer.getText(file)) : ts.isShorthandPropertyAssignment(field) && isImportedGlyph(field.name.text));
        });
    }
    return false;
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
      if (isImportedGlyph(opening.tagName.getText(file)) || mappedGlyph(opening.tagName)) return 'glyph';
      if (ts.isJsxElement(node) && ['span', 'div', 'i', 'small'].includes(tag)) {
        const tokens = parseClassTokens(opening.attributes);
        // Text absent initially still makes an icon-only mobile control, even
        // if a larger viewport later renders the caption (e.g. hidden sm:inline).
        if (tokens.some(token => /^(?:hidden|invisible|sr-only)$/.test(token))) return 'empty';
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

  // Text beside an imported glyph is still an action; the shared button
  // owns its icon's decorative semantics, keyboard and tooltip composition.
  function hasGlyph(node: ts.Node): boolean {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      if (isImportedGlyph(opening.tagName.getText(file)) || mappedGlyph(opening.tagName)) return true;
      return ts.isJsxElement(node) && node.children.some(hasGlyph);
    }
    if (ts.isJsxFragment(node)) return node.children.some(hasGlyph);
    if (ts.isJsxExpression(node)) return !!node.expression && hasGlyph(node.expression);
    if (ts.isConditionalExpression(node)) return hasGlyph(node.whenTrue) || hasGlyph(node.whenFalse);
    if (ts.isParenthesizedExpression(node)) return hasGlyph(node.expression);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return hasGlyph(node.right);
    return false;
  }

  // Unnamed glyph markup inside shared actions still needs to use the
  // decorative slot or a shared decorative glyph owner. Named images and
  // explicitly hidden paint remain legitimate custom content.
  function hasExposedGlyph(node: ts.Node, seen = new Set<string>()): boolean {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const attr = (name: string) => opening.attributes.properties.find(prop =>
        ts.isJsxAttribute(prop) && prop.name.getText(file) === name);
      const hidden = attr('aria-hidden'), value = attrValue(hidden);
      if (hidden && (!value || value.kind === ts.SyntaxKind.TrueKeyword || stringLiteral(value) === 'true')) return false;
      if (isImportedGlyph(opening.tagName.getText(file)) || mappedGlyph(opening.tagName)) {
        const label = attrValue(attr('aria-label')) ?? attrValue(attr('aria-labelledby'));
        return !label || stringLiteral(label) === '';
      }
      return ts.isJsxElement(node) && node.children.some(child => hasExposedGlyph(child, seen));
    }
    if (ts.isJsxFragment(node)) return node.children.some(child => hasExposedGlyph(child, seen));
    if (ts.isJsxExpression(node)) return !!node.expression && hasExposedGlyph(node.expression, seen);
    if (ts.isConditionalExpression(node)) return hasExposedGlyph(node.whenTrue, seen) || hasExposedGlyph(node.whenFalse, seen);
    if (ts.isParenthesizedExpression(node)) return hasExposedGlyph(node.expression, seen);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return hasExposedGlyph(node.right, seen);
    if (ts.isIdentifier(node) && !seen.has(node.text)) {
      const definition = definitions.get(node.text);
      if (definition) return hasExposedGlyph(definition, new Set([...seen, node.text]));
    }
    return false;
  }

  // Native composite primitives own focus, selection and keyboard routing;
  // their items/triggers are not ordinary hover-tooltip action buttons.
  // Exemption is limited to those components *and* their real role/owner props.
  function specializedSelector(opening: ts.JsxOpeningLikeElement): boolean {
    const attr = (name: string) => opening.attributes.properties.find(p => ts.isJsxAttribute(p) && p.name.getText(file) === name);
    const role = stringLiteral(attrValue(attr('role')));
    // The recorder is an input surface with its own keyboard/IME lifecycle;
    // it uses the low-level native Button, and its decorative status has an
    // independently named live region. Exposed SVGs still fail the rule above.
    if (path === 'features/settings/ShortcutCaptureField.tsx') {
      return Boolean(attr('data-shortcut-capture') && attr('aria-label') && attr('aria-describedby') &&
        attr('aria-keyshortcuts') && attr('onClick') && attr('onBlur') && attr('onCompositionStart'));
    }
    const negativeTabStop = () => {
      const tab = attrValue(attr('tabIndex'));
      return !!tab && (stringLiteral(tab) === '-1' || (ts.isPrefixUnaryExpression(tab) &&
        tab.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(tab.operand) && tab.operand.text === '1'));
    };
    if (path === 'components/ui/MenuSurface.tsx') {
      const isMenuRole = (value?: ts.Expression): boolean => !!value && (ts.isConditionalExpression(value)
        ? isMenuRole(value.whenTrue) && isMenuRole(value.whenFalse)
        : ['menuitem', 'menuitemradio', 'menuitemcheckbox'].includes(stringLiteral(value) ?? ''));
      return Boolean(isMenuRole(attrValue(attr('role'))) && attr('data-menu-item') && negativeTabStop() && attr('onClick'));
    }
    if (['components/ui/ModelSelect.tsx', 'components/ui/Select.tsx', 'features/chat/ComposerProjectPicker.tsx', 'features/chat/RichComposer.tsx'].includes(path) &&
        role === 'option') return Boolean(attr('aria-selected') && negativeTabStop() && attr('onMouseDown'));
    if (['components/ui/Select.tsx', 'components/ui/ModelSelect.tsx', 'features/chat/ReasoningEffortPicker.tsx'].includes(path)) {
      return Boolean(['listbox', 'dialog'].includes(stringLiteral(attrValue(attr('aria-haspopup'))) ?? '') &&
        attr('aria-expanded') && attr('aria-controls') && attr('onKeyDown') && attr('onClick') && (attr('aria-label') || attr('aria-labelledby')));
    }
    return false;
  }

  function visit(node: ts.Node, tooltip = false, affordance = false, hiddenSurface = false) {
    if (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) {
      const name = node.name;
      if (name && ts.isIdentifier(name) && /IconButton$/.test(name.text) && !path.endsWith('/ActionButton.tsx')) {
        add(node, 'local-icon-button');
      }
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const opening = ts.isJsxElement(node) ? node.openingElement : node;
      const tag = tagName(opening.tagName);
      if (opening.attributes.properties.some(node => ts.isJsxAttribute(node) &&
          node.name.getText(file) === 'data-action-touch-target')) add(opening, 'local-touch-target-policy');
      const classes = parseClassTokens(opening.attributes);
      const hiddenHere = hasTransparentSurface(classes);
      if (auditedButtonTags.has(tag)) {
        const attrs = opening.attributes.properties;
        const attr = (key: string) => attrs.find(node => ts.isJsxAttribute(node) && node.name.getText(file) === key);
        const raw = tag === 'button' || tag === 'Button';
        // A business action still has native activation responsibilities even
        // when it has no icon, shortcut or tooltip. Only Button's forwarding
        // element and real composite controls own an intrinsic button here.
        if (tag === 'button') {
          const forwardingBase = path === 'components/ui/Button.tsx' && stringLiteral(attrValue(attr('type'))) === 'button' &&
            attrs.some(ts.isJsxSpreadAttribute) && Boolean(attr('onKeyDown'));
          if (!forwardingBase && !specializedSelector(opening)) add(opening, 'uncomposed-native-action');
        }
        if (tooltip || affordance) add(opening, 'wrapped-button');
        if (ts.isJsxElement(node) && node.children.some(child => hasExposedGlyph(child))) add(opening, 'exposed-action-glyph');
        for (const slot of ['children', 'trailing']) {
          const value = attrValue(attr(slot));
          if (value && hasExposedGlyph(value)) add(opening, 'exposed-action-glyph');
        }
        if (raw && ts.isJsxElement(node) && node.children.some(child => visual(child) === 'glyph') &&
            !node.children.some(child => visual(child) === 'text')) add(opening, 'raw-icon-action');
        else if (raw && ts.isJsxElement(node) && !specializedSelector(opening) && node.children.some(hasGlyph)) add(opening, 'raw-labeled-glyph-action');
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
        if ((tag === 'IconButton' || tag === 'ActionButton') && classes.some(erasesFocus)) add(opening, 'erases-icon-focus');
        if (hiddenHere || hiddenSurface) add(opening, 'transparent-hit-target');
        if (tag === 'IconButton' && attrValue(attr('icon')) &&
            ts.isJsxSelfClosingElement(attrValue(attr('icon')) as ts.Expression)) {
          const icon = attrValue(attr('icon')) as ts.JsxSelfClosingElement;
          if (hasTransparentSurface(parseClassTokens(icon.attributes))) add(opening, 'transparent-hit-target');
        }
        if (attrs.some(node => ts.isJsxSpreadAttribute(node) &&
            hasFixedShortcutProps(node.expression))) add(opening, 'fixed-props-spread');
        if (raw && dispatchesCommand(attrValue(attr('onClick')))) add(opening, 'raw-command-action');
      }
      if (tag === 'a' && (hiddenHere || hiddenSurface)) add(opening, 'transparent-hit-target');
      if (['div', 'span', 'section', 'aside', 'li'].includes(tag)) hiddenSurface ||= hiddenHere;
      tooltip ||= tag === 'Tooltip';
      affordance ||= tag === 'ShortcutAffordance';
    }
    ts.forEachChild(node, child => visit(child, tooltip, affordance, hiddenSurface));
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
      key: 'Enter', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false,
      keyCode: 13, isComposing: false, getModifierState: () => false,
    };
    expect(matchesFixedEditorConfirmation(keyboard)).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true })).toBe(true);
    expect(matchesFixedEditorConfirmation({ ...keyboard, metaKey: true })).toBe(true);
    expect(matchesFixedEditorConfirmation({ ...keyboard, key: 'ArrowDown', ctrlKey: true })).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true, isComposing: true })).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true, keyCode: 229 })).toBe(false);
    expect(matchesFixedEditorConfirmation({ ...keyboard, ctrlKey: true, getModifierState: key => key === 'AltGraph' })).toBe(false);
    expect(fixedEditorConfirmationDecision({ ...keyboard, ctrlKey: true, repeat: true })).toBe('repeat');
    expect(fixedEditorConfirmationDecision({ ...keyboard, metaKey: true, repeat: true })).toBe('repeat');
    expect(fixedEditorConfirmationDecision({ ...keyboard, ctrlKey: true, shiftKey: true })).toBe('pass');
    expect(fixedEditorConfirmationDecision({ ...keyboard, metaKey: true, altKey: true })).toBe('pass');
    expect(fixedEditorConfirmationDecision({ ...keyboard, ctrlKey: true, metaKey: true })).toBe('pass');
    expect(fixedEditorConfirmationDecision({ ...keyboard, ctrlKey: true, isComposing: true, repeat: true })).toBe('pass');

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

  it('keeps shortcut settings, the idle recorder and the shared switch on shared button activation', () => {
    const files = [
      'components/ui/Switch.tsx',
      'features/settings/BindingEditor.tsx',
      'features/settings/ShortcutCaptureField.tsx',
      'features/settings/ShortcutDiagnostics.tsx',
      'features/settings/KeybindingsSection.tsx',
      'features/settings/KeybindingTree.tsx',
    ];
    const raw: string[] = [];
    for (const name of files) {
      const ast = ts.createSourceFile(name, readFileSync(resolve(sourceRoot, name), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const check = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(ast) === 'button') {
          raw.push(name + ':' + (ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1));
        }
        ts.forEachChild(node, check);
      };
      check(ast);
    }
    // Treeitems aren't native buttons: their explicit action guard leaves
    // Arrow navigation independent of the browser's native click policy.
    expect(raw).toEqual([]);
    const tree = readFileSync(resolve(sourceRoot, 'features/settings/KeybindingTree.tsx'), 'utf8');
    expect(tree.match(/consumeRepeatedNativeActivation\(e\)/g)).toHaveLength(2);
  });

  it('keeps production action, icon and shortcut composition in shared components', () => {
    const violations: string[] = [];
    for (const path of sourceFiles()) {
      const name = relative(sourceRoot, path).split(sep).join('/');
      // Only ActionButton owns the low-level button/tooltip/shortcut assembly.
      for (const { line, kind } of auditActionButtons(name, readFileSync(path, 'utf8'))) {
        if (name === 'components/ui/ActionButton.tsx' && kind !== 'uncomposed-native-action') continue;
        violations.push(name + ':' + line + ' ' + kind);
      }
    }
    expect(violations).toEqual([]);
  });

  it.each([
    ['import { X } from "lucide-react"; <ActionButton label="Close"><X />Close</ActionButton>', 'exposed-action-glyph'],
    ['import * as Glyphs from "lucide-react"; const Icon = Glyphs.X; <ActionButton label="Close"><span>{open && <Icon />}</span>Close</ActionButton>', 'exposed-action-glyph'],
    ['import { X } from "lucide-react"; const row = [{ icon: X }]; const visible = useMemo(() => row.filter(Boolean), []); visible.map(entry => { const Icon = entry.icon; return <ActionButton label="X"><Icon/>Close</ActionButton>; });', 'exposed-action-glyph'],
    ['import { X } from "lucide-react"; const decoration = <X />; <ActionButton label="Close" trailing={decoration}>Close</ActionButton>', 'exposed-action-glyph'],
    ['import { X as Glyph } from "lucide-react"; import { ActionButton as Act } from "./ActionButton"; <Act label="Close" children={<span><Glyph/>Close</span>} />', 'exposed-action-glyph'],
    ['import { X, Plus } from "lucide-react"; const Glyph = expanded ? X : Plus; <ActionButton label="Toggle"><Glyph /></ActionButton>', 'exposed-action-glyph'],
    ['import { X } from "lucide-react"; <ActionButton label="Close"><X aria-hidden={false}/>Close</ActionButton>', 'exposed-action-glyph'],
    ['<Tooltip content="Copy"><button>Copy</button></Tooltip>', 'wrapped-button'],
    ['import { Tooltip as Tip } from "./Tooltip"; <Tip content="Copy"><ActionButton label="Copy">Copy</ActionButton></Tip>', 'wrapped-button'],
    ['const LocalIconButton = () => <button>Do it</button>;', 'local-icon-button'],
    ['<Button {...confirm.triggerProps}>Run</Button>', 'fixed-props-spread'],
    ['const props = confirm.triggerProps; <Button {...props}>Run</Button>', 'fixed-props-spread'],
    ['const props = { "aria-keyshortcuts": "Control+Enter" }; <button {...props}>Run</button>', 'fixed-props-spread'],
    ['<button aria-keyshortcuts="Control+Enter">Run</button>', 'manually-declared-shortcut'],
    ['import { X as CloseGlyph } from "lucide-react"; <button>{open ? <CloseGlyph /> : null}</button>', 'raw-icon-action'],
    ['import { X } from "lucide-react"; <button><X />Close</button>', 'raw-labeled-glyph-action'],
    ['import { X } from "lucide-react"; <Button><span><X />Close</span></Button>', 'raw-labeled-glyph-action'],
    ['import { X } from "lucide-react"; [{ label: "Close", icon: X }].filter(x => x.label).map(item => { const Glyph = item.icon; return <button><Glyph /><span>{item.label}</span></button>; });', 'raw-labeled-glyph-action'],
    ['import { X } from "lucide-react"; ([[1, "Close", X]] as const).map(([id, label, Icon]) => <button key={id}><Icon />{label}</button>)', 'raw-labeled-glyph-action'],
    ['import * as Icons from "lucide-react"; <button><Icons.X /><span>Close</span></button>', 'raw-labeled-glyph-action'],
    ['<button onClick={() => invokeShortcutCommand("newTask")}>New task</button>', 'raw-command-action'],
    ['<IconButton icon={<svg />} />', 'missing-icon-label'],
    ['<IconButton label="Close" icon={<svg />} data-action-touch-target="compact" />', 'local-touch-target-policy'],
    ['<a href="/report.svg" data-action-touch-target="minimum" download>File</a>', 'local-touch-target-policy'],
    ['<IconButton label="Open" icon={<svg />} className="focus-visible:outline-none" />', 'erases-icon-focus'],
    ['import { Tooltip } from "./Tooltip"; const Tip = Tooltip; <Tip><button>Copy</button></Tip>', 'wrapped-button'],
    ['import * as Icons from "lucide-react"; const Glyph = Icons.X; <button><Glyph /></button>', 'raw-icon-action'],
    ['import { X } from "lucide-react"; <button><X /><span className="sr-only">Close</span></button>', 'raw-icon-action'],
    ['const clicked = () => invokeShortcutCommand("newTask"); <button onClick={clicked}>New task</button>', 'raw-command-action'],
    ['function clicked() { shortcutCommands.dispatch("newTask"); } <Button onClick={clicked}>New task</Button>', 'raw-command-action'],
    ['<IconButton label="   " icon={<svg />} />', 'missing-icon-label'],
    ['<IconButton label="Open" tooltip={false} icon={<svg />} />', 'missing-icon-tooltip'],
    ["import { X } from \"lucide-react\"; <button><X /><span className=\"hidden sm:inline\">Close</span></button>", "raw-icon-action"],
    ["import { X } from \"lucide-react\"; const entries = [{ glyph: X, label: \"Close\" }] as const; entries.map(({ glyph: Glyph, label }) => <button><Glyph /><span className=\"hidden md:block\">{label}</span></button>);", "raw-icon-action"],
    ["import * as Icons from \"lucide-react\"; const entries = [{ Icon: Icons.X }]; entries.map(item => { const Glyph = item.Icon; return <button><Glyph /></button>; });", "raw-icon-action"],
    ["function execute() { invokeShortcutCommand(\"newTask\"); } const wrapper = () => execute(); <button onClick={() => wrapper()}>New task</button>", "raw-command-action"],
    ["<ActionButton label=\"Open\" className={clsx(open && \"focus-visible:ring-0\")}>Open</ActionButton>", "erases-icon-focus"],
    ["<IconButton label=\"Open\" icon={<svg />} className=\"focus-visible:opacity-0\" />", "erases-icon-focus"],
    ["<IconButton label=\"Open\" icon={<svg />} className={inDetail ? \"opacity-0 group-hover:opacity-100\" : \"\"} />", "transparent-hit-target"],
    ["<div className=\"opacity-0 group-hover:opacity-100\"><IconButton label=\"Open\" icon={<svg />} /></div>", "transparent-hit-target"],
    ["<IconButton label=\"New project\" icon={<svg className=\"opacity-0 group-hover:opacity-100\"/>} />", "transparent-hit-target"],
    ["<div className=\"opacity-0 group-hover:opacity-100\"><a href=\"/report.svg\" download>File</a></div>", "transparent-hit-target"],
  ] as const)('rejects an injected production bypass: %s', (source, kind) => {
    expect(auditActionButtons('features/probe.tsx', source).map(item => item.kind)).toContain(kind);
  });

  it('keeps ordinary text actions in shared controls, not a whole-file or role-only escape hatch', () => {
    const detect = (path: string, jsx: string) => auditActionButtons(path, jsx).map(item => item.kind);
    for (const example of [
      ['features/probe.tsx', '<button type="button" onClick={save}>Save</button>'],
      ['components/ui/ModelSelect.tsx', '<button onClick={retry}>Retry</button>'],
      ['components/ui/Button.tsx', '<button onClick={choose}>Unrelated action</button>'],
      ['components/ui/Select.tsx', '<button role="option" aria-selected={active} tabIndex={0} onMouseDown={hold}>Fake option</button>'],
      ['components/ui/MenuSurface.tsx', '<button data-menu-item="" role="button" tabIndex={-1} onClick={choose}>Fake menu</button>'],
    ]) expect(detect(example[0]!, example[1]!)).toContain('uncomposed-native-action');
    expect(detect('features/probe.tsx', '<ActionButton label="Save" onClick={save}>Save</ActionButton>')).toEqual([]);
  });

  it('keeps text fields, native previews and non-interactive tooltip glyphs out of the action rule', () => {
    const source = `import { Info } from 'lucide-react';
      <><ShortcutAffordance>{({ triggerProps }) => <input {...triggerProps} />}</ShortcutAffordance>
      <Tooltip content="Model capability"><span><Info /></span></Tooltip>
      <Button><TextBearingIcon /></Button>
      <ActionButton label="Run" fixedShortcut={fixedEditorConfirmation}>Run</ActionButton>
      <Button onClick={() => lookupCommand("other")}>Not a dispatch</Button>
      <ActionButton label="Details" icon={<Info />} />
      <ActionButton label="Status"><svg role="img" aria-label="Bank logo" /></ActionButton>
      <ActionButton label="Details"><span aria-hidden="true"><Info /></span>Details</ActionButton>
      <div className="opacity-0 pointer-events-none"><a href="/report.svg" download>File</a></div>
      <ContextActionGroup><IconButton label="Open" icon={<Info />} visibility="contextual" /></ContextActionGroup></>`;
    expect(auditActionButtons('features/probe.tsx', source)).toEqual([]);
    const native = `import { Info } from 'lucide-react'; <button role="option" aria-selected={true} tabIndex={-1} onMouseDown={keepFocus}><Info aria-hidden />Local project</button>`;
    expect(auditActionButtons('components/ui/Select.tsx', native)).toEqual([]);
    expect(auditActionButtons('features/probe.tsx', native).map(item => item.kind)).toContain('raw-labeled-glyph-action');
  });
});
