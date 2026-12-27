import { isKeymapJson, RUN_KEYMAP_MACRO_COMMAND_ID, type KeymapJson } from '@orkeva/shared';

type Awaitable<T> = T | Promise<T>;
export type CommandOwner = object | symbol | string;
export interface CommandDefinition<C> {
  id: string;
  title: string;
  category?: string;
  description?: string;
  isEnabled?(context: C, args?: unknown): boolean;
  execute(context: C, args: unknown, signal: AbortSignal): Awaitable<unknown>;
  /** True records only the ID; a function must explicitly select safe replay arguments. */
  recordable?: boolean | ((args: unknown) => KeymapJson | undefined);
  /** The host can collect this undo after successful execution; nothing is rolled back implicitly. */
  undo?(context: C, args: unknown, value: unknown): Awaitable<void>;
}

export interface CommandStep {
  id: string;
  args?: unknown;
  when?: string;
}
export type CommandRecordingSession = symbol;
export interface RecordedCommandStep {
  id: string;
  args?: KeymapJson;
}
export type CommandResult =
  | { status: 'completed'; value: unknown }
  | { status: 'missing' | 'disabled' | 'cancelled' }
  | { status: 'failed'; error: unknown };
export type CommandUndoAction = () => Awaitable<void>;
export interface CommandUndoGroup {
  add(action: CommandUndoAction): void;
  close(status: CommandResult['status']): Awaitable<void>;
}
export interface CommandUndoHost {
  begin(): CommandUndoGroup;
}
export interface CommandDispatchOptions {
  args?: unknown;
  signal?: AbortSignal;
  undo?: CommandUndoGroup;
  /** Runs synchronously after current availability/lifetime checks, before execution. */
  onAccepted?: () => void;
}
export interface CommandMacroOptions<C> {
  signal?: AbortSignal;
  undo?: CommandUndoHost;
  /** Re-read state after a step changes context; defaults to the supplied context. */
  getContext?(): C;
  testWhen?(expression: string, context: C): boolean;
}
export interface CommandMacroResult {
  status: CommandResult['status'];
  completed: number;
  failedStep?: number;
  result?: CommandResult;
}

interface Entry<C> {
  definition: CommandDefinition<C>;
  owner?: CommandOwner;
  lifetime: AbortController;
}
const MAX_MACRO_STEPS = 100;
const MAX_RECORDED_BYTES = 64 * 1024;

export class CommandRegistry<C = unknown> {
  private readonly entries = new Map<string, Entry<C>>();
  private readonly listeners = new Set<() => void>();
  private recording?: { session: CommandRecordingSession; steps: RecordedCommandStep[]; bytes: number };

  register(definition: CommandDefinition<C>, owner?: CommandOwner): () => void {
    if (!/^[A-Za-z0-9_.:/-]{1,128}$/.test(definition.id)) {
      throw new Error('Invalid command ID');
    }
    if (this.entries.has(definition.id)) throw new Error(`Duplicate command: ${definition.id}`);
    const entry = { definition: Object.freeze({ ...definition }), owner, lifetime: new AbortController() };
    this.entries.set(definition.id, entry);
    this.notify();
    return () => {
      if (!this.detach(entry)) return;
      entry.lifetime.abort();
      this.notify();
    };
  }

  removeOwner(owner: CommandOwner): number {
    const owned = [...this.entries.values()].filter((entry) => entry.owner === owner);
    // Remove all first; abort listeners cannot observe a half-disposed owner.
    for (const entry of owned) this.detach(entry);
    for (const entry of owned) entry.lifetime.abort();
    if (owned.length) this.notify();
    return owned.length;
  }

  get(id: string): Readonly<CommandDefinition<C>> | undefined {
    return this.entries.get(id)?.definition;
  }

