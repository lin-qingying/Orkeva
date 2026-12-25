import { describe, expect, it } from 'vitest';
import type { KeymapMacro } from '@orkeva/shared';
import { CommandRegistry } from '../../subsystems/keybindings/commands';
import { createMacroRecordingOwner, macroFingerprint, recordingConfigMatches } from './macro-recording-owner';

const a: KeymapMacro = { id: 'route.fixture', name: 'Route', steps: [{ id: 'toggleSidebar' }] };
const b: KeymapMacro = { id: 'other.fixture', name: 'Other', steps: [{ id: 'toggleSidebar' }] };
const originalSteps = JSON.stringify(a.steps, null, 2);
function fixture() {
  const registry = new CommandRegistry();
  registry.register({ id: 'toggleSidebar', title: 'Sidebar', recordable: true, execute: () => undefined });
  let ids = 0;
  const owner = createMacroRecordingOwner(registry, () => 'macro.' + ++ids);
  const start = (macro?: KeymapMacro, overrides: { name?: string; steps?: string; preserveSteps?: boolean } = {}) => {
    expect(owner.start({ target: macro?.id ?? '', name: macro?.name ?? '',
      steps: JSON.stringify(macro?.steps ?? [], null, 2), baseline: macroFingerprint(macro), preserveSteps: false, ...overrides })).toBe(true);
    return owner.snapshot()!;
  };
  const record = () => registry.dispatch('toggleSidebar', {});
  return { registry, owner, start, record };
}
describe('recording draft application lifetime', () => {
  it('retains stable target, name and recorded steps through arbitrary editor subscribers', async () => {
    const { owner, start, record } = fixture();
    const one = start(a, { name: 'Renamed before recording' });
    const unsubscribe = owner.subscribe(() => undefined); unsubscribe();
    await record(); await record();
    // New editor mounts from the same immutable session snapshot.
    expect(owner.snapshot()).toBe(one);
    expect(owner.start({ target: b.id, name:b.name, steps:originalSteps, baseline: macroFingerprint(b), preserveSteps:false })).toBe(false);
    expect(owner.discard(one.visit)).toBe(false);
    owner.stop(one.visit);
    expect(owner.snapshot()).toMatchObject({ target:a.id,identity:a.id,name:'Renamed before recording',
      steps:JSON.stringify([{id:'toggleSidebar'},{id:'toggleSidebar'}],null,2),recorder:null });
    expect(recordingConfigMatches(owner.snapshot()!, [a,b])).toBe(true);
  });

  it('keeps manual steps both before and during recording until an explicit decision; cancellation retains the draft', async () => {
    const { owner, start, record } = fixture();
    const one=start(a,{steps:'[{"id":"manual"}]',preserveSteps:true});
    await record(); owner.edit(one.visit,'steps','[{"id":"manual-new"}]'); owner.stop(one.visit);
    expect(owner.snapshot()).toMatchObject({steps:'[{"id":"manual-new"}]',recorded:originalSteps});
    owner.decide(one.visit,false);
    expect(owner.snapshot()).toMatchObject({steps:'[{"id":"manual-new"}]',recorded:null});
    expect(owner.discard(one.visit)).toBe(true);
    const two=start(b,{name:'Unsaved rename'});
    await record();owner.cancel(two.visit);
    expect(owner.snapshot()).toMatchObject({name:'Unsaved rename',steps:originalSteps,recorder:null,notice:'cancelled'});
    expect(owner.discard(two.visit)).toBe(true);expect(owner.snapshot()).toBeNull();
  });

  it('does not write an absent or changed recording target and only recovers through explicit save as new', async () => {
    const { owner, start, record } = fixture();
    const one=start(a);await record();owner.stop(one.visit);
    expect(recordingConfigMatches(owner.snapshot()!, [b])).toBe(false);
    const replaced = {...a,name:'New external version'};
    expect(owner.reserveSave(owner.snapshot()!,a,[replaced,b])).toBeNull();
    expect(owner.reserveSave(owner.snapshot()!,a,[b])).toBeNull();
    owner.saveAsNew(one.visit);
    const draft=owner.snapshot()!;
    expect(draft).toMatchObject({target:'',identity:'macro.1',baseline:null});
    const candidate={...a,id:draft.identity};
    const ticket=owner.reserveSave(owner.snapshot()!,candidate,[replaced,b])!;
    expect(ticket).toBeTruthy();owner.finishSave(ticket,true);
    expect(owner.snapshot()).toMatchObject({target:'macro.1',notice:'saved',baseline:macroFingerprint(candidate)});
  });

  it('keeps one reserved new ID through rejection and later edits, and ignores a retired receipt', async () => {
    const { owner, start, record } = fixture();
    const one=start(undefined,{name:'New'});await record();owner.stop(one.visit);
    const candidate={id:one.identity,name:'New',steps:a.steps};
    const first=owner.reserveSave(owner.snapshot()!,candidate,[a,b])!;
    expect(owner.reserveSave(owner.snapshot()!,candidate,[a,b])).toBeNull();
    expect(owner.discard(one.visit)).toBe(false);
    owner.edit(one.visit,'name','newer');
    owner.finishSave(first,false);
    expect(owner.snapshot()).toMatchObject({name:'newer',identity:candidate.id,notice:'failed'});
    const next={...candidate,name:'newer'};
    const staleSnapshot=owner.snapshot()!;
    owner.edit(one.visit,'name','newest');
    expect(owner.reserveSave(staleSnapshot,next,[a,b])).toBeNull();
    const second=owner.reserveSave(owner.snapshot()!,{...next,name:'newest'},[a,b])!;
    owner.edit(one.visit,'steps','[{"id":"later"}]');
    owner.finishSave(second,true);
    expect(owner.snapshot()).toMatchObject({identity:candidate.id,target:candidate.id,steps:'[{"id":"later"}]',notice:'earlier-saved'});
    expect(owner.discard(one.visit)).toBe(true);
    const another=start(b);
    owner.finishSave(first,true); expect(owner.snapshot()).toBe(another);
  });

  it('does not admit late command completion into a later recording session', async () => {
    const { owner, registry, start, record } = fixture();
    let resolveHold!: () => void;
    const hold=new Promise<void>(resolve=>{resolveHold=resolve;});
    registry.register({id:'late',title:'Late',recordable:true,execute:()=>hold});
    const first=start(a);const command=registry.dispatch('late',{});
    owner.cancel(first.visit);owner.discard(first.visit);
    const second=start(b);resolveHold();await command;await record();
    owner.stop(first.visit);
    expect(owner.snapshot()).toBe(second);
    owner.stop(second.visit);
    expect(owner.snapshot()).toMatchObject({target:b.id,steps:originalSteps});
  });
});
