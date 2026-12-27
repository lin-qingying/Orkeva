import { describe, expect, it } from 'vitest';
import { searchOptionId } from './SearchEverywhere';

describe('search palette option identity', () => {
  it('uses the result key, not its changing index, as the accessibility identity', () => {
    const old = ['act-new-task', 'task-prior', 'proj-fixture'].map(key => searchOptionId('results', key));
    const filtered = ['proj-fixture', 'task-prior'].map(key => searchOptionId('results', key));
    expect(filtered).toEqual([old[2], old[1]]);
    expect(searchOptionId('another-search', 'task-prior')).not.toBe(old[1]);
  });

  it('keeps distinct commands and whitespace/non-ASCII keys safe in IDREFs', () => {
    const keys = ['command-what if', 'command-what-if', 'command-什么⚡', 'command-什么', 'command-a-20-b', 'command-a b'];
    const ids = keys.map(key => searchOptionId('results', key));
    expect(new Set(ids).size).toBe(keys.length);
    expect(ids.every(id => /^results-option-[a-f0-9-]+$/.test(id))).toBe(true);
  });
});
