/** A retained, explicitly editable record is owned by its stable membership
 * and a single edit occurrence. A transport ticket may settle while another
 * row (or another view) owns focus, never taking that new editor over. */
interface RecordDraft {
  key: string;
  membership: symbol;
  occurrence: symbol;
}
interface RecordTicket<K> {
  key: string;
  membership: symbol;
  kind: K;
}
interface Snapshot<D, K> {
  drafts: ReadonlyMap<string, D>;
  pending: ReadonlyMap<string, RecordTicket<K>>;
}
export function createRetainedRecordDrafts<D extends RecordDraft, K>() {
  let snapshot: Snapshot<D, K> = { drafts: new Map(), pending: new Map() };
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot<D, K>) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const get = (key: string, membership: symbol) => {
    const draft = snapshot.drafts.get(key);
    return draft?.membership === membership ? draft : undefined;
  };
  const open = (draft: D) => {
    const existing = get(draft.key, draft.membership);
    if (existing) return existing;
    const drafts = new Map(snapshot.drafts);
    drafts.set(draft.key, draft);
    publish({ ...snapshot, drafts });
    return draft;
  };
  const update = (draft: D) => {
    if (get(draft.key, draft.membership)?.occurrence !== draft.occurrence) return false;
    const drafts = new Map(snapshot.drafts);
    drafts.set(draft.key, draft);
    publish({ ...snapshot, drafts });
    return true;
  };
  const discard = (draft: D) => {
    if (get(draft.key, draft.membership)?.occurrence !== draft.occurrence) return false;
    const drafts = new Map(snapshot.drafts);
    drafts.delete(draft.key);
    publish({ ...snapshot, drafts });
    return true;
  };
  const hasPending = (key: string, membership: symbol) => snapshot.pending.get(key)?.membership === membership;
  const begin = (key: string, membership: symbol, kind: K) => {
    if (hasPending(key, membership)) return;
    const ticket: RecordTicket<K> = { key, membership, kind };
    const pending = new Map(snapshot.pending);
    pending.set(key, ticket);
    publish({ ...snapshot, pending });
    return ticket;
  };
  const finish = (ticket: RecordTicket<K>) => {
    if (snapshot.pending.get(ticket.key) !== ticket) return;
    const pending = new Map(snapshot.pending);
    pending.delete(ticket.key);
    publish({ ...snapshot, pending });
  };
  const prune = (isCurrent: (key: string, membership: symbol) => boolean) => {
    const drafts = new Map([...snapshot.drafts].filter(([key, draft]) => isCurrent(key, draft.membership)));
    const pending = new Map([...snapshot.pending].filter(([key, ticket]) => isCurrent(key, ticket.membership)));
    if (drafts.size !== snapshot.drafts.size || pending.size !== snapshot.pending.size) publish({ drafts, pending });
  };
  return { snapshot: () => snapshot, subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    get, open, update, discard, begin, finish, hasPending, prune };
}
