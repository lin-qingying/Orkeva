export type ShortcutPrimitive = string | number | boolean | null;
export type ShortcutValue = ShortcutPrimitive | readonly ShortcutPrimitive[] | undefined;
export type ShortcutValues = Readonly<Record<string, ShortcutValue>>;

type Operand = { key: string } | { value: ShortcutValue };
type Operator = '==' | '!=' | '>' | '>=' | '<' | '<=' | 'in' | 'not in' | '=~' | '!~';
type Condition =
  | { kind: 'value'; operand: Operand }
  | { kind: 'not'; ast: Condition }
  | { kind: 'and' | 'or'; a: Condition; b: Condition }
  | { kind: 'compare'; op: Operator; left: Operand; right: Operand; regex?: (s: string) => boolean };

type Token = { type: 'word' | 'literal' | 'regex' | 'symbol'; text: string; value?: ShortcutPrimitive; regex?: (s: string) => boolean };

const IDENTIFIER = /^[A-Za-z_][\w.-]*/u;
const MAX_EXPRESSION = 512;
const MAX_TOKENS = 128;
const MAX_INPUT = 128;

function error(message: string): never {
  throw new SyntaxError(message);
}

/** Bounded regular expression matching. Each atom sees at most one character;
 * alternation, anchors, classes, literals, and simple quantifiers are allowed.
 * Groups, lookarounds and backreferences are deliberately unsupported. */
function safeRegex(pattern: string, flags: string): (s: string) => boolean {
  if (pattern.length > 64 || !/^(?:i?u?|u?i?)$/.test(flags)) error('Unsupported shortcut regular expression');
  const branches: string[] = [];
  let start = 0;
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '\\') { i++; continue; }
    if (pattern[i] === '[') inClass = true;
    if (pattern[i] === ']') inClass = false;
    if (pattern[i] === '|' && !inClass) { branches.push(pattern.slice(start, i)); start = i + 1; }
  }
  branches.push(pattern.slice(start));
  if (branches.length > 8 || inClass) error('Unsupported shortcut regular expression');
  const compiled = branches.map(branch => {
    const anchoredStart = branch.startsWith('^');
    const anchoredEnd = /(?<!\\)\$$/.test(branch);
    const body = branch.slice(anchoredStart ? 1 : 0, anchoredEnd ? -1 : undefined);
    const atoms: { accepts: (s: string) => boolean; quantifier: string }[] = [];
    for (let i = 0; i < body.length;) {
      let atom = body[i++]!;
      if (atom === '\\') {
        const next = body[i++];
        if (!next || /[1-9bkpu]/.test(next)) error('Unsupported escape in shortcut regular expression');
        atom += next;
      } else if (atom === '[') {
        let closed = false;
        while (i < body.length) {
          const char = body[i++]!;
          atom += char;
          if (char === '\\' && i < body.length) atom += body[i++]!;
          else if (char === ']') { closed = true; break; }
        }
        if (!closed) error('Unclosed character class');
      } else if (/[(){}*+?^$\]]/.test(atom)) {
        error('Only simple regex alternatives, classes and quantifiers are supported');
      } else if (atom.charCodeAt(0) >= 0xd800 && atom.charCodeAt(0) <= 0xdbff && i < body.length) {
        const next = body.charCodeAt(i);
        if (next >= 0xdc00 && next <= 0xdfff) atom += body[i++]!;
      }
      const quantifier = /[?*+]/.test(body[i] ?? '') ? body[i++]! : '';
      const re = new RegExp('^(?:' + atom + ')$', flags.includes('i') ? 'iu' : 'u');
      atoms.push({ accepts: char => re.test(char), quantifier });
    }
    return { anchoredStart, anchoredEnd, atoms };
  });
  return value => {
    if (value.length > MAX_INPUT) return false;
    const chars = Array.from(value);
    return compiled.some(({ anchoredStart, anchoredEnd, atoms }) => {
      let reachable = new Uint8Array(chars.length + 1);
      reachable.fill(1, 0, anchoredStart ? 1 : undefined);
      for (const { accepts, quantifier } of atoms) {
        const next = new Uint8Array(chars.length + 1);
        for (let i = 0; i <= chars.length; i++) {
          if (reachable[i] && (quantifier === '?' || quantifier === '*')) next[i] = 1;
          if (i < chars.length && (reachable[i] || (next[i] && (quantifier === '*' || quantifier === '+'))) && accepts(chars[i]!)) next[i + 1] = 1;
        }
        reachable = next;
      }
      return anchoredEnd ? reachable[chars.length] === 1 : reachable.includes(1);
    });
  };
}

