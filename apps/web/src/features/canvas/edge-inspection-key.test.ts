import { describe, expect, it } from 'vitest';
import { EdgeSchema, NodeSchema } from '@orkeva/shared';
import { canvasEdgeTargetNames, edgeInspectionAriaDescriptions, edgeOriginInCanvas, isPlainEdgeInspectionKey } from './edge-inspection-key';
const event = (patch: Partial<KeyboardEvent> = {}) => ({ type:'keydown',key:'Enter',repeat:false,isComposing:false,keyCode:13,
  defaultPrevented:false,altKey:false,ctrlKey:false,metaKey:false,shiftKey:false,getModifierState:()=>false,...patch }) as KeyboardEvent;
describe('edge native inspection keys',()=>{
 it('allows plain Enter and Space including repeat classification by the caller, but not protected or modified input',()=>{
  expect(isPlainEdgeInspectionKey(event())).toBe(true);
  expect(isPlainEdgeInspectionKey(event({key:' '}))).toBe(true);
  expect(isPlainEdgeInspectionKey(event({repeat:true}))).toBe(true);
  for(const patch of [{key:'Escape'},{key:'Tab'},{isComposing:true},{keyCode:229},{ctrlKey:true},{shiftKey:true},{metaKey:true},{altKey:true},{defaultPrevented:true},{getModifierState:()=>true},{type:'keyup'}]){
   expect(isPlainEdgeInspectionKey(event(patch))).toBe(false);
  }
 });
 it('names parallel edges and same-title nodes without implementation IDs, in both languages',()=>{
  const n=(id:string,title:string)=>NodeSchema.parse({id,title,type:'code',position:{x:0,y:0},prompt:'',status:'pending',config:{model:'',reasoningEffort:'',inheritGoal:true,toolPermissions:'read-only',budgetTokens:16000}});
  const edge=(id:string)=>EdgeSchema.parse({id,source:'a',target:'b',payloadMode:'summary'});
  const graph={nodes:[n('a','Same title'),n('b','Same title')],edges:[edge('x'),edge('y')]};
  for(const zh of [false,true]){const names=canvasEdgeTargetNames(graph,zh);
   expect(names.get('x')).toContain('Same title');expect(names.get('x')).not.toBe(names.get('y'));
   expect(names.get('x')).toContain(zh?'节点 1':'node 1');expect(names.get('x')).toContain(zh?'节点 2':'node 2');
  }
  expect(edgeInspectionAriaDescriptions['en-US']).not.toContain('Delete');
  expect(edgeInspectionAriaDescriptions['zh-CN']).not.toContain('Press');
 });
 it('accepts a painted zero-height horizontal edge but not an offscreen or point-sized origin',()=>{
  const rect=(x:number,y:number,width:number,height:number)=>({x,y,width,height,left:x,right:x+width,top:y,bottom:y+height}) as DOMRect;
  expect(edgeOriginInCanvas(rect(10,8,60,0),rect(0,0,80,80))).toBe(true);
  expect(edgeOriginInCanvas(rect(10,90,60,0),rect(0,0,80,80))).toBe(false);
  expect(edgeOriginInCanvas(rect(10,8,0,0),rect(0,0,80,80))).toBe(false);
 });
});
