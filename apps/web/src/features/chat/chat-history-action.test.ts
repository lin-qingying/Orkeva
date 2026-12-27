import { describe, expect, it } from 'vitest';
import { ChatMessageSchema } from '@orkeva/shared';
import { acknowledgedHistory, captureHistoryScope, currentHistoryAction, historyLeaseKey, laterHistoryMessages, sameHistoryVisit } from './chat-history-action';

const messages = (['user','assistant','system','user','assistant'] as const).map((role,index)=>ChatMessageSchema.parse({
  taskId:'task-a',id:'msg-'+index,role,createdAt:index,content:'synthetic',eventKind:role==='system'?'orchestration':'message',
}));
const state={activeTaskId:'task-a',activeTask:{id:'task-a',createdAt:1,projectId:'project-a'},getTaskVisit:()=>4,chatRevision:3,
  loadingTask:false,sendingMessage:false,messages};

describe('historical conversation action ownership',()=>{
  it('warns for visible later turns, not the replacement of the last ordinary question/reply',()=>{
    expect(laterHistoryMessages(messages,'regenerate','msg-1')).toBe(2);
    expect(laterHistoryMessages(messages,'edit','msg-0')).toBe(2);
    expect(laterHistoryMessages(messages,'regenerate','msg-4')).toBe(0);
    expect(laterHistoryMessages(messages,'edit','msg-3')).toBe(0);
    expect(laterHistoryMessages(messages,'regenerate','msg-2')).toBeUndefined();
    expect(laterHistoryMessages(messages,'edit','msg-1')).toBeUndefined();
    expect(laterHistoryMessages(messages,'edit','missing')).toBeUndefined();
  });
  it('requires the exact live task instance, visit, revision, role and message identity before dispatch',()=>{
    const original=captureHistoryScope(state)!;
    expect(currentHistoryAction(original,state,'regenerate','msg-1')).toBe(true);
    expect(currentHistoryAction(original,{...state,chatRevision:4},'regenerate','msg-1')).toBe(false);
    expect(currentHistoryAction(original,{...state,messages:messages.slice(2)},'regenerate','msg-1')).toBe(false);
    expect(currentHistoryAction(original,{...state,sendingMessage:true},'regenerate','msg-1')).toBe(false);
    expect(currentHistoryAction(original,{...state,activeTask:{id:'task-a',createdAt:8,projectId:'project-a'}},'regenerate','msg-1')).toBe(false);
    expect(currentHistoryAction(original,{...state,getTaskVisit:()=>5},'regenerate','msg-1')).toBe(false);
    expect(currentHistoryAction(original,{...state,activeTask:{...state.activeTask,projectId:'project-b'}},'regenerate','msg-1')).toBe(false);
    expect(sameHistoryVisit(original,{...state,chatRevision:4})).toBe(true);
    expect(sameHistoryVisit(original,{...state,activeTaskId:'task-b'})).toBe(false);
    expect(captureHistoryScope({...state,loadingTask:true})).toBeUndefined();
  });
  it('shares transport lease across opening/visit/revision but not replaced task identity',()=>{
    const scope=captureHistoryScope(state)!;
    const revisited = {...scope,visit:9,revision:6};
    expect(historyLeaseKey(scope)).toBe(historyLeaseKey(revisited));
    expect(historyLeaseKey(scope)).not.toBe(historyLeaseKey({...scope,createdAt:9}));
  });
  it('does not mistake a stale or unrelated 2xx payload for a completed history replacement',()=>{
    const scope=captureHistoryScope(state)!;
    expect(acknowledgedHistory(scope,{messages,chatRevision:4})).toBe(true);
    expect(acknowledgedHistory(scope,{messages,chatRevision:3})).toBe(false);
    expect(acknowledgedHistory(scope,{messages:undefined,chatRevision:4})).toBe(false);
    expect(acknowledgedHistory(scope,{messages:[{...messages[0]!,taskId:'other'}],chatRevision:4})).toBe(false);
  });

});
