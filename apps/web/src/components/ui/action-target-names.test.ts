import { describe, expect, it } from 'vitest';
import { disambiguateActionTargets } from './action-target-names';

describe('disambiguateActionTargets', () => {
  const labels = {
    unnamed: (row: number) => `Unnamed server ${row}`,
    duplicate: (title: string, row: number) => `${title} (server ${row})`,
  };

  it('preserves display spelling and uses one-based visible row order for blank or equal names', () => {
    expect(disambiguateActionTargets([' Atlas ', ' ', 'atlas', 'Birch'], labels))
      .toEqual(['Atlas (server 1)', 'Unnamed server 2', 'atlas (server 3)', 'Birch']);
  });

  it('compares Unicode-equivalent names without transforming what the user hears', () => {
    expect(disambiguateActionTargets(['Café', 'Cafe\u0301'], labels))
      .toEqual(['Café (server 1)', 'Cafe\u0301 (server 2)']);
    expect(disambiguateActionTargets([], labels)).toEqual([]);
  });
  it('does not collide with an authored title that already contains the generated ordinal', () => {
    expect(disambiguateActionTargets(['Café', 'Café', 'Café (node 1)'], {
      ...labels, duplicate: (title, row) => `${title} (node ${row})`,
    })).toEqual(['Café (node 1) (node 1)', 'Café (node 2)', 'Café (node 1)']);
  });

  it('terminates deterministically for a formatter that ignores its inputs', () => {
    expect(disambiguateActionTargets(['Atlas', 'Atlas', 'Repeated'], {
      unnamed: () => 'Repeated', duplicate: () => 'Repeated',
    })).toEqual(['Repeated · 1', 'Repeated · 2', 'Repeated']);
  });
});
