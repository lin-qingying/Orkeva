import { parseIntegerDraft } from './numeric-draft';

export type AcknowledgedFieldDraft =
  | { phase: 'editing' | 'failed'; text: string; badInput?: true }
  | { phase: 'saving'; text: string; attempt: number };

export type Format<T> = {
  parse: (draft: string, badInput?: boolean) => T | undefined;
  format: (value: T) => string;
};

export const textFieldDraft: Format<string> = {
  parse: text => text.trim(),
  format: text => text,
};

export function integerFieldDraft(min: number, max: number): Format<number> {
  return {
    parse: (text, badInput = false) => {
      const parsed = parseIntegerDraft({ text, badInput }, { min, max });
      return parsed.valid ? parsed.value : undefined;
    },
    format: String,
  };
}

/** A local draft follows store authority only while unowned. An optimistic store update is not an acknowledgement. */
export function createAcknowledgedFieldDraft<T>({
  readAuthority, save, onDraft, parse, format,
}: Format<T> & {
  readAuthority: () => T;
  save: (value: T) => Promise<boolean>;
  onDraft: (draft: AcknowledgedFieldDraft | null) => void;
}) {
  let draft: AcknowledgedFieldDraft | null = null;
  let pending: { attempt: number; value: T; result: Promise<boolean> } | null = null;
  let nextAttempt = 0;
  // While another PATCH is queued, the global store can still expose a
  // rejected optimistic value. Don't mistake it for saved authority.
  let rejected: { value: T } | null = null;

  const set = (next: AcknowledgedFieldDraft | null) => {
    draft = next;
    onDraft(next);
  };

  const change = (text: string, badInput = false) => set({ phase: 'editing', text, ...(badInput ? { badInput: true } : {}) });
  const parseDraft = (draft: AcknowledgedFieldDraft) => parse(draft.text, 'badInput' in draft && draft.badInput);
  const isValid = () => !draft || parseDraft(draft) !== undefined;

  async function commit(trigger: 'blur' | 'explicit' = 'blur', waitForPending = false) {
    if (!draft) return true;
    if (draft.phase === 'failed' && trigger === 'blur') return false;
    const authority = readAuthority();
    const value = parseDraft(draft);
    if (value === undefined) return false;
    const text = format(value);
    if (pending && Object.is(pending.value, value)) {
      // A later deliberate commit of the same value can own the already-running write.
      if (draft.phase !== 'saving') set({ phase: 'saving', text, attempt: pending.attempt });
      return waitForPending ? pending.result : true;
    }
    if (!pending && Object.is(authority, value) && draft.phase !== 'failed' &&
        !(rejected && Object.is(rejected.value, value))) {
      set(null);
      return true;
    }
    const attempt = ++nextAttempt;
    // Explicit dependents (e.g. Run) join the exact pending write instead of
    // treating the prior blur as a completed acknowledgement.
    let resolve!: (accepted: boolean) => void;
    const result = new Promise<boolean>(done => { resolve = done; });
    pending = { attempt, value, result };
    set({ phase: 'saving', text, attempt });
    void (async () => {
      let accepted = false;
      try { accepted = await save(value); } catch {
        // Never expose a raw URL, hostname or credential from a transport error.
      }
      if (pending?.attempt === attempt) {
        pending = null;
        rejected = accepted ? null : { value };
      }
      if (draft?.phase !== 'saving' || draft.attempt !== attempt) { resolve(false); return; }
      set(accepted ? null : { phase: 'failed', text });
      resolve(accepted);
    })();
    return result;
  }

  const readEffectiveValue = () => {
    const authority = readAuthority();
    return draft ? parseDraft(draft) ?? authority : authority;
  };

  const cancel = () => set(null);
  return { change, commit, commitAndWait: (trigger: 'blur' | 'explicit' = 'explicit') => commit(trigger, true), cancel, readEffectiveValue, isValid };
}