function lex(src: string): Token[] {
  if (src.length > MAX_EXPRESSION) error('Shortcut condition is too long');
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    if (tokens.length >= MAX_TOKENS) error('Shortcut condition has too many terms');
    const char = src[i]!;
    if (/\s/u.test(char)) { i++; continue; }
    const rest = src.slice(i);
    const symbol = /^(?:&&|\|\||==|!=|>=|<=|=~|!~|[!><()[\],])/.exec(rest)?.[0];
    if (symbol) { tokens.push({ type: 'symbol', text: symbol }); i += symbol.length; continue; }
    if (char === "'" || char === '"') {
      let s = '';
      let closed = false;
      i++;
      while (i < src.length) {
        const next = src[i++]!;
        if (next === char) { closed = true; break; }
        if (next !== '\\') s += next;
        else {
          const escape = src[i++];
          if (!escape || ![char, '\\', 'n', 't', 'r'].includes(escape)) error('Unsupported shortcut condition escape');
          s += escape === 'n' ? '\n' : escape === 't' ? '\t' : escape === 'r' ? '\r' : escape;
        }
      }
      if (!closed) error('Unclosed shortcut condition string');
      tokens.push({ type: 'literal', text: s, value: s });
      continue;
    }
    if (char === '/') {
      let pattern = '';
      let closed = false;
      i++;
      while (i < src.length) {
        const next = src[i++]!;
        if (next === '/') { closed = true; break; }
        pattern += next;
        if (next === '\\' && i < src.length) pattern += src[i++]!;
      }
      if (!closed) error('Unclosed shortcut condition regular expression');
      const flags = /^[a-z]*/i.exec(src.slice(i))![0];
      i += flags.length;
      tokens.push({ type: 'regex', text: pattern, regex: safeRegex(pattern, flags) });
      continue;
    }
    const number = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?![\w.])/u.exec(rest)?.[0];
    if (number) {
      const value = Number(number);
      if (!Number.isFinite(value)) error('Shortcut number must be finite');
      tokens.push({ type: 'literal', text: number, value });
      i += number.length;
      continue;
    }
    const word = IDENTIFIER.exec(rest)?.[0];
    if (!word) error('Unexpected shortcut condition character at ' + (i + 1));
    if (word === 'true' || word === 'false' || word === 'null') {
      tokens.push({ type: 'literal', text: word, value: word === 'null' ? null : word === 'true' });
    } else {
      tokens.push({ type: 'word', text: word });
    }
    i += word.length;
  }
  return tokens;
}

function parse(source: string): { ast: Condition; keys: readonly string[] } {
  const tokens = lex(source);
  const keys = new Set<string>();
  let at = 0;
  const take = (text: string) => {
    const token = tokens[at];
    if (token?.text !== text || (token.type !== 'word' && token.type !== 'symbol')) return false;
    at++;
    return true;
  };
  function operand(): Operand {
    const token = tokens[at++] ?? error('Expected a context key or value');
    if (token.type === 'literal') return { value: token.value };
    if (token.type === 'word' && token.text !== 'in' && token.text !== 'not') {
      keys.add(token.text);
      return { key: token.text };
    }
    if (token.type === 'symbol' && token.text === '[') {
      const list: ShortcutPrimitive[] = [];
      if (take(']')) return { value: list };
      do {
        const item = tokens[at++];
        if (!item || item.type !== 'literal' || item.value === undefined) error('Expected a literal in the context list');
        list.push(item.value);
      } while (take(','));
      if (!take(']')) error('Expected closing bracket');
      return { value: list };
    }
    return error('Expected a context key or value');
  }
  function unary(): Condition {
    if (take('!')) return { kind: 'not', ast: unary() };
    if (take('(')) {
      const ast = disjunction();
      if (!take(')')) error('Expected closing parenthesis');
      return ast;
    }
    const left = operand();
    let op: Operator | undefined;
    if (take('not')) {
      if (!take('in')) error('Expected in after not');
      op = 'not in';
    } else {
      op = (['==', '!=', '>=', '<=', '>', '<', '=~', '!~', 'in'] as const).find(take);
    }
    if (!op) return { kind: 'value', operand: left };
    if (op === '=~' || op === '!~') {
      const token = tokens[at++];
      if (token?.type !== 'regex' || !token.regex) error('Expected /pattern/ after regex operator');
      return { kind: 'compare', op, left, right: { value: token.text }, regex: token.regex };
    }
    return { kind: 'compare', op, left, right: operand() };
  }
  function conjunction(): Condition {
    let a = unary();
    while (take('&&')) a = { kind: 'and', a, b: unary() };
    return a;
  }
  function disjunction(): Condition {
    let a = conjunction();
    while (take('||')) a = { kind: 'or', a, b: conjunction() };
    return a;
  }
  const ast = tokens.length ? disjunction() : { kind: 'value' as const, operand: { value: true } };
  if (at !== tokens.length) error('Unexpected trailing terms in shortcut condition');
  return { ast, keys: [...keys] };
}

function read(operand: Operand, values: ShortcutValues): ShortcutValue {
  if ('value' in operand) return operand.value;
  return Object.hasOwn(values, operand.key) ? values[operand.key] : undefined;
}

