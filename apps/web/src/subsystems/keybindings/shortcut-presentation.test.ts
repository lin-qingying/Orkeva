import { describe, expect, it } from 'vitest';
import { selectShortcutBindings } from './candidate-selection';
import { createInputEngine, shortcutKeyFromEvent, shortcutTokenCoverage, type InputEvent } from './input-engine';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';
import { projectHeldShortcutBindings, shortcutPresentationIndex, shortcutQualifications, viableShortcutBindings } from './shortcut-presentation';

const context: WorkbenchShortcutContext = {
  values: { platform: 'linux' }, scopes: ['global'], typing: false,
  modal: false, preview: false, protectedInput: false, via: 'shortcut',
};
const global = (id: string, combo: string, priority = 0, extras: Partial<EffectiveKeybinding> = {}): EffectiveKeybinding =>
  ({id, commandId: id, scope: 'global', combo, priority, source: 'user', sourceRank: 5, ...extras});
const enabled = () => true;
function actual(bindings: EffectiveKeybinding[], events: InputEvent[], ctx = context) {
  const {active} = selectShortcutBindings(bindings, ctx, enabled);
  const engine = createInputEngine({platform:'other'});
  return events.flatMap(event => engine.handle(event, active.map(binding => ({id:binding.id, expression:binding.combo}))).matched);
}

