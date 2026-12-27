import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

export type ScopedReadState<Value> =
  | { phase: 'idle' | 'loading' }
  | { phase: 'ready'; value: Value }
  | { phase: 'error'; message?: string };

export type SettledScopedRead<Ticket, Value> =
  | { ticket: Ticket; phase: 'ready'; value: Value }
  | { ticket: Ticket; phase: 'error'; message?: string };

/** Only the exact opening + attempt may supply data, even before its effect runs. */
export function scopedReadState<Ticket, Value>(
  ticket: Ticket | null, settled: SettledScopedRead<Ticket, Value> | null,
): ScopedReadState<Value> {
  if (!ticket) return { phase: 'idle' };
  if (settled?.ticket !== ticket) return { phase: 'loading' };
  return settled.phase === 'ready' ? { phase: 'ready', value: settled.value }
    : { phase: 'error', message: settled.message };
}

/** A synchronous claim closes the gap before React commits the loading state. */
export function createScopedReadRetryClaim<Ticket>() {
  let claimed: Ticket | null = null;
  return (ticket: Ticket | null, active: Ticket | null, phase: ScopedReadState<unknown>['phase']) => {
    if (!ticket || ticket !== active || phase !== 'error' || claimed === ticket) return false;
    claimed = ticket;
    return true;
  };
}

const alwaysCurrent = () => true;

/** Read-only resource tied to the exact owner/visit. A stable reader receives
 * that owner; a retry is one GET for the current failed attempt, never a write.
 * A caller with external synchronous ownership can invalidate before React's
 * next commit (for example a modal opening held in an application store). */
export function useScopedRead<Owner, Value>(
  owner: Owner | null, read: (owner: Owner) => Promise<Value>,
  owns: (owner: Owner) => boolean = alwaysCurrent,
) {
  const [attempt, setAttempt] = useState<{ owner: Owner } | null>(null);
  const ticket = useMemo(() => owner === null ? null : { owner, attempt: attempt?.owner === owner ? attempt : null },
    [owner, attempt, read, owns]);
  const [settled, setSettled] = useState<SettledScopedRead<NonNullable<typeof ticket>, Value> | null>(null);
  const state = scopedReadState(ticket, settled);
  const current = useRef<typeof ticket>(null);
  const claim = useMemo(createScopedReadRetryClaim<NonNullable<typeof ticket>>, []);

  useLayoutEffect(() => {
    current.current = ticket;
    return () => { if (current.current === ticket) current.current = null; };
  }, [ticket]);

  useEffect(() => {
    if (!ticket) return;
    let retired = false;
    const alive = () => !retired && current.current === ticket && owns(ticket.owner);
    // The microtask lets StrictMode retire a trial mount before dispatch.
    void Promise.resolve().then(async () => {
      if (!alive()) return;
      try {
        const value = await read(ticket.owner);
        if (alive()) setSettled({ ticket, phase: 'ready', value });
      } catch (error) {
        if (alive()) setSettled({ ticket, phase: 'error', message: error instanceof Error ? error.message : undefined });
      }
    });
    return () => { retired = true; };
  }, [ticket, read, owns]);

  return {
    ...state,
    retrying: state.phase === 'loading' && ticket?.attempt != null,
    retry() {
      if (!ticket || !owns(ticket.owner) || !claim(ticket, current.current, state.phase)) return false;
      setAttempt({ owner: ticket.owner });
      return true;
    },
  };
}
