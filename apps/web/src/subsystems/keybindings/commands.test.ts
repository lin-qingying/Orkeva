import { describe, expect, it, vi } from 'vitest';
import { CommandRegistry } from './commands';
import type { CommandUndoAction } from './commands';

describe('CommandRegistry', () => {
  it('rejects duplicate IDs, checks current eligibility, and disposes without removing its replacement', async () => {
    const registry = new CommandRegistry<{ enabled: boolean }>();
    const changed = vi.fn();
    registry.subscribe(changed);
    const run = vi.fn(() => 42);
    const dispose = registry.register({
      id: 'sample', title: 'Sample', isEnabled: (context) => context.enabled, execute: run,
    });
    expect(() => registry.register({ id: 'sample', title: 'Duplicate', execute: run })).toThrow('Duplicate');
    await expect(registry.dispatch('sample', { enabled: false })).resolves.toEqual({ status: 'disabled' });
    expect(run).not.toHaveBeenCalled();
    await expect(registry.dispatch('sample', { enabled: true })).resolves.toEqual({ status: 'completed', value: 42 });
    dispose();
    await expect(registry.dispatch('sample', { enabled: true })).resolves.toEqual({ status: 'missing' });
    registry.register({ id: 'sample', title: 'Replacement', execute: () => 43 });
    dispose();
    expect(registry.get('sample')?.title).toBe('Replacement');
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('accepts a currently available invocation synchronously before execution', async () => {
    const registry = new CommandRegistry<{ enabled: boolean }>();
    const calls: string[] = [];
    const ui = { enabled: true };
    const options = { args: 'permitted', onAccepted: () => calls.push('accept') };
    const remove = registry.register({
      id: 'sample', title: 'Sample',
      isEnabled: (context, args) => context.enabled && args === 'permitted',
      execute: () => { calls.push('execute'); throw new Error('execution failed'); },
    });

    expect(registry.isEnabled('sample', ui, options.args)).toBe(true);
    ui.enabled = false; // The visible result can become stale before user activation.
    await expect(registry.dispatch('sample', ui, options)).resolves.toEqual({ status: 'disabled' });
    ui.enabled = true;
    await expect(registry.dispatch('sample', ui, { ...options, args: 'different' })).resolves.toEqual({ status: 'disabled' });
    await expect(registry.dispatch('sample', ui, { ...options, signal: AbortSignal.abort() })).resolves.toEqual({ status: 'cancelled' });
    expect(calls).toEqual([]);

    const accepted = registry.dispatch('sample', ui, options);
    expect(calls).toEqual(['accept', 'execute']);
    await expect(accepted).resolves.toMatchObject({ status: 'failed', error: new Error('execution failed') });
    remove();
    await expect(registry.dispatch('sample', ui, options)).resolves.toEqual({ status: 'missing' });
    expect(calls).toEqual(['accept', 'execute']);
  });

  it('removes all of an owner before aborting its running work', async () => {
    const registry = new CommandRegistry();
    const plugin = Symbol();
    const aborted = vi.fn();
    registry.register({ id: 'other', title: 'Other', execute: () => {} }, plugin);
    registry.register({
      id: 'running', title: 'Running', execute: (_context, _args, signal) => new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => {
          aborted(registry.get('other'));
          resolve();
        }, { once: true });
      }),
    }, plugin);
    const pending = registry.dispatch('running', {});
    expect(registry.removeOwner(plugin)).toBe(2);
    expect(aborted).toHaveBeenCalledWith(undefined);
    await expect(pending).resolves.toEqual({ status: 'cancelled' });
    expect(registry.list()).toEqual([]);
  });

  it('runs async macro steps in order, reevaluates conditions, and only adds declared undo actions', async () => {
    const registry = new CommandRegistry<{ selected: boolean }>();
    const calls: string[] = [];
    let selected = false;
    let unblock: () => void = () => {};
    const group: CommandUndoAction[] = [];
    const close = vi.fn();
    registry.register({
      id: 'select', title: 'Select', execute: async () => {
        calls.push('select');
        await new Promise<void>((resolve) => { unblock = resolve; });
        selected = true;
      }, undo: () => { calls.push('undo'); },
    });
    registry.register({ id: 'save', title: 'Save', execute: () => { calls.push('save'); } });
    registry.register({ id: 'fail', title: 'Fail', execute: () => { throw new Error('failed'); } });
    const pending = registry.dispatchMacro([
      { id: 'save', when: 'selected' }, { id: 'select' },
      { id: 'save', when: 'selected' }, { id: 'fail' }, { id: 'save' },
    ], { selected }, {
      getContext: () => ({ selected }),
      testWhen: (_when, context) => context.selected,
      undo: { begin: () => ({ add: (action) => group.push(action), close }) },
    });
    expect(calls).toEqual(['select']);
    unblock();
    await expect(pending).resolves.toMatchObject({ status: 'failed', completed: 2, failedStep: 3 });
    expect(calls).toEqual(['select', 'save']);
    expect(close).toHaveBeenCalledWith('failed');
    expect(group).toHaveLength(1);
    await group[0]!();
    expect(calls).toEqual(['select', 'save', 'undo']);
  });

  it('requires the exact recorder session to stop or cancel and will not replace an active recording', async () => {
    const registry = new CommandRegistry();
    registry.register({ id: 'safe', title: 'Safe', recordable: true, execute: () => undefined });
    const first = registry.startRecording()!;
    expect(registry.startRecording()).toBeNull();
    expect(registry.stopRecording(Symbol())).toBeNull();
    expect(registry.cancelRecording(Symbol())).toBe(false);
    expect(registry.isRecording(first)).toBe(true);
    await registry.dispatch('safe', {});
    expect(registry.cancelRecording(first)).toBe(true);
    const second = registry.startRecording()!;
    expect(second).not.toBe(first);
    expect(registry.stopRecording(first)).toBeNull();
    expect(registry.stopRecording(second)).toEqual([]);
  });

  it('honors cancellation and never records unapproved commands or raw args', async () => {
    const registry = new CommandRegistry();
    const run = vi.fn();
    registry.register({ id: 'private', title: 'Private', execute: run });
    registry.register({ id: 'public', title: 'Public', recordable: true, execute: run });
    registry.register({
      id: 'choice', title: 'Choice', execute: run,
      recordable: (args) => ({ choice: (args as { choice: string }).choice }),
    });
    const recording = registry.startRecording()!;
    const args = { choice: 'layout', sensitive: 'ignored' };
    for (const id of ['private', 'public', 'choice']) await registry.dispatch(id, {}, { args });
    await registry.dispatchMacro([{ id: 'public' }], {});
    expect(registry.stopRecording(recording)).toEqual([{ id: 'public' }, { id: 'choice', args: { choice: 'layout' } }]);

    const controller = new AbortController();
    registry.register({ id: 'cancel', title: 'Cancel', execute: () => controller.abort() });
    await expect(registry.dispatchMacro([{ id: 'cancel' }, { id: 'public' }], {}, { signal: controller.signal }))
      .resolves.toMatchObject({ status: 'cancelled', completed: 0 });
    expect(run).toHaveBeenCalledTimes(4);
  });
});