describe('dispatch-faithful shortcut presentation', () => {
  it('drops an exact conflict from every display channel but retains a reachable distinct alias', () => {
    const winner = global('openSettings', 'Ctrl+Alt+U', 500);
    const shadow = global('toggleSidebar', 'Mod+Alt+U', 5);
    const alt = global('toggleSidebar.alt', 'Ctrl+Alt+I', 4, {commandId:'toggleSidebar'});
    const frame = {context, bindings:[shadow, alt, winner]};
    const display = shortcutPresentationIndex(frame, enabled);
    expect(display.active.get('openSettings')).toEqual([winner]);
    expect(display.active.get('toggleSidebar')).toEqual([alt]);
    expect(display.discovery.get('toggleSidebar')).toEqual([alt]);
    const held = [shortcutKeyFromEvent({key:'Control',code:'ControlLeft'}, false), shortcutKeyFromEvent({key:'Alt',code:'AltLeft'}, false)];
    expect(projectHeldShortcutBindings(display.ranked, held, 'other').get('toggleSidebar')?.map(x=>x.binding.id)).toEqual([alt.id]);
    const press = (key: string): InputEvent => ({kind:'key',phase:'down',at:1,key,code:'Key'+key.toUpperCase(),ctrlKey:true,altKey:true});
    expect(actual(frame.bindings,[press('u')])).toEqual([winner.id]);
    expect(actual(frame.bindings,[press('i')])).toEqual([alt.id]);
    expect(shortcutPresentationIndex(frame, binding => binding !== winner).active.get('toggleSidebar')?.[0]).toBe(shadow);
    expect(shortcutPresentationIndex({ ...frame, context: {...context, scopes:['settings'], modal:true} }, enabled).active.size).toBe(0);
  });

  it('respects dispatch scope and conditions before ranking the remaining alternatives', () => {
    const canvas = global('canvas.action','Mod+K',1,{scope:'canvas', when:'ready == true'});
    const application = global('global.action','Ctrl+K',500);
    const frame = {context:{...context,scopes:['canvas','global'],values:{...context.values,ready:true}}, bindings:[application,canvas]};
    expect(viableShortcutBindings(frame, enabled)).toEqual([canvas]);
    expect(viableShortcutBindings({...frame,context:{...frame.context,values:{...context.values,ready:false}}},enabled)).toEqual([application]);
  });

  it('keeps generic Ctrl viable on the untouched side, without showing the loser while holding Left Ctrl', () => {
    const specific = global('left', 'LeftCtrl+K', 500);
    const generic = global('either', 'Ctrl+K', 5);
    const ranked = viableShortcutBindings({context, bindings:[specific, generic]},enabled);
    expect(ranked).toEqual([specific,generic]);
    for (const [side, winner] of [['Left','left'],['Right','either']]) {
      const held = [shortcutKeyFromEvent({key:'Control',code:'Control'+side},false)];
      expect([...projectHeldShortcutBindings(ranked, held,'other').keys()]).toEqual([winner]);
      expect(actual([generic,specific],[
        {kind:'key',phase:'down',at:1,key:'Control',code:'Control'+side,ctrlKey:true},
        {kind:'key',phase:'down',at:2,key:'k',code:'KeyK',ctrlKey:true},
      ])).toEqual([winner]);
    }
    const ordered = viableShortcutBindings({context, bindings:[{...generic,priority:900},specific]},enabled);
    expect(ordered.map(binding=>binding.id)).toEqual(['either']);
  });

  it.each([
    ['NumpadEnter', 'Enter'],
    ['Numpad1', 'End'], // NumLock switches the logical key without changing the code.
    ['NumpadAdd', '+'],
    ['NumpadDecimal', 'Delete'],
  ])('uses the engine code aliases for guaranteed keypad coverage (%s, logical %s)', (code, key) => {
    const winner = global('toggleSidebar', 'Ctrl+' + code, 500);
    const shadow = global('openSettings', 'Ctrl+Code:' + code, 5);
    const alternative = global('openSettings.alt', 'Alt+J', 1, {commandId: 'openSettings'});
    const frame = {context, bindings: [shadow, winner, alternative]};
    const display = shortcutPresentationIndex(frame, enabled);
    expect(display.active.get('toggleSidebar')).toEqual([winner]);
    expect(display.active.get('openSettings')).toEqual([alternative]);
    expect(display.discovery.get('openSettings')).toEqual([alternative]);
    expect(display.configured.get('openSettings')).toEqual([shadow, alternative]); // Catalog/settings keep configured rules.
    const control = shortcutKeyFromEvent({key: 'Control', code: 'ControlLeft'}, false);
    const numpadEvent: InputEvent = {kind: 'key', phase: 'down', at: 1, key, code, location: 3, ctrlKey: true};
    const numpad = shortcutKeyFromEvent(numpadEvent, false);
    const invariant = shortcutTokenCoverage('Code:' + code, false);
    expect(invariant.aliases.has(code)).toBe(true);
    expect([...invariant.aliases].every(alias => numpad.aliases.has(alias))).toBe(true);
    expect(projectHeldShortcutBindings(display.ranked, [control], 'other').has('openSettings')).toBe(false);
    expect(actual(frame.bindings, [numpadEvent])).toEqual([winner.id]);
    expect(actual(frame.bindings, [{kind: 'key', phase: 'down', at: 1, key: 'j', code: 'KeyJ', altKey: true}])).toEqual([alternative.id]);

    const withoutWinner = shortcutPresentationIndex(frame, binding => binding !== winner);
    expect(withoutWinner.active.get('openSettings')).toEqual([shadow, alternative]);
    expect(projectHeldShortcutBindings(withoutWinner.ranked, [control], 'other').get('openSettings')?.[0]?.binding).toBe(shadow);
  });

  it('keeps distinct main Enter and logical keypad fallback viable when the physical binding ranks first', () => {
    const named = global('name', 'Ctrl+NumpadEnter', 40);
    const physical = global('specific', 'Ctrl+Code:NumpadEnter', 500);
    const main = global('return', 'Ctrl+Code:Enter', 20);
    const bindings = [named, physical, main];
    expect(viableShortcutBindings({context, bindings}, enabled)).toEqual([physical, named, main]);
    const inp = (code: string | undefined, location: number): InputEvent =>
      ({kind: 'key', phase: 'down', at: 1, key: 'Enter', code, location, ctrlKey: true});
    expect(actual(bindings, [inp('NumpadEnter', 3)])).toEqual([physical.id]);
    expect(actual(bindings, [inp(undefined, 3)])).toEqual([named.id]);
    expect(actual(bindings, [inp('Enter', 0)])).toEqual([main.id]);
  });

  it('only hides guaranteed code aliases, including physical-side modifiers, not layout-specific matches', () => {
    const left = global('left', 'LeftCtrl+K', 500);
    const physicalLeft = global('code-left', 'Code:ControlLeft+K', 100);
    const right = global('code-right', 'Code:ControlRight+K', 50);
    const logicalA = global('logical', 'Ctrl+A', 90);
    const physicalA = global('code', 'Ctrl+Code:KeyA', 80);
    const bindings = [right, left, physicalLeft, physicalA, logicalA];
    const ranked = viableShortcutBindings({context, bindings}, enabled);
    expect(ranked).toEqual([left, logicalA, physicalA, right]);
    const condition = (key: string) =>
      ({kind: 'key', phase: 'down', at: 1, key, code: 'KeyA', ctrlKey: true}) as const;
    expect(actual(bindings, [condition('a')])).toEqual([logicalA.id]);
    expect(actual(bindings, [condition('q')])).toEqual([physicalA.id]);
    const ctrl = shortcutKeyFromEvent({key: 'Control', code: 'ControlRight'}, false);
    expect(projectHeldShortcutBindings(ranked, [ctrl], 'other').get('code')?.[0]?.binding).toBe(physicalA);
    expect(projectHeldShortcutBindings(ranked, [ctrl], 'other').has('left')).toBe(false);
  });

  it('preserves ambiguous layout, reachable phases and intentionally shared sequence prefixes', () => {
    const bindings = ['Ctrl+K','Ctrl+Code:KeyK','Seq:Ctrl+K>>X','Up:Ctrl+K','Repeat:Ctrl+K','Hold:450:Ctrl+K']
      .map((combo, i) => global(String(i), combo));
    expect(viableShortcutBindings({context,bindings},enabled)).toEqual(bindings.slice(0, -1)); // sequence owns the hold's starter
    const exact = [global('same1','Seq:Alt+Mod+K>>X',10),global('same2','Seq:Ctrl+Alt+K>>X',5)];
    expect(viableShortcutBindings({context,bindings:exact},enabled)).toEqual([exact[0]]);
  });

  it('hides an unreachable lower-priority Hold while retaining a genuinely reachable modifier-last direct chord', () => {
    const direct = global('direct', 'Alt+J', 500);
    const holdLow = global('hold', 'Hold:500:Alt+J', 1);
    const alt = shortcutKeyFromEvent({ key: 'Alt', code: 'AltLeft' }, false);
    const j = shortcutKeyFromEvent({ key: 'j', code: 'KeyJ' }, false);
    let display = shortcutPresentationIndex({context, bindings:[direct, holdLow]}, enabled);
    expect(display.ranked).toEqual([direct]);
    expect(display.configured.get('hold')).toEqual([holdLow]);
    expect(projectHeldShortcutBindings(display.ranked, [alt], 'other').has('hold')).toBe(false);
    display = shortcutPresentationIndex({context, bindings:[direct, holdLow]}, binding => binding !== direct);
    expect(display.ranked).toEqual([holdLow]);

    const holdHigh = {...holdLow, priority: 999};
    display = shortcutPresentationIndex({context, bindings:[direct, holdHigh]}, enabled);
    expect(display.ranked).toEqual([holdHigh, direct]);
    expect(shortcutQualifications(display.active, direct)).toEqual(['modifierLast']);
    expect(shortcutQualifications(display.active, holdHigh)).toEqual(['baseLast']);
    expect(projectHeldShortcutBindings(display.ranked, [alt], 'other').has('direct')).toBe(false);
    expect(projectHeldShortcutBindings(display.ranked, [alt, j], 'other').has('direct')).toBe(false);
    expect(projectHeldShortcutBindings(display.ranked, [j], 'other').has('direct')).toBe(true);
    expect(projectHeldShortcutBindings(display.ranked, [j, alt], 'other').has('direct')).toBe(true);
    const tap = (key: string, code: string, at: number, altKey = false): InputEvent => ({kind:'key',phase:'down',at,key,code,altKey});
    expect(actual([direct, holdHigh], [tap('j', 'KeyJ', 0), tap('Alt', 'AltLeft', 1, true)])).toEqual([direct.id]);
    expect(actual([direct, holdHigh], [tap('Alt', 'AltLeft', 0, true), tap('j', 'KeyJ', 1, true)])).toEqual([]);
  });

  it('proves total shadowing only with directional coverage and preserves a potential sequence fallback', () => {
    const direct = global('direct', 'J+K', 20);
    const hold = global('hold', 'Hold:500:J+K', 100);
    expect(viableShortcutBindings({context, bindings:[direct, hold]},enabled)).toEqual([hold]);
    const sequence = global('sequence', 'Seq:J+K>>F8', 1);
    expect(viableShortcutBindings({context, bindings:[direct, hold, sequence]},enabled)).toEqual([direct, sequence]);
    const physical = global('physical', 'Hold:500:LeftAlt+J', 100);
    const logical = global('logical', 'Alt+J', 20);
    const left = shortcutKeyFromEvent({key:'Alt',code:'AltLeft'},false);
    const right = shortcutKeyFromEvent({key:'Alt',code:'AltRight'},false);
    const display = shortcutPresentationIndex({context,bindings:[physical,logical]},enabled);
    expect(display.ranked).toEqual([physical, logical]);
    expect(projectHeldShortcutBindings(display.ranked,[left],'other').has('logical')).toBe(false);
    expect(projectHeldShortcutBindings(display.ranked,[right],'other').has('logical')).toBe(true);
    const layout = global('layout', 'Hold:500:Alt+Code:KeyJ', 1);
    expect(viableShortcutBindings({context,bindings:[logical,layout]},enabled)).toEqual([logical,layout]);
  });

  it('qualifies only an active order or sequence-wait dependency, not a disjoint candidate', () => {
    const shorter = global('shorter', 'J');
    const longer = global('longer', 'J+K');
    const sequence = global('sequence','Seq:F8>>F9');
    const release = global('release','Up:F8');
    const frame = {context,bindings:[shorter,longer,sequence,release]};
    const active = shortcutPresentationIndex(frame, enabled);
    expect(active.ranked).toHaveLength(4);
    expect(shortcutQualifications(active.active,longer)).toEqual(['order']);
    expect(shortcutQualifications(active.active,release)).toEqual(['release']);
    const without = shortcutPresentationIndex(frame,binding => binding !== shorter && binding !== sequence);
    expect(shortcutQualifications(without.active,longer)).toEqual([]);
    expect(shortcutQualifications(without.active,release)).toEqual([]);
  });

});
