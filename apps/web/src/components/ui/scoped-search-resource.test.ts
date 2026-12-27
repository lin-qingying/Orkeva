import { describe, expect, it } from 'vitest';
import { scopedSearchState } from './scoped-search-resource';
import { readProjectFileSearch } from '../../services/project-file-search';

describe('search result ownership', () => {
  const ticket = { scope:'project-a', query:'sample', attempt:0 };
  it('distinguishes not requested, pending, failed and confirmed empty', () => {
    expect(scopedSearchState(null,null)).toEqual({phase:'idle',items:[]});
    expect(scopedSearchState(ticket,null)).toEqual({phase:'loading',items:[]});
    expect(scopedSearchState(ticket,{ticket,phase:'error'})).toEqual({phase:'error',items:[]});
    expect(scopedSearchState(ticket,{ticket,phase:'ready',items:[]})).toEqual({phase:'ready',items:[]});
  });
  it.each([{...ticket},{...ticket,scope:'project-b'},{...ticket,query:'other'},{...ticket,attempt:1}])('never exposes a retired query or receipt, including same text after reopening', next => {
    expect(scopedSearchState(next,{ticket,phase:'ready',items:['stale.md']})).toEqual({phase:'loading',items:[]});
    expect(scopedSearchState(next,{ticket,phase:'error'})).toEqual({phase:'loading',items:[]});
  });
  it('only accepts well-formed search results; duplicates have one identity', () => {
    expect(readProjectFileSearch({files:[]})).toEqual([]);
    expect(readProjectFileSearch({files:['sample.md','sample.md']})).toEqual(['sample.md']);
    for(const invalid of [null,{}, {files:null},{files:[1]},{files:['']}]) expect(()=>readProjectFileSearch(invalid)).toThrow();
  });
});
