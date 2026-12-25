import type { HistoryScope } from './chat-history-action';

export type HistoryEdit = Readonly<Pick<HistoryScope, 'taskId' | 'createdAt' | 'projectId' | 'revision'> & { messageId: string }>;
type Selection = Readonly<{ start: number; end: number; direction: 'forward' | 'backward' | 'none' }>;
export type HistoryEditDraft = Readonly<{ session: HistoryEdit; text: string; selection: Selection }>;

export function createHistoryEditDrafts() {
  const drafts = new Map<string, HistoryEditDraft>();
  const listeners = new Set<() => void>();
  const publish = () => listeners.forEach(listener => listener());
  const get = (owner: string) => drafts.get(owner);
  return {
    get,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start(owner: string, session: HistoryEdit, text: string) {
      if (get(owner)) return false;
      drafts.set(owner, { session, text, selection: { start: text.length, end: text.length, direction: 'none' } });
      publish();
      return true;
    },
    change(owner: string, session: HistoryEdit, text: string, selection: Selection) {
      const current = get(owner);
      if (current?.session !== session) return;
      if (current.text === text && current.selection.start === selection.start &&
          current.selection.end === selection.end && current.selection.direction === selection.direction) return;
      drafts.set(owner, { session, text, selection });
      publish();
    },
    clear(owner: string, session: HistoryEdit) {
      if (get(owner)?.session !== session) return;
      drafts.delete(owner);
      publish();
    },
  };
}

// In-memory drafts follow the stable task instance, not the drawer placement.
export const historyEditDrafts = createHistoryEditDrafts();
export const noHistoryEditDraft = () => undefined;
