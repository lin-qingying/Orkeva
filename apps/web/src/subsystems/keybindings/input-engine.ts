import {
  gestureToken,
  isGestureModifier,
  parseGestureExpression,
  type GestureChord,
  type GestureExpression,
} from './gesture-expression';

interface ModifierState {
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export type InputEvent = ModifierState & (
  | { kind: 'key'; phase: 'down' | 'up'; at: number; key: string; code?: string; location?: number;
      repeat?: boolean; altGraph?: boolean; isComposing?: boolean }
  | { kind: 'mouse'; at: number; button: number; altGraph?: boolean; isComposing?: boolean }
);

export interface InputBinding {
  readonly id: string;
  readonly expression: string;
}

export interface InputPending {
  readonly expiresAt: number;
  readonly next: string[];
}

export interface InputResult {
  readonly consumed: boolean;
  readonly matched: string[];
  readonly pending: InputPending | null;
}

export interface InputEngineOptions {
  platform: 'mac' | 'other';
  sequenceTimeoutMs?: number;
  tapTimeoutMs?: number;
}

export interface InputEngine {
  handle(event: InputEvent, bindings: readonly InputBinding[]): InputResult;
  observeModifiers(keys: ReadonlyMap<string, ShortcutEventKey>, state: ModifierState, releaseId?: string, owned?: boolean): InputResult;
  ownsDeferredActivation(event: Extract<InputEvent, { kind: 'key' }>): boolean;
  advance(now: number, bindings: readonly InputBinding[]): InputResult;
  cancel(): void;
}

export interface ShortcutEventKey {
  readonly aliases: ReadonlySet<string>;
  readonly modifier: Modifier | null;
}
type Key = ShortcutEventKey;
type Modifier = 'Ctrl' | 'Shift' | 'Alt' | 'Meta';
type Flag = keyof ModifierState;
const flags: ReadonlyArray<readonly [Flag, Modifier]> = [
  ['ctrlKey', 'Ctrl'], ['shiftKey', 'Shift'], ['altKey', 'Alt'], ['metaKey', 'Meta'],
];
const logicalModifiers: ReadonlySet<string> = new Set(flags.map(([, token]) => token));
const unsafeKeys = new Set(['dead', 'process', 'altgraph', 'unidentified', 'compose']);
const mouseNames = ['', 'Middle', 'Right', 'Back', 'Forward'] as const;
const modifierFromCode = (code: string | undefined) => {
  if (!code) return null;
  const match = /^(Control|Shift|Alt|Meta)(Left|Right)$/.exec(code);
  return match ? { modifier: (match[1] === 'Control' ? 'Ctrl' : match[1]) as Modifier, side: match[2] } : null;
};

const platformPrimary = (mac: boolean): Modifier => mac ? 'Meta' : 'Ctrl';

function withPlatformPrimary(aliases: Set<string>, modifier: Modifier, mac: boolean) {
  if (modifier === platformPrimary(mac)) aliases.add('Mod');
}

function addModifierAliases(aliases: Set<string>, modifier: Modifier, side: string | null | undefined, mac: boolean) {
  aliases.add(modifier);
  if (side) aliases.add(side + modifier);
  withPlatformPrimary(aliases, modifier, mac);
}

function codeIdentity(code: string, aliases: Set<string>, mac: boolean) {
  const token = gestureToken(`Code:${code}`);
  if (token) aliases.add(token);
  const physical = modifierFromCode(code);
  if (physical) addModifierAliases(aliases, physical.modifier, physical.side, mac);
  // The named keypad position is stable even if NumLock/layout change the
  // event's logical character. Other printable physical keys promise no such alias.
  const numpad = code.startsWith('Numpad') ? gestureToken(code) : null;
  if (numpad) aliases.add(numpad);
  return { physical, family: physical?.modifier ?? numpad ?? token };
}

export interface ShortcutTokenCoverage {
  /** Necessary shared bucket for comparing ranked candidates, not a match. */
  readonly family: string;
  /** Aliases guaranteed on each event satisfying this token. This is directional. */
  readonly aliases: ReadonlySet<string>;
}

/** Project the stable key-event identity, without guessing the keyboard layout. */
export function shortcutTokenCoverage(token: string, mac: boolean): ShortcutTokenCoverage {
  const aliases = new Set([token]);
  if (token.startsWith('Code:')) {
    const { family } = codeIdentity(token.slice(5), aliases, mac);
    return { family: family ?? token, aliases };
  }
  const family = token === 'Mod' ? platformPrimary(mac) : token.replace(/^(Left|Right)(Ctrl|Shift|Alt|Meta)$/, '$2');
  if (logicalModifiers.has(family)) addModifierAliases(aliases, family as Modifier, undefined, mac);
  return { family, aliases };
}

type KeyboardIdentity = Pick<Extract<InputEvent, { kind: 'key' }>, 'key' | 'code' | 'location'>;

export function shortcutKeyEventId(event: KeyboardIdentity): string {
  return event.code && event.code !== 'Unidentified'
    ? event.code : (gestureToken(event.key) ?? event.key) + ':' + (event.location ?? 0);
}

// Keep reveal and command matching on the same logical/physical aliases.
export function shortcutKeyFromEvent(event: KeyboardIdentity, mac: boolean): ShortcutEventKey {
  const aliases = new Set<string>();
  const key = gestureToken(event.key);
  if (key) aliases.add(key);
  const physical = event.code ? codeIdentity(event.code, aliases, mac).physical : null;
  const modifier = physical?.modifier ?? (key && logicalModifiers.has(key) ? key as Modifier : null);
  if (!event.code && event.location === 3 && key && /^(Enter|[0-9])$/.test(key)) {
    aliases.add(`Numpad${key}`);
  }
  if (modifier && !physical) {
    const side = event.location === 1 ? 'Left' : event.location === 2 ? 'Right' : null;
    addModifierAliases(aliases, modifier, side, mac);
  }
  return { aliases, modifier };
}

/** Find a one-to-one match so one key cannot satisfy both logical and physical tokens. */
function exactMatch(chord: GestureChord, keys: readonly Key[]): boolean {
  if (chord.tokens.length !== keys.length) return false;
  function assign(index: number, used: number): boolean {
    if (index === chord.tokens.length) return true;
    const token = chord.tokens[index]!;
    return keys.some((key, i) => {
      const mask = 1 << i;
      return !(used & mask) && key.aliases.has(token) && assign(index + 1, used | mask);
    });
  }
  return assign(0, 0);
}

interface Candidate {
  readonly id: string;
  readonly order: number;
  readonly gesture: GestureExpression;
}

interface Edge {
  readonly chord: GestureChord;
  readonly node: Node;
}
interface Node {
  readonly byChord: Map<string, Edge>;
  readonly byAnchor: Map<string, Edge[]>;
  terminal?: Candidate;
}
function makeNode(): Node {
  return { byChord: new Map(), byAnchor: new Map() };
}
function addEdge(node: Node, chord: GestureChord): Node {
  const existing = node.byChord.get(chord.canonical);
  if (existing) return existing.node;
  const edge = { chord, node: makeNode() };
  node.byChord.set(chord.canonical, edge);
  // Any newly pressed member can complete a simultaneous chord. Indexing
  // only ordinary keys made modifier-last recording impossible to execute.
  for (const token of chord.tokens) {
    const edges = node.byAnchor.get(token) ?? [];
    edges.push(edge);
    node.byAnchor.set(token, edges);
  }
  return edge.node;
}
function descend(nodes: readonly Node[], current: Key, keys: readonly Key[]): Node[] {
  const found = new Set<Node>();
  for (const node of nodes) {
    const seen = new Set<Edge>();
    for (const token of current.aliases) {
      for (const edge of node.byAnchor.get(token) ?? []) {
        if (seen.has(edge)) continue;
        seen.add(edge);
        if (exactMatch(edge.chord, keys)) found.add(edge.node);
      }
    }
  }
  return [...found];
}
function best(candidates: Iterable<Candidate | undefined>): Candidate | undefined {
  let winner: Candidate | undefined;
  for (const candidate of candidates) {
    if (candidate && (!winner || candidate.order < winner.order)) winner = candidate;
  }
  return winner;
}
function addByAlias<T>(map: Map<string, T[]>, token: string, candidate: T) {
  const values = map.get(token) ?? [];
  values.push(candidate);
  map.set(token, values);
}
type Phase = 'up' | 'repeat' | 'hold';
type ChordCandidate = Candidate & { gesture: Extract<GestureExpression, { chord: GestureChord }> };
type TapCandidate = Candidate & { gesture: Extract<GestureExpression, { kind: 'tap' }> };
interface Program {
  readonly source: readonly InputBinding[];
  readonly trie: Node;
  readonly taps: Map<string, TapCandidate[]>;
  readonly phases: Record<Phase, Map<string, ChordCandidate[]>>;
}
function compile(bindings: readonly InputBinding[]): Program {
  const program: Program = {
    source: bindings.map((binding) => ({ ...binding })),
    trie: makeNode(),
    taps: new Map(),
    phases: { up: new Map(), repeat: new Map(), hold: new Map() },
  };
  bindings.forEach(({ id, expression }, order) => {
    const gesture = parseGestureExpression(expression);
    if (!gesture) return;
    const candidate = { id, order, gesture };
    if (gesture.kind === 'down' || gesture.kind === 'sequence') {
      const steps = gesture.kind === 'sequence' ? gesture.steps : [gesture.chord];
      const end = steps.reduce(addEdge, program.trie);
      if (!end.terminal) end.terminal = candidate;
    } else if (gesture.kind === 'tap') {
      addByAlias(program.taps, gesture.token, { ...candidate, gesture });
    } else {
      const chordCandidate = { ...candidate, gesture };
      const base = gesture.chord.tokens.filter((token) => !isGestureModifier(token));
      for (const token of base.length ? base : gesture.chord.tokens) {
        addByAlias(program.phases[gesture.kind], token, chordCandidate);
      }
    }
  });
  return program;
}
function candidatesFor<T>(map: Map<string, T[]>, current: Key): T[] {
  const all = new Set<T>();
  for (const token of current.aliases) for (const entry of map.get(token) ?? []) all.add(entry);
  return [...all];
}

interface SequencePending {
  readonly nodes: readonly Node[];
  readonly expiresAt: number;
  readonly fallback?: Candidate;
}
interface TapPending {
  readonly candidates: readonly TapCandidate[];
  readonly count: number;
  readonly expiresAt: number;
  readonly fallback?: Candidate;
}
interface HoldPending {
  readonly triggerId: string;
  readonly chord: GestureChord;
  readonly expiresAt: number;
  readonly candidate: Candidate;
  fired: boolean;
}

const sameProgram = (source: readonly InputBinding[], bindings: readonly InputBinding[]) =>
  source.length === bindings.length && source.every((old, index) => {
    const binding = bindings[index];
    return old.id === binding?.id && old.expression === binding.expression;
  });

/**
 * No browser listeners and no event history. One instance belongs to one input
 * surface. The host provides the monotonic clock and cancels on focus/session
 * changes or IME compositionstart. Bindings are already sorted and eligible.
 */
export function createInputEngine(options: InputEngineOptions): InputEngine {
  const mac = options.platform === 'mac';
  const sequenceMs = options.sequenceTimeoutMs ?? 1000;
  const tapMs = options.tapTimeoutMs ?? 400;
  const pressed = new Map<string, Key>();
  let observedModifiers: ReadonlyMap<string, Key> = new Map();
  let modifierState: ModifierState = {};
  let program = compile([]);
  let sequence: SequencePending | null = null;
  let tap: TapPending | null = null;
  let hold: HoldPending | null = null;

  function clearGestures() {
    sequence = null;
    tap = null;
    hold = null;
  }
  function cancel() {
    clearGestures();
    pressed.clear();
    observedModifiers = new Map();
    modifierState = {};
  }
  function ensureProgram(bindings: readonly InputBinding[]) {
    if (sameProgram(program.source, bindings)) return;
    program = compile(bindings);
    clearGestures(); // Changed context, precedence or profile invalidates pending decisions.
  }
  function active(extra?: Key): Key[] {
    const keys = [...pressed.values()];
    for (const [id, key] of observedModifiers) {
      if (!pressed.has(id)) keys.push(key);
    }
    for (const [flag, modifier] of flags) {
      if (modifierState[flag] && !keys.some((key) => key.modifier === modifier)) {
        const aliases = new Set<string>([modifier]);
        withPlatformPrimary(aliases, modifier, mac);
        keys.push({ aliases, modifier });
      }
    }
    if (extra) keys.push(extra);
    return keys;
  }
  function syncModifiers(event: ModifierState, releasedId?: string) {
    for (const [flag, modifier] of flags) {
      if (event[flag] === undefined) continue;
      modifierState[flag] = event[flag];
      if (!event[flag]) {
        for (const [id, key] of pressed) {
          if (key.modifier === modifier && id !== releasedId) pressed.delete(id);
        }
      }
    }
  }
  // Native owners may prevent a modifier's default (or stop bubbling) while
  // leaving the physical key held. Such an observation contributes to chord
  // identity only: it never enters the dispatched press/tap/release history.
  function observeModifiers(keys: ReadonlyMap<string, Key>, state: ModifierState, releaseId?: string, owned = false): InputResult {
    observedModifiers = new Map(keys);
    for (const [id, key] of pressed) {
      if (key.modifier && id !== releaseId && !keys.has(id)) pressed.delete(id);
    }
    syncModifiers(state, releaseId);
    if (owned) {
      tap = null; // A native-owned modifier cannot complete or defer its own tap.
      if (hold && !exactMatch(hold.chord, active())) hold = null;
    }
    return result(false, []);
  }
  function result(consumed: boolean, matched: string[]): InputResult {
    let pending: InputPending | null = null;
    if (sequence) {
      const next = new Set<string>();
      for (const node of sequence.nodes) for (const chord of node.byChord.keys()) next.add(chord);
      pending = { expiresAt: sequence.expiresAt, next: [...next].sort() };
    } else if (tap) {
      const { count, expiresAt, candidates } = tap;
      pending = {
        expiresAt,
        next: [...new Set(candidates.filter((candidate) => candidate.gesture.count > count)
          .map((candidate) => candidate.gesture.canonical))].sort(),
      };
    } else if (hold && !hold.fired) {
      pending = { expiresAt: hold.expiresAt, next: [hold.candidate.gesture.canonical] };
    }
    return { consumed, matched, pending };
  }
  function flush(now: number): string[] {
    const matched: string[] = [];
    if (sequence && now >= sequence.expiresAt) {
      if (sequence.fallback) matched.push(sequence.fallback.id);
      sequence = null;
    }
    if (tap && now >= tap.expiresAt) {
      if (tap.fallback) matched.push(tap.fallback.id);
      tap = null;
    }
    if (hold && !hold.fired && now >= hold.expiresAt) {
      if (pressed.has(hold.triggerId) && exactMatch(hold.chord, active())) {
        hold.fired = true;
        matched.push(hold.candidate.id);
      } else {
        hold = null;
      }
    }
    return matched;
  }
  function accept(nodes: readonly Node[], now: number, matched: string[]): boolean {
    if (!nodes.length) return false;
    const exact = best(nodes.map((node) => node.terminal));
    const fallback = exact ?? sequence?.fallback;
    const continuations = nodes.filter((node) => node.byChord.size);
    tap = null;
    hold = null;
    if (continuations.length) {
      sequence = { nodes: continuations, fallback, expiresAt: now + sequenceMs };
    } else {
      sequence = null;
      if (exact) matched.push(exact.id);
    }
    return true;
  }
  function phaseCandidate(phase: Phase, current: Key, keys: readonly Key[]) {
    return best(candidatesFor(program.phases[phase], current)
      .filter((candidate) => exactMatch(candidate.gesture.chord, keys)));
  }
  function processTap(current: Key, now: number, keys: readonly Key[], matched: string[]): boolean {
    if (keys.length !== 1) {
      tap = null;
      return false;
    }
    const previous = tap;
    const continuations = previous?.candidates.filter((candidate) =>
      current.aliases.has(candidate.gesture.token) && candidate.gesture.count > previous.count) ?? [];
    const candidates = continuations.length ? continuations : candidatesFor(program.taps, current);
    const count = continuations.length && previous ? previous.count + 1 : 1;
    tap = null;
    if (!candidates.length) return false;
    const exact = best(candidates.filter((candidate) => candidate.gesture.count === count));
    if (candidates.some((candidate) => candidate.gesture.count > count)) {
      tap = { candidates, count, expiresAt: now + tapMs, fallback: exact ?? (continuations.length ? previous?.fallback : undefined) };
    } else if (exact) {
      matched.push(exact.id);
      return true;
    }
    return false; // A possible higher tap count does not swallow the first key.
  }
  function handle(event: InputEvent, bindings: readonly InputBinding[]): InputResult {
    ensureProgram(bindings);
    if (!program.source.length) { cancel(); return result(false, []); }
    if (event.altGraph || event.isComposing || (event.kind === 'key' && unsafeKeys.has(event.key.toLowerCase()))) {
      cancel();
      return result(false, []);
    }
    if (event.kind === 'key' && event.phase === 'down' && gestureToken(event.key) === 'Escape'
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && (sequence || (hold && !hold.fired))) {
      const id = shortcutKeyEventId(event);
      if (sequence && pressed.has(id) && event.repeat) {
        // A held Escape that was accepted as an earlier stroke is not a
        // fresh cancellation. Continue through ordinary repeat/timeout handling.
      } else {
        // Escape is cancellation only when it cannot complete a configured,
        // still-live continuation. Never resurrect a timed-out sequence or
        // fall back to its short command when the user cancels it.
        if (sequence && event.at < sequence.expiresAt && !event.repeat && !pressed.has(id)) {
          syncModifiers(event);
          const current = shortcutKeyFromEvent(event, mac);
          const nodes = descend(sequence.nodes, current, active(current));
          if (nodes.length) {
            pressed.set(id, current);
            const matched: string[] = [];
            accept(nodes, event.at, matched);
            return result(true, matched);
          }
        }
        cancel();
        return result(true, []);
      }
    }
    const matched = flush(event.at);
    if (event.kind === 'mouse') {
      syncModifiers(event);
      const name = mouseNames[event.button];
      tap = null;
      hold = null;
      if (!name) { sequence = null; return result(false, matched); }
      const current = { aliases: new Set([`Mouse:${name}`]), modifier: null };
      const keys = active(current);
      if (sequence && accept(descend(sequence.nodes, current, keys), event.at, matched)) return result(true, matched);
      sequence = null;
      return result(accept(descend([program.trie], current, keys), event.at, matched), matched);
    }

    const id = shortcutKeyEventId(event);
    if (event.phase === 'up') {
      const current = pressed.get(id);
      syncModifiers(event, id);
      const winner = current && !sequence ? phaseCandidate('up', current, active()) : undefined;
      const held = hold?.triggerId === id;
      pressed.delete(id);
      if (current?.modifier) {
        const flag = flags.find(([, modifier]) => modifier === current.modifier)?.[0];
        if (flag && event[flag] === undefined && ![...pressed.values()].some((key) => key.modifier === current.modifier)) {
          modifierState[flag] = false;
        }
      }
      if (hold && (held || !exactMatch(hold.chord, active()))) hold = null;
      if (winner) matched.push(winner.id);
      return result(Boolean(winner || held), matched);
    }

    syncModifiers(event);
    const previousKey = pressed.get(id);
    const current = previousKey ?? shortcutKeyFromEvent(event, mac);
    if (!event.repeat && !previousKey) pressed.set(id, current);
    const keys = active();
    if (hold && !exactMatch(hold.chord, keys)) hold = null;

    if (event.repeat) {
      // Repeat events alone (e.g. first event after focus) cannot reconstruct a held key.
      const winner = previousKey && !sequence && !hold ? phaseCandidate('repeat', current, keys) : undefined;
      if (winner) matched.push(winner.id);
      return result(Boolean(winner || hold?.triggerId === id), matched);
    }
    if (previousKey) return result(false, matched);

    if (sequence) {
      if (accept(descend(sequence.nodes, current, keys), event.at, matched)) return result(true, matched);
      if (current.modifier) return result(false, matched);
      sequence = null; // Wrong key is tried as a fresh first key; never replay earlier input.
    }

    const nodes = descend([program.trie], current, keys);
    const holdWinner = phaseCandidate('hold', current, keys);
    const directOrder = best(nodes.map((node) => node.terminal))?.order ?? Infinity;
    if (holdWinner && holdWinner.gesture.kind === 'hold' && holdWinner.order < directOrder
        && !nodes.some((node) => node.byChord.size)) {
      tap = null;
      hold = {
        triggerId: id, chord: holdWinner.gesture.chord, candidate: holdWinner,
        expiresAt: event.at + holdWinner.gesture.ms, fired: false,
      };
      return result(true, matched);
    }
    if (accept(nodes, event.at, matched)) return result(true, matched);
    return result(processTap(current, event.at, keys, matched), matched);
  }
  return {
    handle,
    observeModifiers,
    /** A locally fallback-activated control must not move focus away from an
     * exact, currently eligible release/repeat candidate on its first press.
     * Use the compiled active program and the real held-key set, not a scan
     * of configured gestures or tokens from unrelated modifiers/scopes. */
    ownsDeferredActivation(event: Extract<InputEvent, { kind: 'key' }>) {
      if (event.phase !== 'down' || event.repeat || sequence || hold) return false;
      const current = pressed.get(shortcutKeyEventId(event));
      if (!current) return false;
      const keys = active();
      return Boolean(phaseCandidate('up', current, keys) || phaseCandidate('repeat', current, keys));
    },
    advance(now, bindings) {
      ensureProgram(bindings);
      return result(false, flush(now));
    },
    cancel,
  };
}