function test(ast: Condition, values: ShortcutValues): boolean {
  switch (ast.kind) {
    case 'value': return Boolean(read(ast.operand, values));
    case 'not': return !test(ast.ast, values);
    case 'and': return test(ast.a, values) && test(ast.b, values);
    case 'or': return test(ast.a, values) || test(ast.b, values);
    case 'compare': {
      const a = read(ast.left, values);
      const b = read(ast.right, values);
      if (ast.op === '==') return a === b;
      if (ast.op === '!=') return a !== b;
      if (ast.op === 'in') return Array.isArray(b) && b.includes(a);
      if (ast.op === 'not in') return Array.isArray(b) && !b.includes(a);
      if (ast.op === '=~' || ast.op === '!~') {
        if (typeof a !== 'string' || a.length > MAX_INPUT) return false;
        return ast.op === '=~' ? Boolean(ast.regex?.(a)) : !ast.regex?.(a);
      }
      if (typeof a === 'number' && typeof b === 'number' || typeof a === 'string' && typeof b === 'string') {
        if (ast.op === '>') return a > b;
        if (ast.op === '>=') return a >= b;
        if (ast.op === '<') return a < b;
        if (ast.op === '<=') return a <= b;
      }
      return false;
    }
  }
}

export type CompiledWhen = { test(values: ShortcutValues): boolean; keys: readonly string[] };
const cache = new Map<string, CompiledWhen>();

export function compileWhen(source = ''): CompiledWhen {
  const existing = cache.get(source);
  if (existing) return existing;
  const { ast, keys } = parse(source);
  const compiled = { keys, test: (values: ShortcutValues) => test(ast, values) };
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(source, compiled);
  return compiled;
}

type Constraint = { key: string; method: 'truthy' | 'falsy' | 'equals' | 'notEquals'; value?: ShortcutPrimitive };
type Clause = { constraints: Constraint[]; unknown?: true };

function clauses(ast: Condition, negated = false): Clause[] {
  if (ast.kind === 'not') return clauses(ast.ast, !negated);
  if (ast.kind === 'and' || ast.kind === 'or') {
    const a = clauses(ast.a, negated);
    const b = clauses(ast.b, negated);
    const conjunction = (ast.kind === 'and') !== negated;
    if (conjunction) {
      if (a.length * b.length > 64) return [{ constraints: [], unknown: true }];
      return a.flatMap(x => b.map(y => ({ constraints: [...x.constraints, ...y.constraints], unknown: x.unknown || y.unknown })));
    }
    return a.length + b.length > 64 ? [{ constraints: [], unknown: true }] : [...a, ...b];
  }
  if (ast.kind === 'value') {
    if ('key' in ast.operand) return [{ constraints: [{ key: ast.operand.key, method: negated ? 'falsy' : 'truthy' }] }];
    return Boolean(ast.operand.value) !== negated ? [{ constraints: [] }] : [];
  }
  if (ast.kind === 'compare' && (ast.op === '==' || ast.op === '!=')) {
    const key = 'key' in ast.left ? ast.left : ast.right;
    const literal = key === ast.left ? ast.right : ast.left;
    if ('key' in key && 'value' in literal && !Array.isArray(literal.value)) {
      const method = (ast.op === '==') !== negated ? 'equals' : 'notEquals';
      return [{ constraints: [{ key: key.key, method, value: literal.value as ShortcutPrimitive }] }];
    }
  }
  return [{ constraints: [], unknown: true }];
}

function impossible(constraints: readonly Constraint[]): boolean {
  return constraints.some((a, i) => constraints.slice(i + 1).some(b => {
    if (a.key !== b.key) return false;
    if (a.method === 'equals' || b.method === 'equals') {
      const exact = a.method === 'equals' ? a : b;
      const other = exact === a ? b : a;
      if (other.method === 'equals') return exact.value !== other.value;
      if (other.method === 'notEquals') return exact.value === other.value;
      return Boolean(exact.value) !== (other.method === 'truthy');
    }
    return a.method === 'truthy' && b.method === 'falsy' || a.method === 'falsy' && b.method === 'truthy';
  }));
}

/** Prove obvious contradictions, conservatively report unknown for dynamic predicates. */
export function whenOverlap(a = '', b = ''): 'overlap' | 'disjoint' | 'unknown' {
  const left = clauses(parse(a).ast);
  const right = clauses(parse(b).ast);
  let unknown = false;
  for (const x of left) for (const y of right) {
    if (impossible([...x.constraints, ...y.constraints])) continue;
    if (!x.unknown && !y.unknown) return 'overlap';
    unknown = true;
  }
  return unknown ? 'unknown' : 'disjoint';
}

/** Later owners (window, workspace, component, temporary mode) shadow their parents. */
export function inheritShortcutContext(...layers: readonly ShortcutValues[]): ShortcutValues {
  const merged: Record<string, ShortcutValue> = Object.create(null);
  for (const layer of layers) Object.assign(merged, layer);
  return Object.freeze(merged);
}
