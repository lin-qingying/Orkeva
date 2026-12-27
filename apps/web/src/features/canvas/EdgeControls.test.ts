import { describe, expect, it } from 'vitest';
import { EdgeSchema } from '@orkeva/shared';
import { acknowledgedEdgeEdit, matchingEdgeEdit } from './EdgeControls';
const base=EdgeSchema.parse({id:'qa',source:'a',target:'b',payloadMode:'summary'});
describe('shared edge choice receipts',()=>{
  it('requires exact endpoint, field and accepted value, not any resolved HTTP response',()=>{
    const receipt={...base,payloadMode:'diff' as const};
    expect(matchingEdgeEdit(base,receipt,'payloadMode',{payloadMode:'diff'})).toBe(true);
    expect(matchingEdgeEdit(base,undefined,'payloadMode',{payloadMode:'diff'})).toBe(false);
    expect(matchingEdgeEdit(base,base,'payloadMode',{payloadMode:'diff'})).toBe(false);
    expect(matchingEdgeEdit(base,{...receipt,target:'different'},'payloadMode',{payloadMode:'diff'})).toBe(false);
  });
  it('reconciles only a still-current leaf; preserves unrelated later fields and newer divergent values',()=>{
    const receipt={...base,payloadMode:'diff' as const};
    const later={...base,enabled:false,label:'newer'};
    expect(acknowledgedEdgeEdit(base,later,receipt,'payloadMode')).toEqual({...later,payloadMode:'diff'});
    expect(acknowledgedEdgeEdit(base,{...later,payloadMode:'error'},receipt,'payloadMode')).toBeNull();
    expect(acknowledgedEdgeEdit(base,{...later,payloadMode:'diff'},receipt,'payloadMode')).toEqual({...later,payloadMode:'diff'});
  });
});
