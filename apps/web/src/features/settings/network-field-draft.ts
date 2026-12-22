export type NetworkFieldDraft =
  | { phase: 'editing' | 'failed'; text: string }
  | { phase: 'saving'; text: string; attempt: number };

type Format<T> = {
  parse: (draft: string, authority: T) => T;
  format: (value: T) => string;
};

export const textNetworkField: Format<string> = {
  parse: text => text.trim(),
  format: text => text,
};

export function integerNetworkField(min: number, max: number): Format<number> {
  return {
    parse: (draft, authority) => {
      const n = Number(draft);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : authority;
    },
    format: String,
  };
}

/** A local draft follows store authority only while unowned. An optimistic store update is not an acknowledgement. */
export function createNetworkFieldDraft<T>({
  readAuthority, save, onDraft, parse, format,
}: Format<T> & {
  readAuthority: () => T;
  save: (value: T) => Promise<boolean>;
  onDraft: (draft: NetworkFieldDraft | null) => void;
}) {
  let draft: NetworkFieldDraft | null = null;
  let pending: { attempt: number; value: T } | null = null;
  let nextAttempt = 0;
  // While another PATCH is queued, the global store can still expose a
  // rejected optimistic value. Don't mistake it for saved authority.
  let rejected: { value: T } | null = null;

  const set = (next: NetworkFieldDraft | null) => {
    draft = next;
    onDraft(next);
  };

  const change = (text: string) => set({ phase: 'editing', text });

  async function commit(trigger: 'blur' | 'explicit' = 'blur') {
    if (!draft || (draft.phase === 'failed' && trigger === 'blur')) return;
    const authority = readAuthority();
    const value = parse(draft.text, authority);
    const text = format(value);
    if (pending && Object.is(pending.value, value)) {
      // A later deliberate commit of the same value can own the already-running write.
      if (draft.phase !== 'saving') set({ phase: 'saving', text, attempt: pending.attempt });
      return;
    }
    if (!pending && Object.is(authority, value) && draft.phase !== 'failed' &&
        !(rejected && Object.is(rejected.value, value))) {
      set(null);
      return;
    }
    const attempt = ++nextAttempt;
    pending = { attempt, value };
    set({ phase: 'saving', text, attempt });
    let accepted = false;
    try {
      accepted = await save(value);
    } catch {
      // Never expose a raw URL, hostname or credential from a transport error.
    }
    if (pending?.attempt === attempt) {
      pending = null;
      rejected = accepted ? null : { value };
    }
    if (draft?.phase !== 'saving' || draft.attempt !== attempt) return;
    set(accepted ? null : { phase: 'failed', text });
  }

  const readEffectiveValue = () => {
    const authority = readAuthority();
    return draft ? parse(draft.text, authority) : authority;
  };

  return { change, commit, readEffectiveValue };
}
