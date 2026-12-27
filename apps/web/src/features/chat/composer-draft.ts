import { attachmentLimitViolation, type ChatAttachment, type TaskSummary } from '@orkeva/shared';
import { useCallback, useSyncExternalStore, type SetStateAction } from 'react';
import type { ChatNodeReference } from './chat-node-reference';
import { AttachmentCapacity } from './composer-attachment-capacity';
import type { OrdinaryRetry } from './ordinary-send';

export type ComposerModeHint = 'explore' | 'image_gen' | 'write' | 'review';
/** Only project-relative references have repository provenance. Browser-granted files
 * and task-owned uploaded assets do not silently become files in another repository. */
export type DraftAttachment = ChatAttachment;

type Fields = {
  value: string;
  attachments: DraftAttachment[];
  pickedModel: { scope: string; value: string } | undefined;
  reasoningEffort: string;
  modeHint: ComposerModeHint | null;
  nodeReference: ChatNodeReference | null;
};
type Revision = keyof Pick<Fields, 'value' | 'modeHint' | 'nodeReference'>;
export type RetainedComposerDraft = Fields & { id: number; kind: 'unconfirmed' | 'retained'; retry?: OrdinaryRetry };
export type ComposerDraft = Fields & { revision: Readonly<Record<Revision, number>>; editRevision: number; pending: boolean; retained: readonly RetainedComposerDraft[]; retry?: OrdinaryRetry };
const fields = (draft: Fields): Fields => ({
  value: draft.value, attachments: draft.attachments, pickedModel: draft.pickedModel,
  reasoningEffort: draft.reasoningEffort, modeHint: draft.modeHint, nodeReference: draft.nodeReference,
});
export const hasDraftContent = (draft: Fields) => Boolean(draft.value.length || draft.attachments.length || draft.modeHint || draft.nodeReference);
const sameMaterial = (a: Fields, b: Fields) =>
  a.value === b.value && a.modeHint === b.modeHint && a.nodeReference === b.nodeReference &&
  a.pickedModel?.value === b.pickedModel?.value && a.reasoningEffort === b.reasoningEffort &&
  a.attachments.length === b.attachments.length && a.attachments.every((item, i) => item === b.attachments[i]);

function forTask<T extends Fields>(draft: T, taskId: string): T {
  return {...draft, pickedModel: draft.pickedModel ? {...draft.pickedModel, scope: 'task:' + taskId} : undefined};
}
export function draftForTask(draft: ComposerDraft, taskId: string): ComposerDraft {
  return { ...forTask(draft, taskId), retained: draft.retained.map(item => forTask(item, taskId)) };
}
const initial: ComposerDraft = {
  value: '', attachments: [], pickedModel: undefined, reasoningEffort: '', modeHint: null, nodeReference: null,
  revision: { value: 0, modeHint: 0, nodeReference: 0 }, editRevision: 0, pending: false, retained: [],
};

/** Session-local drafts; no persistence or sharing across task identities.
 * A project move does not redefine a task. Project-bound references are validated separately. */
export const taskComposerOwner = (task: Pick<TaskSummary, 'id' | 'createdAt'>) =>
  JSON.stringify(['task', task.id, task.createdAt]);

