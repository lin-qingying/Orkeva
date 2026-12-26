import { describe, expect, it, vi } from 'vitest';
import type { ChatActivity } from '@orkeva/shared';
import { createChatTurnOwner } from './chat-turn-owner';

const a = 'a'.repeat(32), b = 'b'.repeat(32), epoch = 'f'.repeat(32);
const scope = { taskId: 'task', createdAt: 10, visit: 1 };
const active = (id: string | null, revision: number, endedTurnId: string | null = null): ChatActivity => ({
  taskId: scope.taskId, taskCreatedAt: scope.createdAt, revision, epoch, endedTurnId,
  turn: id ? { chatTurnId: id, phase: 'running' } : null,
});
const receipt = (id: string, createdAt = scope.createdAt) => ({ ok: true, status: 'requested', taskId: scope.taskId, taskCreatedAt: createdAt, chatTurnId: id });
const deferred = <T>() => { let resolve!: (v:T)=>void; const promise=new Promise<T>(r=>resolve=r); return { promise, resolve }; };
function fixture() {
  let view: {taskId:string; createdAt:number; activity:ChatActivity|null} | null = { taskId: scope.taskId, createdAt: scope.createdAt, activity: null };
  const abort = vi.fn<(taskId:string, body:{expectedTaskCreatedAt:number;chatTurnId:string})=>Promise<unknown>>();
  const createId = vi.fn().mockReturnValueOnce(a).mockReturnValue(b);
  const owner = createChatTurnOwner({ currentView:()=>view, canBegin:()=>Boolean(view), createId, abort });
  return { owner, abort, read:()=>owner.read(view), switch: (next:typeof view)=>{view=next;} };
}
describe('chat turn controls',()=>{
  it('deduplicates in flight, requires exact receipt, and retries only explicitly', async()=>{
    const f=fixture(); const turn=f.owner.begin(scope)!; const first=deferred<unknown>();
    f.abort.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ok:true}).mockResolvedValueOnce(receipt(a,11)).mockResolvedValueOnce(receipt(a));
    const pending=f.owner.stop(turn);
    expect(f.read()?.phase).toBe('pending');
    expect(await f.owner.stop(turn)).toBe(false); expect(f.abort).toHaveBeenCalledTimes(1);
    expect(f.abort).toHaveBeenLastCalledWith('task',{expectedTaskCreatedAt:10,chatTurnId:a});
    first.resolve({error:'refused'}); expect(await pending).toBe(false);
    expect(f.read()?.phase).toBe('failed');
    expect(await f.owner.stop(turn)).toBe(false); expect(f.read()?.phase).toBe('failed');
    expect(await f.owner.stop(turn)).toBe(false); expect(f.read()?.phase).toBe('failed');
    expect(await f.owner.stop(turn)).toBe(true); expect(f.read()?.phase).toBe('requested');
    expect(await f.owner.stop(turn)).toBe(false);
    f.owner.finish(turn,true); expect(f.read()).toBeNull();
  });
  it('retains same-incarnation local transport across visits, no substitute for another incarnation',()=>{
    const f=fixture(); const turn=f.owner.begin(scope)!;
    f.switch({taskId:'other',createdAt:10,activity:null}); expect(f.read()).toBeNull();
    f.switch({taskId:'task',createdAt:11,activity:null}); expect(f.read()).toBeNull();
    f.switch({taskId:'task',createdAt:10,activity:null}); expect(f.read()?.target.chatTurnId).toBe(turn.chatTurnId);
    f.switch({taskId:'task',createdAt:10,activity:active(null,1,a)}); expect(f.read()).toBeNull();
  });
  it('an obsolete receipt cannot change a newer authoritative turn in the same task',async()=>{
    const f=fixture();
    f.switch({taskId:'task',createdAt:10,activity:active(a,1)});
    const old=f.read()!.target, reply=deferred<unknown>();f.abort.mockReturnValue(reply.promise);
    const stopping=f.owner.stop(old);
    f.switch({taskId:'task',createdAt:10,activity:active(b,3,a)});
    expect(f.read()?.target.chatTurnId).toBe(b);
    reply.resolve(receipt(a)); expect(await stopping).toBe(false);
    expect(f.read()).toEqual({target:{taskId:'task',createdAt:10,chatTurnId:b},phase:'available'});
  });
  it('a terminal HTTP receipt retires a stale activity without hiding a subsequent local attempt',()=>{
    const f=fixture(); const old=f.owner.begin(scope)!;
    f.switch({taskId:'task',createdAt:10,activity:active(a,1)});
    f.owner.finish(old,true); expect(f.read()).toBeNull();
    const next=f.owner.begin(scope)!; expect(next.chatTurnId).toBe(b);
    expect(f.read()?.target.chatTurnId).toBe(b);
  });
});