  list(): readonly Readonly<CommandDefinition<C>>[] {
    return [...this.entries.values()].map((entry) => entry.definition);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isEnabled(id: string, context: C, args?: unknown): boolean {
    const entry = this.entries.get(id);
    try {
      return !!entry && (entry.definition.isEnabled?.(context, args) ?? true);
    } catch {
      return false;
    }
  }

  dispatch(id: string, context: C, options: CommandDispatchOptions = {}): Promise<CommandResult> {
    return this.execute(id, context, options, true);
  }

  async dispatchMacro(
    steps: readonly CommandStep[],
    context: C,
    options: CommandMacroOptions<C> = {},
  ): Promise<CommandMacroResult> {
    if (steps.length > MAX_MACRO_STEPS) {
      return { status: 'failed', completed: 0, result: { status: 'failed', error: new Error('Macro exceeds maximum steps') } };
    }
    if (steps.some((step) => step.id === RUN_KEYMAP_MACRO_COMMAND_ID ||
        (step.when !== undefined && !options.testWhen))) {
      return { status: 'failed', completed: 0, result: { status: 'failed', error: new Error('Unsupported macro step') } };
    }
    // Copy the plan before yielding so arrays edited while a macro runs cannot add steps.
    const plan = steps.map((step) => ({ ...step }));
    let group: CommandUndoGroup | undefined;
    let outcome: CommandMacroResult = { status: 'completed', completed: 0 };
    try {
      if (options.signal?.aborted) return { status: 'cancelled', completed: 0 };
      group = plan.length ? options.undo?.begin() : undefined;
      for (const [index, step] of plan.entries()) {
        if (options.signal?.aborted) {
          outcome = { status: 'cancelled', completed: outcome.completed, failedStep: index };
          break;
        }
        const currentContext = options.getContext ? options.getContext() : context;
        if (step.when !== undefined && !options.testWhen!(step.when, currentContext)) continue;
        const result = await this.execute(
          step.id,
          currentContext,
          { args: step.args, signal: options.signal, undo: group },
          false,
        );
        if (result.status !== 'completed') {
          outcome = { status: result.status, completed: outcome.completed, failedStep: index, result };
          break;
        }
        outcome.completed += 1;
      }
    } catch (error) {
      outcome = { status: 'failed', completed: outcome.completed, result: { status: 'failed', error } };
    }
    try {
      await group?.close(outcome.status);
    } catch (error) {
      if (outcome.status === 'completed') {
        outcome = { status: 'failed', completed: outcome.completed, result: { status: 'failed', error } };
      }
    }
    return outcome;
  }

  /** A recorder cannot be replaced by another opener. Its token follows
   * the exact recording through editor remounts and late command receipts. */
  startRecording(): CommandRecordingSession | null {
    if (this.recording) return null;
    const session = Symbol('command-recording');
    this.recording = { session, steps: [], bytes: 0 };
    return session;
  }

  isRecording(session?: CommandRecordingSession): boolean {
    return !!this.recording && (session === undefined || this.recording.session === session);
  }

  stopRecording(session: CommandRecordingSession): RecordedCommandStep[] | null {
    if (this.recording?.session !== session) return null;
    const steps = this.recording.steps;
    this.recording = undefined;
    return steps;
  }

  cancelRecording(session: CommandRecordingSession): boolean {
    if (this.recording?.session !== session) return false;
    this.recording = undefined;
    return true;
  }

  private async execute(
    id: string,
    context: C,
    options: CommandDispatchOptions,
    record: boolean,
  ): Promise<CommandResult> {
    if (options.signal?.aborted) return { status: 'cancelled' };
    const entry = this.entries.get(id);
    if (!entry) return { status: 'missing' };
    if (!this.isEnabled(id, context, options.args)) return { status: 'disabled' };
    if (this.entries.get(id) !== entry) return { status: 'cancelled' };

    const { definition, lifetime } = entry;
    const dispatch = new AbortController();
    const signals = [lifetime.signal, options.signal];
    const abort = () => dispatch.abort();
    for (const signal of signals) {
      if (signal?.aborted) abort();
      else signal?.addEventListener('abort', abort, { once: true });
    }
    const recording = record ? this.recording : undefined;
    try {
      if (dispatch.signal.aborted) return { status: 'cancelled' };
      options.onAccepted?.();
      if (dispatch.signal.aborted) return { status: 'cancelled' };
      const value = await definition.execute(context, options.args, dispatch.signal);
      // A command that completed despite a late external cancellation can still
      // supply undo for its side effects. An unloaded plugin cannot supply undo.
      if (definition.undo && !lifetime.signal.aborted) {
        options.undo?.add(() => {
          if (!lifetime.signal.aborted) return definition.undo!(context, options.args, value);
        });
      }
      if (dispatch.signal.aborted) return { status: 'cancelled' };
      if (recording && recording === this.recording) this.record(entry, options.args, recording);
      return { status: 'completed', value };
    } catch (error) {
      return dispatch.signal.aborted ? { status: 'cancelled' } : { status: 'failed', error };
    } finally {
      for (const signal of signals) signal?.removeEventListener('abort', abort);
    }
  }

  private record(entry: Entry<C>, args: unknown, recording: NonNullable<CommandRegistry<C>['recording']>): void {
    const { definition } = entry;
    if (!definition.recordable || recording.steps.length >= MAX_MACRO_STEPS) return;
    try {
      const safeArgs = typeof definition.recordable === 'function' ? definition.recordable(args) : undefined;
      if (safeArgs !== undefined && !isKeymapJson(safeArgs)) return;
      const encoded = JSON.stringify(safeArgs === undefined
        ? { id: definition.id } : { id: definition.id, args: safeArgs });
      const bytes = new TextEncoder().encode(encoded).length;
      if (recording.bytes + bytes > MAX_RECORDED_BYTES) return;
      recording.steps.push(JSON.parse(encoded) as RecordedCommandStep);
      recording.bytes += bytes;
    } catch {
      // An optional recorder must not turn a successful command into a failure.
    }
  }

  private detach(entry: Entry<C>): boolean {
    const { id } = entry.definition;
    if (this.entries.get(id) !== entry) return false;
    return this.entries.delete(id);
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try { listener(); } catch { /* Listener failures don't invalidate the registry. */ }
    }
  }
}
