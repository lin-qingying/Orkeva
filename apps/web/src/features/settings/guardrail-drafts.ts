import { createAcknowledgedFieldDraft, integerFieldDraft, type AcknowledgedFieldDraft } from '../../components/ui/acknowledged-field-draft';
import { useSettingsStore } from '../../stores/settingsStore';

type Listener = () => void;
function observable<T>(initial: T) {
  let value = initial;
  const listeners = new Set<Listener>();
  return {
    snapshot: () => value,
    subscribe(listener: Listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set(next: T) { value = next; for (const listener of [...listeners]) listener(); },
  };
}

type Operation = Readonly<{ kind: 'add' | 'remove'; pattern: string; revision: number }>;
type PatternDraftState = Readonly<{ text: string; revision: number; pending: Operation | null; failed: Operation | null }>;

/** Retain authored text independently from the in-flight whole-list intent;
 * use confirmed list membership, never a rejected optimistic settings delta. */
export function createPatternDraftOwner({
  readAuthority, save,
}: {
  readAuthority: () => readonly string[];
  save: (next: string[]) => Promise<boolean>;
}) {
  const view = observable<PatternDraftState>({ text: '', revision: 0, pending: null, failed: null });
  const change = (text: string) => {
    const state = view.snapshot();
    if (text !== state.text) view.set({ ...state, revision: state.revision + 1, text });
  };
  async function execute(operation: Operation, retry = false) {
    const state = view.snapshot();
    if (state.pending || (state.failed && !retry) || (retry && state.failed !== operation)) return false;
    const current = readAuthority();
    const next = operation.kind === 'add'
      ? current.includes(operation.pattern) ? current : [...current, operation.pattern]
      : current.includes(operation.pattern) ? current.filter(pattern => pattern !== operation.pattern) : current;
    if (next === current && !retry) return false;
    view.set({ ...state, pending: operation, failed: null });
    let accepted = next === current;
    if (!accepted) {
      try { accepted = await save([...next]); } catch { /* Scoped feedback must not echo transport error text. */ }
    }
    const latest = view.snapshot();
    if (latest.pending !== operation) return false;
    const ownsDraft = operation.kind === 'add' && latest.revision === operation.revision;
    view.set({
      ...latest, pending: null, failed: accepted ? null : operation,
      ...(accepted && ownsDraft && { text: '', revision: latest.revision + 1 }),
    });
    return accepted;
  }
  const add = () => {
    const state = view.snapshot(), pattern = state.text.trim();
    return pattern ? execute({ kind: 'add', pattern, revision: state.revision }) : Promise.resolve(false);
  };
  const remove = (pattern: string) => execute({ kind: 'remove', pattern, revision: view.snapshot().revision });
  const retry = () => {
    const failed = view.snapshot().failed;
    return failed ? execute(failed, true) : Promise.resolve(false);
  };
  const discardFailure = () => {
    const state = view.snapshot();
    if (state.failed && !state.pending) view.set({ ...state, failed: null });
  };
  return { snapshot: view.snapshot, subscribe: view.subscribe, change, add, remove, retry, discardFailure };
}

const readGuardrails = () => useSettingsStore.getState().confirmedGuardrails ?? useSettingsStore.getState().settings?.guardrails;
export const roundsRules = { min: 1, max: 6 };
const roundsView = observable<AcknowledgedFieldDraft | null>(null);
const roundsController = createAcknowledgedFieldDraft({
  ...integerFieldDraft(roundsRules.min, roundsRules.max),
  readAuthority: () => readGuardrails()?.maxAutoFixRounds ?? 3,
  save: value => useSettingsStore.getState().patchSettings({ guardrails: { maxAutoFixRounds: value } }),
  onDraft: roundsView.set,
});

// These settings drafts belong to the settings session, not one ephemeral
// section mount. A different tab or its later acknowledgements cannot reset them.
export const guardrailRounds = { subscribe: roundsView.subscribe, snapshot: roundsView.snapshot, ...roundsController };
export const protectedPatterns = createPatternDraftOwner({
  readAuthority: () => readGuardrails()?.blockedCommandPatterns ?? [],
  save: patterns => useSettingsStore.getState().patchSettings({ guardrails: { blockedCommandPatterns: patterns } }),
});
