import { describe, expect, it, vi } from 'vitest';
import type { WorkspaceFolderSelection } from '../services/api-client';
import { createProjectRegistrationStore } from './projectRegistrationStore';

function deferredSelection() {
  let finish!: (selection: WorkspaceFolderSelection) => void;
  const select = vi.fn(() => new Promise<WorkspaceFolderSelection>(resolve => { finish = resolve; }));
  return { select, finish: (result: WorkspaceFolderSelection) => finish(result) };
}

const afterPicker = () => new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(resolve)));

describe('picker-first project registration', () => {
  it('starts exactly one picker immediately and only shows a registration-ready state after a selected folder', async () => {
    const picker = deferredSelection();
    const store = createProjectRegistrationStore(picker.select);
    const onCreated = vi.fn();
    expect(store.getState().start({ scope: { owner: Symbol(), onCreated } })).toBe(true);
    expect(picker.select).toHaveBeenCalledTimes(1);
    expect(store.getState().request).toMatchObject({ state: 'picking' });
    expect(store.getState().start()).toBe(false);
    expect(await store.getState().chooseFolder()).toEqual({ status: 'busy' });
    const path = 'C:\\项目\\Unicode e\u0301';
    picker.finish({ status: 'selected', path });
    await afterPicker();
    expect(store.getState().request).toMatchObject({ state: 'ready', initialPath: path, folderNote: null });
    expect(onCreated).not.toHaveBeenCalled();
  });

  it.each(['cancelled', 'busy'] as const)('does not show a registration form for %s', async (status) => {
    const store = createProjectRegistrationStore(async () => ({ status }));
    store.getState().start();
    await afterPicker();
    expect(store.getState().request).toBeNull();
  });

  it.each(['unavailable', 'error'] as const)('offers a blank manual form for %s', async (status) => {
    const store = createProjectRegistrationStore(async () => ({ status }));
    store.getState().start();
    await afterPicker();
    expect(store.getState().request).toMatchObject({ state: 'ready', initialPath: '', folderNote: status });
  });

  it('drops a late result on navigation or owner unmount without releasing the native lock early', async () => {
    const picker = deferredSelection();
    const store = createProjectRegistrationStore(picker.select);
    const owner = Symbol('composer');
    store.getState().start({ scope: { owner, onCreated: vi.fn() } });
    store.getState().dismissScope(Symbol('other'));
    expect(store.getState().request).not.toBeNull();
    store.getState().dismissScope(owner);
    expect(store.getState().request).toBeNull();
    expect(store.getState().start()).toBe(false);
    picker.finish({ status: 'selected', path: '/old' });
    await afterPicker();
    expect(store.getState().request).toBeNull();
    expect(store.getState().start()).toBe(true);
    expect(picker.select).toHaveBeenCalledTimes(2);
    picker.finish({ status: 'cancelled' });
    await afterPicker();
  });

  it('restores the chooser anchor only when cancellation did not leave focus on another control', async () => {
    const body = {};
    const other = {};
    const ownerDocument = { body, activeElement: other, defaultView: {
      requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 1; },
    } };
    const focus = vi.fn();
    const anchor = { isConnected: true, ownerDocument, focus } as unknown as HTMLElement;
    const store = createProjectRegistrationStore(async () => ({ status: 'cancelled' }));
    store.getState().start({ returnFocus: anchor });
    await afterPicker();
    expect(focus).not.toHaveBeenCalled();
    ownerDocument.activeElement = body;
    store.getState().start({ returnFocus: anchor });
    await afterPicker();
    expect(focus).toHaveBeenCalledOnce();
  });
});
