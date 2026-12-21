import { describe, expect, it, vi } from 'vitest';
import { createProjectRegistrationStore } from './projectRegistrationStore';

describe('picker-first project registration', () => {
  it('shows one picker first, and a prefilled (not yet submitted) registration only on selection', () => {
    const store = createProjectRegistrationStore();
    const onCreated = vi.fn();
    expect(store.getState().start({ scope: { owner: Symbol(), onCreated } })).toBe(true);
    const request = store.getState().request!;
    expect(request.state).toBe('picking');
    expect(store.getState().start()).toBe(false);
    const path = '/tmp/项目/Unicode e\u0301 ';
    store.getState().selectDirectory(request.id, path);
    expect(store.getState().request).toMatchObject({ state: 'ready', path });
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('does not reopen a dismissed picker or replace a different request with a stale result', () => {
    const store = createProjectRegistrationStore();
    store.getState().start();
    const before = store.getState().request!.id;
    store.getState().dismiss(before);
    store.getState().selectDirectory(before, '/old');
    expect(store.getState().request).toBeNull();
    store.getState().start();
    store.getState().dismiss(before);
    store.getState().selectDirectory(before, '/old');
    expect(store.getState().request).toMatchObject({ state: 'picking' });
  });

  it('clears a picker only for its own composer on disposal', () => {
    const store = createProjectRegistrationStore();
    const owner = Symbol('composer');
    store.getState().start({ scope: { owner, onCreated: vi.fn() } });
    store.getState().dismissScope(Symbol('other'));
    expect(store.getState().request).not.toBeNull();
    store.getState().dismissScope(owner);
    expect(store.getState().request).toBeNull();
  });
});
