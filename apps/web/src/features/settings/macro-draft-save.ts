/** A macro save owns one editor visit and one draft revision, not whichever
 * macro happens to be selected when an asynchronous acknowledgement returns. */
export function createMacroDraftSaveOwner() {
  let visit = 0, revision = 0, identity = '';
  type Ticket = Readonly<{ visit: number; revision: number; id: string }>;
  let pending: Ticket | null = null;
  return {
    select(id: string) { visit++; revision = 0; identity = id; },
    edit() { revision++; },
    reserve(makeId: () => string): Ticket | null {
      if (pending) return null;
      identity ||= makeId(); // stable across rejected writes, edits and deliberate retry
      return pending = { visit, revision, id: identity };
    },
    finish(ticket: Ticket) {
      if (pending !== ticket) return 'retired' as const;
      pending = null;
      return ticket.visit !== visit ? 'retired' as const
        : ticket.revision !== revision ? 'edited' as const : 'current' as const;
    },
  };
}
