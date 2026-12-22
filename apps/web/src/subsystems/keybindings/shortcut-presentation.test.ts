import { describe, expect, it } from 'vitest';
import { selectShortcutBindings } from './candidate-selection';
import { createInputEngine, shortcutKeyFromEvent, type InputEvent } from './input-engine';
import type { EffectiveKeybinding } from './keymap';
import type { WorkbenchShortcutContext } from './runtime';
import { projectHeldShortcutBindings, shortcutPresentationIndex, viableShortcutBindings } from './shortcut-presentation';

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

  it('preserves ambiguous layout, different phases and intentionally shared sequence prefixes', () => {
    const bindings = ['Ctrl+K','Ctrl+Code:KeyK','Seq:Ctrl+K>>X','Up:Ctrl+K','Repeat:Ctrl+K','Hold:450:Ctrl+K']
      .map((combo, i) => global(String(i), combo));
    expect(viableShortcutBindings({context,bindings},enabled)).toEqual(bindings);
    const exact = [global('same1','Seq:Alt+Mod+K>>X',10),global('same2','Seq:Ctrl+Alt+K>>X',5)];
    expect(viableShortcutBindings({context,bindings:exact},enabled)).toEqual([exact[0]]);
  });
});