export function createComposerDrafts() {
  const drafts = new Map<string, ComposerDraft>();
  const redirects = new Map<string, (update: SetStateAction<DraftAttachment[]>) => void>();
  const capacities = new Map<string, AttachmentCapacity>();
  let retainedId = 0;
  const retain = (draft: Fields, kind: RetainedComposerDraft['kind'], retry?: OrdinaryRetry): RetainedComposerDraft =>
    ({...fields(draft), id: ++retainedId, kind, ...(retry ? { retry } : {})});
  const listeners = new Set<() => void>();
  const get = (owner: string) => drafts.get(owner) ?? initial;
  const publish = (owner: string, next: ComposerDraft) => {
    drafts.set(owner, next);
    for (const listener of [...listeners]) listener();
  };
  function set<K extends keyof Fields>(owner: string, field: K, update: SetStateAction<Fields[K]>) {
    const redirect = field === 'attachments' ? redirects.get(owner) : undefined;
    if (redirect) { redirect(update as SetStateAction<DraftAttachment[]>); return; }
    const before = get(owner);
    const value = typeof update === 'function' ? (update as (prior: Fields[K]) => Fields[K])(before[field]) : update;
    if (Object.is(before[field], value)) return;
    const revision = field === 'value' || field === 'modeHint' || field === 'nodeReference'
      ? { ...before.revision, [field]: before.revision[field as Revision] + 1 } : before.revision;
    const next = { ...before, [field]: value, revision };
    const changed = !sameMaterial(before, next);
    if (changed) next.editRevision++;
    if (before.retry && changed) {
      // Editing is a new intent. Keep the unresolved old snapshot explicitly
      // recoverable rather than reusing its request ID based on equal text.
      next.retry = undefined;
      if (!before.pending) next.retained = [...before.retained, retain(before, 'unconfirmed', before.retry)];
    }
    publish(owner, next);
  }
  const attachmentCapacity = (owner: string): AttachmentCapacity => {
    let capacity = capacities.get(owner);
    if (!capacity) {
      capacity = new AttachmentCapacity(() => get(owner).attachments,
        items => set(owner, 'attachments', prev => [...prev, ...items]),
        () => { for (const listener of [...listeners]) listener(); });
      capacities.set(owner, capacity);
    }
    return capacity;
  };
  return {
    get, set, attachmentCapacity,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    begin(owner: string) {
      const before = get(owner);
      if (before.pending || attachmentCapacity(owner).pending() || attachmentLimitViolation(before.attachments)) return undefined;
      publish(owner, { ...before, pending: true });
      return before;
    },
    finish(owner: string, submitted: ComposerDraft, accepted: boolean, retainFailure?: RetainedComposerDraft['kind'], retry?: OrdinaryRetry) {
      const current = get(owner);
      if (!current.pending) return;
      const same = (field: Revision) => current.revision[field] === submitted.revision[field];
      const sameIntent = current.editRevision === submitted.editRevision && sameMaterial(current, submitted);
      publish(owner, accepted ? {
        ...current, pending: false, retry: undefined,
        revision: {
          value: current.revision.value + Number(same('value') && current.value !== ''),
          modeHint: current.revision.modeHint + Number(same('modeHint') && current.modeHint !== null),
          nodeReference: current.revision.nodeReference + Number(same('nodeReference') && current.nodeReference !== null),
        },
        value: same('value') ? '' : current.value,
        modeHint: same('modeHint') ? null : current.modeHint,
        nodeReference: same('nodeReference') ? null : current.nodeReference,
        attachments: current.attachments.filter(attachment => !submitted.attachments.includes(attachment)),
        retained: current.retained.filter(item => !submitted.retry || item.retry?.wire.submissionId !== submitted.retry.wire.submissionId)
          .map(item => item.retry ? item : ({...item, attachments: item.attachments.filter(att => !submitted.attachments.includes(att))})),
      } : { ...current, pending: false,
        retry: sameIntent ? retry ?? submitted.retry : current.retry,
        retained: retainFailure && !sameIntent && hasDraftContent(submitted)
          ? [...current.retained, retain(submitted, retainFailure, retry ?? submitted.retry)] : current.retained,
      });
    },
    /** Only a deliberately created task can inherit a welcome draft. A collision never overwrites its existing editor. */
    adopt(owner: string, source: ComposerDraft, taskId: string, pending: boolean) {
      const current = get(owner);
      if (current.pending || attachmentCapacity(owner).pending() || hasDraftContent(current) || current.retained.length) return false;
      const adopted = draftForTask(source, taskId);
      publish(owner, {...adopted, pending,
        retained: adopted.retained.map(item => retain(item, item.kind, item.retry))});
      return true;
    },
    forwardAttachments(owner: string, apply: (update: SetStateAction<DraftAttachment[]>) => void, target: AttachmentCapacity) {
      redirects.set(owner, apply);
      attachmentCapacity(owner).forward(target);
    },
    restore(owner: string, id: number) {
      const current = get(owner);
      if (current.pending || attachmentCapacity(owner).pending()) return false;
      const selected = current.retained.find(item => item.id === id);
      if (!selected) return false;
      const other = current.retained.filter(item => item.id !== id);
      if (hasDraftContent(current)) other.push(retain(current, current.retry ? 'unconfirmed' : 'retained', current.retry));
      publish(owner, { ...current, ...fields(selected), retained: other, retry: selected.retry, editRevision: current.editRevision + 1,
        revision: { value: current.revision.value + 1, modeHint: current.revision.modeHint + 1,
          nodeReference: current.revision.nodeReference + 1 } });
      return true;
    },
    // An exact current submission may not include a stale reference from a different repository.
    reconcileProject(owner: string, projectId: string | null, projectCreatedAt?: number) {
      const current = get(owner);
      const keep = (item: DraftAttachment) => item.source?.kind !== 'project-file' ||
        (item.source.projectId === projectId && (projectCreatedAt === undefined || item.source.projectCreatedAt === projectCreatedAt));
      const attachments = current.attachments.filter(keep);
      const retained = current.retained.map(item => {
        const attachments = item.attachments.filter(keep);
        return {...item, attachments, retry: attachments.length === item.attachments.length ? item.retry : undefined};
      });
      const changed = attachments.length !== current.attachments.length ||
        retained.some((item, i) => item.attachments.length !== current.retained[i]?.attachments.length);
      if (changed) publish(owner,{...current,attachments,retained,editRevision: current.editRevision + 1,retry:attachments.length === current.attachments.length ? current.retry : undefined});
      return changed;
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
  return items.slice();
}
