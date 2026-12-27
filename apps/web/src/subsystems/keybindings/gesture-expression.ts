export type GestureChord = { readonly tokens: readonly string[]; readonly canonical: string };

export type GestureExpression =
  | { readonly kind: 'down' | 'up' | 'repeat'; readonly chord: GestureChord; readonly canonical: string }
  | { readonly kind: 'hold'; readonly chord: GestureChord; readonly ms: number; readonly canonical: string }
  | { readonly kind: 'sequence'; readonly steps: readonly GestureChord[]; readonly canonical: string }
  | { readonly kind: 'tap'; readonly count: number; readonly token: string; readonly canonical: string };

const MAX_EXPRESSION_LENGTH = 256;
const MAX_SEQUENCE_STEPS = 8;
const MAX_CHORD_KEYS = 6;
const MAX_TAPS = 8;
const MIN_HOLD_MS = 50;
const MAX_HOLD_MS = 10_000;

const modifiers = [
  'Mod',
  'Shift', 'LeftShift', 'RightShift',
  'Alt', 'LeftAlt', 'RightAlt',
  'Ctrl', 'LeftCtrl', 'RightCtrl',
  'Meta', 'LeftMeta', 'RightMeta',
];
const names = new Map<string, string>([
  ...modifiers, 'Space', 'Plus', 'GreaterThan', 'Escape', 'Enter', 'Tab', 'Delete',
  'Backspace', 'Insert', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown',
  'ArrowLeft', 'ArrowRight', 'CapsLock', 'NumLock', 'ScrollLock', 'PrintScreen', 'Pause',
  'ContextMenu', 'Clear', 'NumpadEnter', 'NumpadAdd', 'NumpadSubtract', 'NumpadMultiply',
  'NumpadDivide', 'NumpadDecimal', 'NumpadComma', 'NumpadEqual',
].map((name) => [name.toLowerCase(), name]));
const aliases = new Map<string, string>([
  ['control', 'Ctrl'], ['leftcontrol', 'LeftCtrl'], ['rightcontrol', 'RightCtrl'],
  ['controlleft', 'LeftCtrl'], ['controlright', 'RightCtrl'],
  ['shiftleft', 'LeftShift'], ['shiftright', 'RightShift'],
  ['altleft', 'LeftAlt'], ['altright', 'RightAlt'],
  ['metaleft', 'LeftMeta'], ['metaright', 'RightMeta'],
  ['option', 'Alt'], ['command', 'Meta'], ['cmd', 'Meta'],
  ['os', 'Meta'], ['esc', 'Escape'], ['del', 'Delete'], ['return', 'Enter'],
  ['up', 'ArrowUp'], ['down', 'ArrowDown'], ['left', 'ArrowLeft'], ['right', 'ArrowRight'],
  ['+', 'Plus'], ['>', 'GreaterThan'],
]);
const mouseNames = new Map(
  ['Middle', 'Right', 'Back', 'Forward'].map((name) => [name.toLowerCase(), name]),
);
const modifierCodes = new Map([
  ['shiftleft', 'ShiftLeft'], ['shiftright', 'ShiftRight'],
  ['altleft', 'AltLeft'], ['altright', 'AltRight'],
  ['controlleft', 'ControlLeft'], ['controlright', 'ControlRight'],
  ['metaleft', 'MetaLeft'], ['metaright', 'MetaRight'],
]);
const knownCodes = new Map([
  ...modifierCodes.values(), ...names.values(), 'Backquote', 'Backslash', 'BracketLeft',
  'BracketRight', 'Comma', 'Equal', 'IntlBackslash', 'IntlRo', 'IntlYen', 'Minus',
  'Period', 'Quote', 'Semicolon', 'Slash', 'Convert', 'NonConvert', 'KanaMode',
].map((code) => [code.toLowerCase(), code]));

export function gestureToken(raw: string): string | null {
  if (raw === ' ') return 'Space';
  const value = raw.trim();
  const lower = value.toLowerCase();
  if (lower.startsWith('mouse:')) {
    const name = mouseNames.get(lower.slice(6));
    return name ? `Mouse:${name}` : null;
  }
  if (lower.startsWith('code:')) {
    const code = lower.slice(5);
    const name = knownCodes.get(code);
    if (name) return `Code:${name}`;
    if (/^key[a-z]$/.test(code)) return `Code:Key${code.slice(3).toUpperCase()}`;
    if (/^digit[0-9]$/.test(code)) return `Code:Digit${code.slice(5)}`;
    if (/^numpad[0-9]$/.test(code)) return `Code:Numpad${code.slice(6)}`;
    if (/^f([1-9]|1\d|2[0-4])$/.test(code)) return `Code:${code.toUpperCase()}`;
    return null;
  }
  const named = aliases.get(lower) ?? names.get(lower);
  if (named) return named;
  if (/^f([1-9]|1\d|2[0-4])$/.test(lower)) return value.toUpperCase();
  if (/^numpad[0-9]$/.test(lower)) return `Numpad${value.slice(6)}`;
  if ([...value].length === 1 && !/[\s\p{Cc}\p{Cf}]/u.test(value)) {
    const upper = value.toUpperCase();
    return [...upper].length === 1 ? upper : value;
  }
  return null;
}

