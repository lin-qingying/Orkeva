import { describe, expect, it } from 'vitest';
import { databaseQueryFingerprint, databaseTargetFingerprint, GraphSchema, NodeSchema, type GraphNode } from '@orkeva/shared';
import { compileNodeContext, extractEdgePayload, formatCompiledContextXml } from '../context/compiler.js';

const owner = { taskId: 'task', graphId: 'graph', graphCreatedAt: 1, nodeId: 'source' };
const aPath = 'qa/archive.db', aSql = 'SELECT archive_only FROM hidden_fixture;';
const bPath = 'qa/current.db', bSql = 'SELECT current_only FROM current_fixture;';
const repoPath = '/qa/synthetic-no-access';
const target = NodeSchema.parse({ id:'target', title:'Fixture target', type:'code', prompt:'', position:{ x:1,y:1 } });
function graphWith(source: GraphNode) {
  return GraphSchema.parse({ id:owner.graphId,taskId:owner.taskId,createdAt:owner.graphCreatedAt,updatedAt:1,
    title:'Inert tool context',rootGoal:'Never execute',repoPath,
    nodes:[source,target],edges:[{id:'edge',source:source.id,target:target.id,enabled:true,payloadMode:'full'}] });
}

describe('recorded tool results and current editor configuration are distinct', () => {
  it.each([true, false])('database full edge does not attribute archive rows to a new path/query (capture metadata: %s)', async proven => {
    const observation = {
      ...owner, id:'9333271c-d6bc-4ec5-abda-12b8e2e7fed1',
      target:await databaseTargetFingerprint(aPath,repoPath),query:await databaseQueryFingerprint(aSql),
    };
    const source = NodeSchema.parse({ id:'source', title:'Database fixture', type:'tool', nodeKind:'tool', prompt:'', position:{x:0,y:0},
      toolConfig:{toolKind:'database',dbPath:bPath,sql:bSql},
      toolSnapshot:{ status:'ok', tables:[{name:'archive_only',columns:['value']}],columns:['value'],rows:[['A-only row']],rowCount:1,
        ...(proven ? {databaseObservation:observation} : {}) } });
    const original = NodeSchema.parse(source);
    const expected = proven
      ? 'Recorded database snapshot (source not verified against current configuration):'
      : 'Recorded database snapshot (source unknown; current configuration is not provenance):';
    const payload = extractEdgePayload(source,'full').content;
    expect(payload).toContain('Current configured database: '+bPath);
    expect(payload).toContain('Current configured SQL: '+bSql);
    expect(payload).toContain(expected);
    expect(payload.indexOf('Current configured SQL:')).toBeLessThan(payload.indexOf(expected));
    expect(payload.indexOf(expected)).toBeLessThan(payload.indexOf('archive_only(value)'));
    expect(payload).toContain('A-only row');
    expect(payload).not.toContain('Database: '+bPath);
    expect(payload).not.toContain(aPath);
    expect(payload).not.toContain(aSql);
    expect(payload).not.toContain(observation.id);
    expect(payload).not.toContain(observation.target);
    expect(payload).not.toContain(observation.query);
    const compiled = compileNodeContext(graphWith(source),target.id);
    expect(compiled.slices[0]?.content).toBe(payload);
    expect(formatCompiledContextXml(compiled)).toContain(expected);
    for (const mode of ['summary','error','diff','files'] as const) {
      const content = extractEdgePayload(source,mode).content;
      expect(content).not.toContain(bPath);expect(content).not.toContain(bSql);
      expect(content).not.toContain(aPath);expect(content).not.toContain(aSql);
      expect(content).not.toContain('archive_only');expect(content).not.toContain('A-only row');
      if(mode==='summary'||mode==='error'){
        expect(content).toContain(expected);expect(content).toContain('Rows: 1');
      }else expect(content).not.toContain('Recorded database snapshot');
    }
    expect(source).toEqual(original);
  });

  it('separates the current safe HTTP request from an earlier response while preserving existing edge permissions',()=>{
    const source = NodeSchema.parse({id:'source',title:'HTTP fixture',type:'tool',nodeKind:'tool',prompt:'',position:{x:0,y:0},
      toolConfig:{toolKind:'http_client',method:'POST',url:'https://fixture-user:fixture-password@b.invalid/private-path?token=private-token',
        headers:{Authorization:'private-input-header'},body:'private-input-body'},
      toolSnapshot:{status:'ok',httpStatus:200,latencyMs:4,responsePreview:'Only A response',responseHeaders:{Authorization:'private-output-header'}}});
    const original = NodeSchema.parse(source);
    const payload = extractEdgePayload(source,'full').content;
    expect(payload).toContain('Current configured request: POST https://b.invalid');
    const label='Recorded HTTP snapshot (request source not verified against current configuration):';
    expect(payload).toContain(label);
    expect(payload.indexOf('Current configured request:')).toBeLessThan(payload.indexOf(label));
    expect(payload.indexOf(label)).toBeLessThan(payload.indexOf('HTTP 200'));
    expect(payload).toContain('Only A response');
    expect(payload).not.toContain('Request: POST https://b.invalid');
    expect(payload).not.toMatch(/fixture-user|fixture-password|private-path|private-token|private-input|private-output/);
    const compiled=compileNodeContext(graphWith(source),target.id);
    expect(compiled.slices[0]?.content).toBe(payload);
    expect(formatCompiledContextXml(compiled)).toContain(label);
    for(const mode of ['summary','error','diff','files'] as const){
      const content=extractEdgePayload(source,mode).content;
      expect(content).not.toContain('Only A response');expect(content).not.toMatch(/private-|fixture-user|fixture-password/);
      if(mode==='summary'||mode==='error') {
        expect(content).toContain('Current configured request: POST https://b.invalid');
        expect(content).toContain(label);expect(content).toContain('HTTP 200');
      }else {expect(content).not.toContain('https://b.invalid');expect(content).not.toContain(label);}
    }
    const failed={...source,toolSnapshot:{...source.toolSnapshot!,status:'error' as const,httpStatus:503,error:'private-error',responsePreview:'private-failed-body'}};
    const error=extractEdgePayload(failed,'full').content;
    expect(error).toContain(label);expect(error).toContain('HTTP 503');expect(error).not.toMatch(/private-/);
    expect(source).toEqual(original);
  });
});
