import { describe, expect, it } from 'vitest';
import { providerTargetNames } from './provider-target-name';

describe('provider action targets', () => {
  it.each([false,true])('distinguishes identical names using stable public IDs, never list position (%s)', zh => {
    const a={id:'public-a',name:'Same'},b={id:'public-b',name:'Same'},c={id:'public-c',name:'Unique'};
    const first=providerTargetNames([a,b,c],zh), reordered=providerTargetNames([c,b,a],zh);
    expect(reordered).toEqual(first);
    expect(first.get(a.id)).toContain(a.id);
    expect(first.get(b.id)).toContain(b.id);
    expect(first.get(a.id)).not.toBe(first.get(b.id));
    expect(first.get(c.id)).toBe(c.name);
  });
  it('does not confuse normalized names or intentionally chosen labels with generated targets', () => {
    const rows=[{id:'a',name:' Café '},{id:'b',name:'Cafe\u0301'},{id:'c',name:'Café (provider ID: a)'}];
    const names=providerTargetNames(rows,false);
    expect(new Set([...names.values()].map(name=>name.normalize().toLowerCase())).size).toBe(3);
    expect(names.get('c')).toBe(rows[2]!.name);
    expect(names.get('a')).toContain('provider ID: a');
    expect([...providerTargetNames([...rows].reverse(),false)]).toEqual([...names]);
  });
});
