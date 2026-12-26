import { AbortChatMessageReceiptSchema, type AbortChatMessageRequest, type ChatActivity } from '@orkeva/shared';

export type ChatTurnTarget = Readonly<{ taskId: string; createdAt: number; chatTurnId: string }>;
export type ChatTurnOrigin = Readonly<{ taskId: string; createdAt: number; visit: number }>;
export type ChatStopPhase = 'available' | 'pending' | 'requested' | 'failed';
export type ChatStopControl = Readonly<{ target: ChatTurnTarget; phase: ChatStopPhase }>;
type LocalTurn = ChatTurnTarget & { visit: number; observed?: boolean; retired?: boolean };
type View = { taskId: string; createdAt: number; activity: ChatActivity | null };
const taskKey = (target: Pick<ChatTurnTarget, 'taskId' | 'createdAt'>) => JSON.stringify([target.taskId, target.createdAt]);
const turnKey = (target: ChatTurnTarget) => JSON.stringify([target.taskId, target.createdAt, target.chatTurnId]);

/** Running HTTP attempts survive navigation, while confirmed server activity
 * also makes another window's turn controllable. Never use an unscoped stream
 * message or a task ID alone as an abort target. */
export function createChatTurnOwner({ currentView, canBegin, createId, abort }: {
  currentView: () => View | null;
  canBegin: (origin: ChatTurnOrigin) => boolean;
  createId: () => string;
  abort: (taskId: string, request: AbortChatMessageRequest) => Promise<unknown>;
}) {
  const local = new Map<string, LocalTurn>();
  const finished = new Map<string, string>();
  const receipts = new Map<string, { target: ChatTurnTarget; phase: ChatStopPhase; request: symbol }>();
  const listeners = new Set<() => void>();
  let revision = 0;
  const publish = () => { revision++; for (const listener of [...listeners]) listener(); };
  const read = (view: View | null): ChatStopControl | null => {
    if (!view) return null;
    const key = taskKey(view);
    const activity = view.activity?.taskId === view.taskId && view.activity.taskCreatedAt === view.createdAt ? view.activity : null;
    const transport = local.get(key);
    const authoritative = activity?.turn?.chatTurnId !== finished.get(key) ? activity?.turn : null;
    const id = authoritative?.chatTurnId ?? (transport && !transport.retired && activity?.endedTurnId !== transport.chatTurnId ? transport.chatTurnId : undefined);
    if (!id) return null;
    const target = { taskId: view.taskId, createdAt: view.createdAt, chatTurnId: id };
    return { target, phase: authoritative?.chatTurnId === id && authoritative.phase === 'stop-requested'
      ? 'requested' : receipts.get(turnKey(target))?.phase ?? 'available' };
  };
  function pruneSettled() {
    // Retain the newest bounded hints for previously visited tasks, and never
    // evict a still-pending transport simply because another task is opened.
    while (finished.size > 128) finished.delete(finished.keys().next().value!);
    let excess = receipts.size - 128;
    if (excess > 0) for (const [key, entry] of receipts) {
      if (entry.phase !== 'pending') { receipts.delete(key); if (--excess <= 0) break; }
    }
  }
  return {
    observe(view: View) {
      const activity = view.activity;
      if (!activity || activity.taskId !== view.taskId || activity.taskCreatedAt !== view.createdAt) return;
      const key = taskKey(view), transport = local.get(key);
      const liveId = activity.turn?.chatTurnId;
      if (transport) {
        if (liveId === transport.chatTurnId) transport.observed = true;
        else if (activity.endedTurnId === transport.chatTurnId || (transport.observed && liveId !== transport.chatTurnId)) transport.retired = true;
      }
      for (const [receiptKey, entry] of receipts) {
        if (entry.target.taskId !== view.taskId) continue;
        if (entry.target.createdAt !== view.createdAt ||
          (entry.target.chatTurnId !== liveId && !(transport?.chatTurnId === entry.target.chatTurnId && !transport.retired))) {
          receipts.delete(receiptKey);
        }
      }
      for (const [task, turn] of finished) {
        if (task === key && (activity.endedTurnId === turn || (liveId && liveId !== turn))) finished.delete(task);
        else if (task !== key && JSON.parse(task)[0] === view.taskId) finished.delete(task);
      }
      pruneSettled();
      // graphStore's observation already publishes the triggering snapshot
      // to React; no additional owner callback needed to re-render.
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    revision: () => revision,
    read,
    begin(origin: ChatTurnOrigin): LocalTurn | null {
      const view = currentView();
      if (!canBegin(origin) || !view || read(view)) return null;
      const key = taskKey(origin);
      if (local.has(key)) return null;
      const turn = { ...origin, chatTurnId: createId() };
      local.set(key, turn);
      publish();
      return turn;
    },
    finish(turn: LocalTurn, confirmedEnded: boolean) {
      const key = taskKey(turn);
      if (local.get(key) !== turn) return;
      local.delete(key);
      if (confirmedEnded) { finished.delete(key); finished.set(key, turn.chatTurnId); receipts.delete(turnKey(turn)); pruneSettled(); }
      publish();
    },
    async stop(target: ChatTurnTarget): Promise<boolean> {
      const current = read(currentView()), key = turnKey(target);
      if (!current || turnKey(current.target) !== key || (current.phase !== 'available' && current.phase !== 'failed')) return false;
      const request = Symbol('chat stop');
      receipts.set(key, { target, phase: 'pending', request }); publish();
      let accepted = false;
      try {
        const reply = AbortChatMessageReceiptSchema.safeParse(await abort(target.taskId, {
          expectedTaskCreatedAt: target.createdAt, chatTurnId: target.chatTurnId,
        }));
        accepted = reply.success && reply.data.taskId === target.taskId &&
          reply.data.taskCreatedAt === target.createdAt && reply.data.chatTurnId === target.chatTurnId;
      } catch { /* The running operation is unknown; allow an explicit stop retry only. */ }
      if (receipts.get(key)?.request !== request || finished.get(taskKey(target)) === target.chatTurnId) return false;
      const live = read(currentView());
      // Keep an exact receipt across visits for the same still-running target;
      // it cannot replace another target's phase or revive an ended turn.
      if (live && taskKey(live.target) === taskKey(target) && turnKey(live.target) !== key) {
        receipts.delete(key); publish(); return false;
      }
      receipts.set(key, { target, phase: accepted ? 'requested' : 'failed', request }); pruneSettled(); publish();
      return accepted;
    },
  };
}
