import { describe, expect, it } from 'vitest';
import type { McpServerConfig } from '@orkeva/shared';
import { applyMcpServerIntent, projectMcpServerIntents, readMcpServerReceipt, sameMcpServers } from './mcp-server-intents';
const server=(id:string):McpServerConfig=>({id,name:id,command:'synthetic-never-start',args:[],env:{},enabled:true});
describe('MCP list intent projection',()=>{
  const a=server('a'),b=server('b'),c=server('c');
  it('projects independent exact toggles over confirmed authority without reconstructing previous failed edits',()=>{
    const toggleA={kind:'toggle',server:a,enabled:false} as const, toggleB={kind:'toggle',server:b,enabled:false} as const;
    expect(projectMcpServerIntents([a,b],[toggleA,toggleB])).toEqual([{...a,enabled:false},{...b,enabled:false}]);
    expect(projectMcpServerIntents([a,b],[toggleB])).toEqual([a,{...b,enabled:false}]);
  });
  it('does not target a replaced or ambiguous server ID, and retains other rows verbatim',()=>{
    const remove={kind:'remove',server:a,index:0} as const;
    expect(applyMcpServerIntent([{...a,command:'replacement'},b],remove)).toBeNull();
    expect(applyMcpServerIntent([a,a,b],remove)).toBeNull();
    expect(applyMcpServerIntent([a,b],{kind:'add',server:a})).toBeNull();
    expect(applyMcpServerIntent([a,b],{kind:'add',server:c})).toEqual([a,b,c]);
    expect(applyMcpServerIntent([a,b],remove)).toEqual([b]);
  });
  it('rejects defaulted, duplicate or partial receipts; equality preserves all server fields',()=>{
    expect(readMcpServerReceipt(undefined)).toBeUndefined();
    expect(readMcpServerReceipt([{id:a.id,name:a.name,command:a.command}])).toBeUndefined();
    expect(readMcpServerReceipt([a,a])).toBeUndefined();
    expect(readMcpServerReceipt([a,b])).toEqual([a,b]);
    expect(sameMcpServers([a,b],[a,{...b,enabled:false}])).toBe(false);
    expect(sameMcpServers([{...a,env:{a:'1',b:'2'}}],[{...a,env:{b:'2',a:'1'}}])).toBe(true);
  });
});
