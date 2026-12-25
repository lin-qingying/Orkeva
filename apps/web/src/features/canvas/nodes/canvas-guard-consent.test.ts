import { describe, expect, it, vi } from 'vitest';
import { createCanvasGuardConsent } from './canvas-guard-consent';
const owner = (key = 'one', visit = 1) => ({ key, visit, taskId: 'task', nodeId: 'node', requestId: key });
describe('single decision per displayed canvas guard', () => {
  it('does not send the opposite choice or resubmit a confirmed choice waiting for a graph update', async () => {
    let current = owner(); let resolve!: (v: { ok: boolean }) => void;
    const send = vi.fn(() => new Promise<{ ok: boolean }>(r => { resolve = r; }));
    const ledger = createCanvasGuardConsent(() => current, send);
    const first = ledger.decide('node','one',1,true);
    await ledger.decide('node','one',1,false); expect(send).toHaveBeenCalledTimes(1);
    current = owner('one',3); await ledger.decide('node','one',3,false); expect(send).toHaveBeenCalledTimes(1);
    resolve({ok:true}); await first; expect(ledger.phase('one',3)).toBe('submitted');
    await ledger.decide('node','one',3,false); expect(send).toHaveBeenCalledTimes(1);
    current = owner('two',3); ledger.prune(); expect(ledger.phase('one',3)).toBe('idle');
    await ledger.decide('node','one',3,true); expect(send).toHaveBeenCalledTimes(1);
  });
  it('starts watching only after a deliberate choice and releases the subscription on retirement', async () => {
    let current: ReturnType<typeof owner> | undefined = owner();
    const stop = vi.fn(), watch = vi.fn(() => stop);
    const ledger = createCanvasGuardConsent(() => current, async () => ({ ok: true }), watch);
    expect(watch).not.toHaveBeenCalled();
    await ledger.decide('node', 'one', 1, false);
    expect(watch).toHaveBeenCalledTimes(1);
    current = undefined; ledger.prune(); expect(stop).toHaveBeenCalledOnce();
  });
  it('does not leak rejected obsolete responses or report weak acknowledgements as successes', async () => {
    let current = owner(), resolve!: (v:{ok:boolean})=>void;
    const send = vi.fn(() => new Promise<{ok:boolean}>(r=>{resolve=r;}));
    const ledger = createCanvasGuardConsent(()=>current,send);
    const first=ledger.decide('node','one',1,false);const oldResolve=resolve;current=owner('two',2);
    const next=ledger.decide('node','two',2,true);const secondResolve=resolve;
    // Different request can proceed independently; its own weak result stays local.
    secondResolve({ok:false});await next;expect(ledger.phase('two',2)).toBe('failed');
    expect(ledger.phase('two',3)).toBe('idle');
    oldResolve({ok:false});await first;expect(ledger.phase('one',1)).toBe('idle');
  });
});
