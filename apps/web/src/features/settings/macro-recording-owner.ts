import type { KeymapMacro } from '@orkeva/shared';
import type { CommandRecordingSession, RecordedCommandStep } from '../../subsystems/keybindings/commands';

/** Equality of saved command data, independent of object property ordering. */
export function macroFingerprint(macro: KeymapMacro | undefined): string | null {
  if (!macro) return null;
  return JSON.stringify(macro, (_key, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value);
}

type Recorder = {
  startRecording(): CommandRecordingSession | null;
  stopRecording(token: CommandRecordingSession): RecordedCommandStep[] | null;
  cancelRecording(token: CommandRecordingSession): boolean;
};
type Notice = '' | 'empty' | 'cancelled' | 'saved' | 'earlier-saved' | 'failed' | 'lost';
export interface MacroRecordingDraft {
  readonly visit: symbol;
  readonly target: string; // selected saved macro; empty = new
  readonly identity: string; // stable draft ID even before its first successful save
  readonly baseline: string | null;
  readonly name: string;
  readonly steps: string;
  readonly startedSteps: string;
  readonly preserveSteps: boolean;
  readonly recorder: CommandRecordingSession | null;
  readonly recorded: string | null;
  readonly revision: number;
  readonly saving: boolean;
  readonly notice: Notice;
}
type Ticket = Readonly<{ visit: symbol; revision: number; macro: KeymapMacro; baseline: string | null }>;

export function recordingConfigMatches(draft: MacroRecordingDraft, macros: readonly KeymapMacro[]) {
  return (!draft.target || draft.baseline !== null) && macroFingerprint(macros.find(macro => macro.id === draft.identity)) === draft.baseline;
}

/** The recording itself is application-scoped; its target and draft must have
 * that same lifetime, not the lifetime of one Settings dialog. Ordinary
 * unsaved macro editing still uses its existing local save owner. */
export function createMacroRecordingOwner(recorder: Recorder, newId: () => string) {
  let draft: MacroRecordingDraft | null = null;
  let pending: Ticket | null = null;
  const listeners = new Set<() => void>();
  function publish(value: MacroRecordingDraft | null) {
    draft = value;
    for (const listener of listeners) listener();
  }
  function current(visit: symbol) { return draft?.visit === visit ? draft : null; }
  return {
    snapshot: () => draft,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start(input: { target: string; name: string; steps: string; baseline: string | null; preserveSteps: boolean }, previous?: symbol) {
      if (draft && (draft.visit !== previous || draft.recorder || draft.saving || draft.recorded !== null)) return false;
      const token = recorder.startRecording();
      if (!token) return false;
      const identity = draft?.identity ?? (input.target || newId());
      publish({ ...input, identity, visit: Symbol('macro-recording-draft'), startedSteps: input.steps,
        recorder: token, recorded: null, revision: 0, saving: false, notice: '' });
      return true;
    },
    edit(visit: symbol, field: 'name' | 'steps', value: string) {
      const active = current(visit);
      if (active) publish({ ...active, [field]: value, revision: active.revision + 1, notice: '' });
    },
    stop(visit: symbol) {
      const active = current(visit);
      if (!active?.recorder) return;
      const steps = recorder.stopRecording(active.recorder);
      if (!steps?.length) {
        publish({ ...active, recorder: null, notice: steps ? 'empty' : 'lost' });
        return;
      }
      const captured = JSON.stringify(steps, null, 2);
      // Editing step text during a recording is allowed. A genuinely changed
      // manual draft and the recorded result are both retained for a decision.
      const manual = active.preserveSteps || active.steps !== active.startedSteps;
      publish({ ...active, recorder: null, steps: manual ? active.steps : captured,
        recorded: manual ? captured : null, revision: active.revision + 1, notice: '' });
    },
    cancel(visit: symbol) {
      const active = current(visit);
      if (!active?.recorder) return;
      recorder.cancelRecording(active.recorder);
      publish({ ...active, recorder: null, notice: 'cancelled' });
    },
    decide(visit: symbol, useRecording: boolean) {
      const active = current(visit);
      if (!active || active.recorded === null || active.saving) return;
      publish({ ...active, steps: useRecording ? active.recorded : active.steps,
        recorded: null, revision: active.revision + 1, notice: '' });
    },
    discard(visit: symbol) {
      const active = current(visit);
      if (!active || active.recorder || active.saving) return false;
      publish(null); return true;
    },
    saveAsNew(visit: symbol) {
      const active = current(visit);
      if (!active || active.recorder || active.saving) return;
      publish({ ...active, target: '', identity: newId(), baseline: null,
        revision: active.revision + 1, notice: '' });
    },
    reserveSave(expected: MacroRecordingDraft, macro: KeymapMacro, macros: readonly KeymapMacro[]) {
      const active = draft;
      if (active !== expected || active.recorder || active.saving || active.recorded !== null ||
          macro.id !== active.identity || !recordingConfigMatches(active, macros)) return null;
      const ticket: Ticket = { visit: active.visit, macro, revision: active.revision, baseline: active.baseline };
      pending = ticket;
      publish({ ...active, saving: true, notice: '' });
      return ticket;
    },
    finishSave(ticket: Ticket, accepted: boolean) {
      const active = current(ticket.visit);
      if (!active || pending !== ticket) return;
      pending = null;
      if (!accepted) {
        publish({ ...active, saving: false, notice: 'failed' });
        return;
      }
      const edited = active.revision !== ticket.revision;
      publish({ ...active, target: ticket.macro.id, baseline: macroFingerprint(ticket.macro), saving: false,
        name: edited ? active.name : ticket.macro.name,
        steps: edited ? active.steps : JSON.stringify(ticket.macro.steps, null, 2),
        notice: edited ? 'earlier-saved' : 'saved' });
    },
  };
}
