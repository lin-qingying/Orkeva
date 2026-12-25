import { useEffect, useMemo, useState } from 'react';

type Ticket = { scope: string; query: string; attempt: number };
type Settled<T> = { ticket: Ticket; phase: 'ready'; items: readonly T[] } | { ticket: Ticket; phase: 'error' };
export type SearchState<T> =
  | { phase: 'idle' | 'loading' | 'error'; items: readonly T[] }
  | { phase: 'ready'; items: readonly T[] };
const noItems: readonly never[] = [];

/** A different query/visit never inherits an earlier result, even in the
 * render before its effect starts. Equal text on reopen uses a new ticket. */
export function scopedSearchState<T>(ticket: Ticket | null, settled: Settled<T> | null): SearchState<T> {
  if (!ticket) return { phase: 'idle', items: noItems };
  if (settled?.ticket !== ticket) return { phase: 'loading', items: noItems };
  return settled.phase === 'ready' ? { phase: 'ready', items: settled.items } : { phase: 'error', items: noItems };
}

/** Read-only searchable resource with exact owner/query/retry identity. The
 * reader must be stable while that owner is active; null scope retires a visit. */
export function useScopedSearch<T>(scope: string | null, query: string, read: (query: string) => Promise<readonly T[]>) {
  const [attempt, setAttempt] = useState(0);
  const ticket = useMemo(() => scope === null ? null : { scope, query, attempt }, [scope, query, attempt, read]);
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const state = scopedSearchState(ticket, settled);
  useEffect(() => {
    if (!ticket) return;
    let retired = false;
    void Promise.resolve().then(() => {
      if (retired) return undefined;
      return read(ticket.query);
    }).then(items => {
      if (!retired && items !== undefined) setSettled({ ticket, phase: 'ready', items });
    }, () => {
      if (!retired) setSettled({ ticket, phase: 'error' });
    });
    return () => { retired = true; };
  }, [ticket, read]);
  return {
    ...state,
    retry() {
      if (state.phase !== 'error') return false;
      setAttempt(value => value + 1);
      return true;
    },
  };
}
