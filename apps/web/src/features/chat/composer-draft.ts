import type { ChatAttachment, TaskSummary } from '@orkeva/shared';
import { useCallback, useSyncExternalStore, type SetStateAction } from 'react';
import type { ChatNodeReference } from './chat-node-reference';

export type ComposerModeHint = 'explore' | 'image_gen' | 'write' | 'review';
/** Only project-relative references have repository provenance. Browser-granted files
 * and task-owned uploaded assets do not silently become files in another repository. */
export type DraftAttachment = ChatAttachment & { draftProjectId?: string };

type Fields = {
  value: string;
  attachments: DraftAttachment[];
  pickedModel: { scope: string; value: string } | undefined;
  reasoningEffort: string;
  modeHint: ComposerModeHint | null;
  nodeReference: ChatNodeReference | null;
};
type Revision = keyof Pick<Fields, 'value' | 'modeHint' | 'nodeReference'>;
export type ComposerDraft = Fields & { revision: Readonly<Record<Revision, number>>; pending: boolean };
const initial: ComposerDraft = {
  value: '', attachments: [], pickedModel: undefined, reasoningEffort: '', modeHint: null, nodeReference: null,
  revision: { value: 0, modeHint: 0, nodeReference: 0 }, pending: false,
};

/** Session-local drafts; no persistence or sharing across task identities.
 * A project move does not redefine a task. Project-bound references are validated separately. */
export const taskComposerOwner = (task: Pick<TaskSummary, 'id' | 'createdAt'>) =>
  JSON.stringify(['task', task.id, task.createdAt]);

export function createComposerDrafts() {
  const drafts = new Map<string, ComposerDraft>();
  const listeners = new Set<() => void>();
  const get = (owner: string) => drafts.get(owner) ?? initial;
  const publish = (owner: string, next: ComposerDraft) => {
    drafts.set(owner, next);
    for (const listener of [...listeners]) listener();
  };
  function set<K extends keyof Fields>(owner: string, field: K, update: SetStateAction<Fields[K]>) {
    const before = get(owner);
    const value = typeof update === 'function' ? (update as (prior: Fields[K]) => Fields[K])(before[field]) : update;
    if (Object.is(before[field], value)) return;
    const revision = field === 'value' || field === 'modeHint' || field === 'nodeReference'
      ? { ...before.revision, [field]: before.revision[field as Revision] + 1 } : before.revision;
    publish(owner, { ...before, [field]: value, revision });
  }
  return {
    get, set,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    begin(owner: string) {
      const before = get(owner);
      if (before.pending) return undefined;
      publish(owner, { ...before, pending: true });
      return before;
    },
    finish(owner: string, submitted: ComposerDraft, accepted: boolean) {
      const current = get(owner);
      if (!current.pending) return;
      const same = (field: Revision) => current.revision[field] === submitted.revision[field];
      publish(owner, accepted ? {
        ...current, pending: false,
        revision: {
          value: current.revision.value + Number(same('value') && current.value !== ''),
          modeHint: current.revision.modeHint + Number(same('modeHint') && current.modeHint !== null),
          nodeReference: current.revision.nodeReference + Number(same('nodeReference') && current.nodeReference !== null),
        },
        value: same('value') ? '' : current.value,
        modeHint: same('modeHint') ? null : current.modeHint,
        nodeReference: same('nodeReference') ? null : current.nodeReference,
        attachments: current.attachments.filter(attachment => !submitted.attachments.includes(attachment)),
      } : { ...current, pending: false });
    },
    // An exact current submission may not include a stale reference from a different repository.
    reconcileProject(owner: string, projectId: string | null) {
      const current = get(owner);
      const retained = current.attachments.filter(item => item.draftProjectId === undefined || item.draftProjectId === projectId);
      if (retained.length !== current.attachments.length) set(owner, 'attachments', retained);
      return retained.length !== current.attachments.length;
    },
  };
}
export type ComposerDrafts = ReturnType<typeof createComposerDrafts>;
export const taskComposerDrafts = createComposerDrafts();

export function useComposerField<K extends keyof Fields>(store: ComposerDrafts, owner: string, field: K) {
  const read = useCallback(() => store.get(owner)[field], [store, owner, field]);
  const value = useSyncExternalStore(store.subscribe, read, read);
  const set = useCallback((update: SetStateAction<Fields[K]>) => store.set(owner, field, update), [store, owner, field]);
  return [value, set] as const;
}

export function payloadAttachments(items: DraftAttachment[]): ChatAttachment[] {
  return items.map(({draftProjectId: _, ...attachment}) => attachment);
}
