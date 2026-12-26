import { useCallback, useMemo } from 'react';
import { scopedReadState, useScopedRead } from './scoped-read-resource';

type Ticket = { scope: string; query: string; attempt: number };
type SearchOwner = Pick<Ticket, 'scope' | 'query'>;
type Settled<T> = { ticket: Ticket; phase: 'ready'; items: readonly T[] } | { ticket: Ticket; phase: 'error' };
export type SearchState<T> =
  | { phase: 'idle' | 'loading' | 'error'; items: readonly T[] }
  | { phase: 'ready'; items: readonly T[] };
const noItems: readonly never[] = [];

/** A different query/visit never inherits an earlier result, even in the
 * render before its effect starts. Equal text on reopen uses a new ticket. */
export function scopedSearchState<T>(ticket: Ticket | null, settled: Settled<T> | null): SearchState<T> {
  const state = scopedReadState(ticket, settled?.phase === 'ready'
    ? { ticket: settled.ticket, phase: 'ready', value: settled.items } : settled);
  return state.phase === 'ready' ? { phase: 'ready', items: state.value } : { phase: state.phase, items: noItems };
}

/** Search specializes the shared read-only owner with a project scope + query. */
export function useScopedSearch<T>(scope: string | null, query: string, read: (query: string) => Promise<readonly T[]>) {
  const owner = useMemo(() => scope === null ? null : { scope, query }, [scope, query]);
  const reader = useCallback((owner: SearchOwner) => read(owner.query), [read]);
  const state = useScopedRead(owner, reader);
  return { phase: state.phase, items: state.phase === 'ready' ? state.value : noItems, retry: state.retry };
}
