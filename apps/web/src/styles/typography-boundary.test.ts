import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const source = fileURLToPath(new URL('..', import.meta.url));
function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? files(path) : /\.(?:ts|tsx|css)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name) ? [path] : [];
  });
}
const pixel = /(?<![\w-])\d+(?:\.\d+)?px\b/i;
const fontUtility = /\btext-\[(?:length:)?[^\]\r\n]*?(?<![\w-])\d+(?:\.\d+)?px\b[^\]\r\n]*\]/g;
const token = /\btext-ui-\d+(?:-\d+)?px\b/g;

describe('workbench typography boundary', () => {
  it('defines each workbench token at the original 14px reference, with live rem sizing', () => {
    const css = readFileSync(join(source, 'styles/index.css'), 'utf8');
    const definitions = [...css.matchAll(/--(text-ui-(\d+(?:-\d+)?)px)\s*:\s*([^;]+);/g)];
    expect(definitions.length).toBeGreaterThan(0);
    const defined = new Set<string>();
    for (const match of definitions) {
      const name = match[1]!, reference = match[2]!, value = match[3]!;
      expect(defined.has(name)).toBe(false);
      defined.add(name);
      expect(value.trim()).toBe('calc(' + reference.replace('-', '.') + 'rem / 14)');
    }
    const uses = new Set(files(source).flatMap(path => [...readFileSync(path, 'utf8').matchAll(token)].map(match => match[0])));
    expect([...uses].filter(name => !defined.has(name))).toEqual([]);
    const root = readFileSync(join(source, 'styles/tokens.css'), 'utf8');
    expect([...root.matchAll(/font-size:\s*([^;]+);/g)].map(match => match[1])).toEqual(['14px', '13px', '15.5px']);
    expect(root).toMatch(/:root\s*\{[^}]*font-size:\s*14px;/);
    expect(root).toMatch(/:root\[data-font-scale='sm'\]\s*\{\s*font-size:\s*13px;/);
    expect(root).toMatch(/:root\[data-font-scale='lg'\]\s*\{\s*font-size:\s*15\.5px;/);
  });

  it('does not introduce fixed pixel glyphs in any shared or feature source', () => {
    const violations: string[] = [];
    for (const path of files(source)) {
      const name = relative(source, path);
      const text = readFileSync(path, 'utf8');
      const fail = (detail: string) => violations.push(name + ': ' + detail);
      for (const match of text.matchAll(fontUtility)) fail(match[0]);
      // Text sizing is the only policy here: fixed icon, gap, border, SVG
      // path and canvas geometry are deliberately not scanned.
      if (name !== 'styles/tokens.css') {
        for (const match of text.matchAll(/\bfont(?:-size)?\s*:\s*([^;}{]+);/g)) {
          if (pixel.test(match[1] ?? '')) fail(match[0]);
        }
      }
      if (!/\.tsx?$/.test(name)) continue;
      const ast = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const visit = (node: ts.Node) => {
        if (ts.isPropertyAssignment(node) && node.name.getText(ast).replace(/['"]/g, '') === 'fontSize') {
          const value = node.initializer;
          if (ts.isNumericLiteral(value) || pixel.test(value.getText(ast))) fail(value.getText(ast));
        }
        if (ts.isJsxAttribute(node) && node.name.getText(ast) === 'fontSize' && node.initializer) {
          const value = node.initializer;
          if (pixel.test(value.getText(ast)) || (ts.isStringLiteral(value) && /^\d+(?:\.\d+)?$/.test(value.text)) ||
              (ts.isJsxExpression(value) && value.expression && ts.isNumericLiteral(value.expression))) fail(value.getText(ast));
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
    expect(violations).toEqual([]);
  });
});