export function isGestureModifier(token: string): boolean {
  return modifiers.includes(token) || (token.startsWith('Code:') && modifierCodes.has(token.slice(5).toLowerCase()));
}

/** Family for input ownership only; matching keeps the full side-specific identity. */
export function gestureModifierFamily(token: string, platform: 'mac' | 'other'): string | undefined {
  if (!isGestureModifier(token)) return undefined;
  return resolvedToken(token, platform).replace(/^(?:Left|Right)/, '');
}

/** The grammar has names for characters whose literals would conflict with syntax.
 * Physical codes can produce characters according to the active keyboard layout. */
export function isPrintableGestureToken(token: string): boolean {
  const physical = token.startsWith('Code:');
  const value = physical ? token.slice(5) : token;
  if (['Space', 'Plus', 'GreaterThan'].includes(value)) return true;
  if (/^Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Comma|Equal)$/.test(value)) return true;
  if (physical) return /^(?:Key[A-Z]|Digit[0-9]|Backquote|Backslash|BracketLeft|BracketRight|Comma|Equal|IntlBackslash|IntlRo|IntlYen|Minus|Period|Quote|Semicolon|Slash)$/.test(value);
  return [...value].length === 1;
}

function chord(raw: string): GestureChord | null {
  const parts = raw.trim() === '+' ? ['Plus'] : raw.split('+');
  if (!parts.length || parts.length > MAX_CHORD_KEYS) return null;
  const tokens: string[] = [];
  for (const part of parts) {
    const token = part.trim() ? gestureToken(part) : null;
    if (!token || tokens.includes(token)) return null;
    tokens.push(token);
  }
  const mouse = tokens.filter((token) => token.startsWith('Mouse:'));
  if (mouse.length && (mouse.length > 1 || tokens.some((token) => !isGestureModifier(token) && token !== mouse[0]))) {
    return null;
  }
  const rank = (token: string) => {
    const index = modifiers.indexOf(token);
    return index >= 0 ? index : isGestureModifier(token) ? modifiers.length : modifiers.length + 1;
  };
  tokens.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
  return { tokens, canonical: tokens.join('+') };
}

/** Parse existing persisted Orkeva keys plus named phase/physical key extensions. */
export function parseGestureExpression(raw: string): GestureExpression | null {
  if (typeof raw !== 'string' || raw.length > MAX_EXPRESSION_LENGTH) return null;
  let expr = raw.trim();
  if (/^doubleshift$/i.test(expr)) expr = 'Tap:2:Shift';
  else if (/^double:/i.test(expr)) expr = `Tap:2:${expr.slice(7)}`;

  if (/^seq:/i.test(expr)) {
    const rawSteps = expr.slice(4).split('>>');
    if (rawSteps.length < 2 || rawSteps.length > MAX_SEQUENCE_STEPS) return null;
    const steps: GestureChord[] = [];
    for (const rawStep of rawSteps) {
      const step = chord(rawStep);
      if (!step) return null;
      steps.push(step);
    }
    return { kind: 'sequence', steps, canonical: `Seq:${steps.map((step) => step.canonical).join('>>')}` };
  }
  const tap = /^Tap:(\d+):(.+)$/i.exec(expr);
  if (tap) {
    const count = Number(tap[1]);
    const token = gestureToken(tap[2]!);
    if (count < 1 || count > MAX_TAPS || !token || token.startsWith('Mouse:')) return null;
    return { kind: 'tap', count, token, canonical: `Tap:${count}:${token}` };
  }
  const hold = /^Hold:(\d+):(.+)$/i.exec(expr);
  if (hold) {
    const ms = Number(hold[1]);
    const keys = chord(hold[2]!);
    if (ms < MIN_HOLD_MS || ms > MAX_HOLD_MS || !keys || keys.tokens.some((token) => token.startsWith('Mouse:'))) return null;
    return { kind: 'hold', ms, chord: keys, canonical: `Hold:${ms}:${keys.canonical}` };
  }
  const edge = /^(Up|Repeat):(.+)$/i.exec(expr);
  if (edge) {
    const keys = chord(edge[2]!);
    if (!keys || keys.tokens.some((token) => token.startsWith('Mouse:'))) return null;
    const kind = edge[1]!.toLowerCase() === 'up' ? 'up' : 'repeat';
    return { kind, chord: keys, canonical: `${kind === 'up' ? 'Up' : 'Repeat'}:${keys.canonical}` };
  }
  const keys = chord(raw);
  return keys ? { kind: 'down', chord: keys, canonical: keys.canonical } : null;
}

/** Empty denotes an explicit unbinding; null means malformed. */
export function canonicalGestureExpression(raw: string): string | null {
  return raw === '' ? '' : parseGestureExpression(raw)?.canonical ?? null;
}
export type GestureConflictKind = 'exact' | 'prefix' | 'layout' | 'order' | 'phase' | 'release';

type TokenOverlap = 'exact' | 'layout';
type Platform = 'mac' | 'other';

function resolvedToken(token: string, platform: Platform): string {
  if (token === 'Mod') return platform === 'mac' ? 'Meta' : 'Ctrl';
  if (token.startsWith('Code:') && modifierCodes.has(token.slice(5).toLowerCase())) {
    return gestureToken(token.slice(5)) ?? token;
  }
  return token;
}

function overlap(a: string, b: string, platform: Platform): TokenOverlap | null {
  const x = resolvedToken(a, platform);
  const y = resolvedToken(b, platform);
  if (x === y) return 'exact';
  const baseModifier = (token: string) => token.replace(/^(Left|Right)/, '');
  if (isGestureModifier(x) || isGestureModifier(y)) {
    const family = baseModifier(x);
    return family === baseModifier(y) && (x === family || y === family) ? 'exact' : null;
  }
  const xPhysical = x.startsWith('Code:') || x.startsWith('Numpad');
  const yPhysical = y.startsWith('Code:') || y.startsWith('Numpad');
  if (xPhysical && yPhysical) return x.replace(/^Code:/, '') === y.replace(/^Code:/, '') ? 'exact' : null;
  if (xPhysical !== yPhysical) {
    const code = (xPhysical ? x : y).replace(/^Code:/, '');
    const logical = xPhysical ? y : x;
    if (code === logical || (code === 'NumpadEnter' && logical === 'Enter')) return 'exact';
    const printablePhysical = /^(Key[A-Z]|Digit\d|Numpad(?!Enter$)|Backquote|Backslash|BracketLeft|BracketRight|Comma|Equal|IntlBackslash|IntlRo|IntlYen|Minus|Period|Quote|Semicolon|Slash)/.test(code);
    const printableLogical = [...logical].length === 1 || ['Plus', 'GreaterThan'].includes(logical);
    return printablePhysical && printableLogical ? 'layout' : null;
  }
  return null;
}

function chordSubset(a: readonly string[], b: readonly string[], platform: Platform): TokenOverlap | null {
  if (a.length > b.length) return null;
  function pair(index: number, used: number): TokenOverlap | null {
    if (index >= a.length) return 'exact';
    let possible: TokenOverlap | null = null;
    for (let i = 0; i < b.length; i++) {
      const mask = 1 << i;
      if (used & mask) continue;
      const one = overlap(a[index]!, b[i]!, platform);
      if (!one) continue;
      const rest = pair(index + 1, used | mask);
      if (!rest) continue;
      if (one === 'exact' && rest === 'exact') return 'exact';
      possible = 'layout';
    }
    return possible;
  }
  return pair(0, 0);
}

function chordOverlap(a: readonly string[], b: readonly string[], platform: Platform): TokenOverlap | null {
  return a.length === b.length ? chordSubset(a, b, platform) : null;
}

/** Detect semantic collisions without assuming the user's active keyboard layout. */
export function gestureConflictKind(a: string, b: string, platform: Platform): GestureConflictKind | null {
  const x = parseGestureExpression(a);
  const y = parseGestureExpression(b);
  if (!x || !y) return null;
  if (x.kind === 'up' || y.kind === 'up' || x.kind === 'repeat' || y.kind === 'repeat') {
    if (x.kind === 'up' && y.kind === 'sequence' || y.kind === 'up' && x.kind === 'sequence') {
      const release = x.kind === 'up' ? x : y;
      const sequence = x.kind === 'sequence' ? x : y;
      if (release.kind !== 'up' || sequence.kind !== 'sequence') return null;
      const overlap = chordOverlap(release.chord.tokens, sequence.steps[0]!.tokens, platform);
      return overlap === 'exact' ? 'release' : overlap;
    }
    return x.kind === y.kind && 'chord' in x && 'chord' in y
      ? chordOverlap(x.chord.tokens, y.chord.tokens, platform)
      : null;
  }
  if (x.kind === 'down' && y.kind === 'down' && x.chord.tokens.length !== y.chord.tokens.length) {
    const [shorter, longer] = x.chord.tokens.length < y.chord.tokens.length
      ? [x.chord.tokens, y.chord.tokens] : [y.chord.tokens, x.chord.tokens];
    const overlap = chordSubset(shorter, longer, platform);
    return overlap === 'exact' ? 'order' : overlap;
  }
  const steps = (expr: typeof x | typeof y): readonly (readonly string[])[] => {
    if (expr.kind === 'sequence') return expr.steps.map((step) => step.tokens);
    if (expr.kind === 'tap') return Array.from({ length: expr.count }, () => [expr.token]);
    return [expr.chord.tokens];
  };
  const ax = steps(x);
  const by = steps(y);
  let layout = false;
  for (let i = 0; i < Math.min(ax.length, by.length); i++) {
    const match = chordOverlap(ax[i]!, by[i]!, platform);
    if (!match) return null;
    if (match === 'layout') layout = true;
  }
  if (layout) return 'layout';
  if (x.kind === 'hold' || y.kind === 'hold') {
    return x.kind === 'hold' && y.kind === 'hold' && x.ms === y.ms ? 'exact' : 'phase';
  }
  if (ax.length !== by.length) return 'prefix';
  return 'exact';
}
