import { afterEach, describe, expect, it, vi } from 'vitest';
import { canGrantBrowserDirectory, createGrantedDirectorySource, requestBrowserDirectory } from './browser-directory-source';

type MockEntry = FileSystemDirectoryHandle | FileSystemFileHandle;
function file(name: string) {
  const data = new File(['content'], name);
  return { kind: 'file', name, getFile: vi.fn(async () => data), data } as const;
}
function dir(name: string, items: readonly { kind: 'file' | 'directory'; name: string }[]) {
  const get = (segment: string, kind: MockEntry['kind'], options?: { create?: boolean }) => {
    expect(options).toEqual({ create: false });
    const hit = items.find(entry => entry.name === segment);
    if (!hit) throw new DOMException('missing', 'NotFoundError');
    if (hit.kind !== kind) throw new DOMException('bad kind', 'TypeMismatchError');
    return hit;
  };
  return {
    kind: 'directory', name,
    entries: async function* () { for (const item of items) yield [item.name, item]; },
    getDirectoryHandle: vi.fn(async (segment, opts) => get(segment, 'directory', opts)),
    getFileHandle: vi.fn(async (segment, opts) => get(segment, 'file', opts)),
  } as const;
}
const asDirectory = (value: unknown) => value as FileSystemDirectoryHandle;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('browser-granted directory source', () => {
  it('invokes a read-only grant synchronously and handles absence, cancellation, and denial', async () => {
    vi.stubGlobal('window', {});
    expect(canGrantBrowserDirectory()).toBe(false);
    await expect(requestBrowserDirectory()).resolves.toEqual({ status: 'unsupported' });
    const root = dir('Selected folder', []);
    const pick = vi.fn()
      .mockResolvedValueOnce(root)
      .mockRejectedValueOnce(new DOMException('cancel', 'AbortError'))
      .mockImplementationOnce(() => { throw new DOMException('blocked', 'SecurityError'); })
      .mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    vi.stubGlobal('window', { isSecureContext: true, showDirectoryPicker: pick });
    expect(canGrantBrowserDirectory()).toBe(true);
    const pending = requestBrowserDirectory();
    expect(pick).toHaveBeenCalledExactlyOnceWith({ mode: 'read' });
    await expect(pending).resolves.toEqual({ status: 'selected', handle: root });
    await expect(requestBrowserDirectory()).resolves.toEqual({ status: 'cancelled' });
    await expect(requestBrowserDirectory()).resolves.toEqual({ status: 'unsupported' });
    await expect(requestBrowserDirectory()).resolves.toEqual({ status: 'error' });
  });

  it('drops a late browser grant after its session is aborted', async () => {
    let finish!: (value: unknown) => void;
    const pick = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    vi.stubGlobal('window', { isSecureContext: true, showDirectoryPicker: pick });
    const controller = new AbortController();
    const result = requestBrowserDirectory(controller.signal);
    controller.abort();
    await expect(result).resolves.toEqual({ status: 'cancelled' });
    finish(dir('Stale grant', []));
    await expect(result).resolves.toEqual({ status: 'cancelled' });
  });

  it('lists virtual directory metadata and reads files only after an explicit confirmed selection', async () => {
    const good = file('中文.TXT');
    const hidden = file('.draft.TXT');
    const rejected = file('image.png');
    const nested = dir('Notes', [good, hidden, rejected]);
    const source = createGrantedDirectorySource(asDirectory(dir('Granted workspace', [nested])), { extensions: ['TXT'] });

    await expect(source.request({ action: 'browse', mode: 'file', path: '/Notes' })).resolves.toEqual({
      status: 'listing', path: '/Notes', parentPath: '/',
      breadcrumbs: [{ name: 'Granted workspace', path: '/' }, { name: 'Notes', path: '/Notes' }],
      locations: [{ kind: 'root', path: '/', name: 'Granted workspace' }],
      entries: [{ name: good.name, path: '/Notes/' + good.name, hidden: false, kind: 'file' }],
      nextOffset: null, truncated: false,
    });
    expect(good.getFile).not.toHaveBeenCalled();
    expect(hidden.getFile).not.toHaveBeenCalled();
    const target = '/Notes/' + good.name;
    await expect(source.getSelectedFile(target)).rejects.toThrow('not-selectable');
    await expect(source.request({ action: 'select', mode: 'file', path: '/Notes/image.png' }))
      .resolves.toEqual({ status: 'error', reason: 'not-selectable' });
    await expect(source.request({ action: 'select', mode: 'file', path: target }))
      .resolves.toEqual({ status: 'selected', kind: 'file', path: target, relativePath: 'Notes/' + good.name });
    expect(good.getFile).not.toHaveBeenCalled();
    await expect(source.getSelectedFile(target)).resolves.toBe(good.data);
    await expect(source.getSelectedFile(target)).rejects.toThrow('not-selectable');
    expect(good.getFile).toHaveBeenCalledOnce();
    expect(nested.getFileHandle).toHaveBeenCalledExactlyOnceWith(good.name, { create: false });

    const showHidden = await source.request({ action: 'browse', mode: 'file', path: '/Notes', showHidden: true });
    expect(showHidden).toMatchObject({ entries: expect.arrayContaining([{ name: hidden.name, path: '/Notes/' + hidden.name, hidden: true, kind: 'file' }]) });
  });

  it('rejects traversal, malformed and project paths without consulting the capability', async () => {
    const root = dir('Granted', []);
    const source = createGrantedDirectorySource(asDirectory(root));
    for (const path of ['/../outside', '//drive', 'C:\\root', '/d/./x', '/d/item\\else']) {
      await expect(source.request({ action: 'browse', mode: 'file', path }))
        .resolves.toEqual({ status: 'error', reason: 'invalid-path' });
    }
    await expect(source.request({ action: 'browse', mode: 'file', projectId: 'not-a-native-path' }))
      .resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
    expect(root.getDirectoryHandle).not.toHaveBeenCalled();
    expect(root.getFileHandle).not.toHaveBeenCalled();
    root.getDirectoryHandle.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    await expect(source.request({ action: 'browse', mode: 'file', path: '/restricted' }))
      .resolves.toEqual({ status: 'error', reason: 'permission' });
  });

  it('sorts after search, caps lazy iteration, and returns pages of at most 100 rows', async () => {
    let steps = 0;
    const root = { ...dir('Permitted', []), entries: async function* () {
      for (let i = 1; i <= 20_000; i++) {
        steps++;
        const name = 'Detail ' + i;
        yield [name, { kind: 'file', name }];
      }
    } };
    const source = createGrantedDirectorySource(asDirectory(root));
    const first = await source.request({ action: 'browse', mode: 'file', sort: 'name-desc', query: 'detail' });
    expect(first).toMatchObject({ status: 'listing', truncated: true, nextOffset: 100 });
    if (first.status !== 'listing') return;
    expect(first.entries).toHaveLength(100);
    expect(first.entries[0]?.name).toBe('Detail 10000');
    expect(steps).toBe(10_001);
    const next = await source.request({ action: 'browse', mode: 'file', sort: 'name-desc', offset: 100 });
    expect(next).toMatchObject({ status: 'listing', nextOffset: 200, entries: expect.arrayContaining([{ name: 'Detail 9900', path: '/Detail 9900', hidden: false, kind: 'file' }]) });
    expect(steps).toBe(10_001);
  });

  it('shares one large metadata scan across search, pages and sort until refresh or expiry', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const items = Array.from({ length: 1_200 }, (_, index) => file('item-' + (index + 1) + '.txt'));
    const root = dir('Granted', items);
    const entries = vi.fn(root.entries);
    const source = createGrantedDirectorySource(asDirectory({ ...root, entries }));
    const browse = { action: 'browse', mode: 'file' } as const;
    const first = source.request(browse);
    const search = source.request({ ...browse, query: 'item-1200', sort: 'name-desc' });
    const page = source.request({ ...browse, offset: 100 });
    await expect(first).resolves.toMatchObject({ status: 'listing', nextOffset: 100 });
    await expect(search).resolves.toMatchObject({ status: 'listing', entries: [{ name: 'item-1200.txt' }] });
    await expect(page).resolves.toMatchObject({ status: 'listing', nextOffset: 200 });
    expect(entries).toHaveBeenCalledOnce();

    const added = file('latest.txt');
    items.push(added);
    await expect(source.request({ ...browse, query: 'latest' })).resolves.toMatchObject({ status: 'listing', entries: [] });
    // Selection always reopens the exact entry; metadata can predate the new file.
    await expect(source.request({ action: 'select', mode: 'file', path: '/latest.txt' }))
      .resolves.toMatchObject({ status: 'selected', relativePath: 'latest.txt' });
    expect(root.getFileHandle).toHaveBeenCalledExactlyOnceWith('latest.txt', { create: false });
    await expect(source.request({ ...browse, query: 'latest', refresh: true }))
      .resolves.toMatchObject({ status: 'listing', entries: [{ name: 'latest.txt' }] });
    expect(entries).toHaveBeenCalledTimes(2);
    expect(added.getFile).not.toHaveBeenCalled();

    now.mockReturnValue(6_001);
    await source.request({ ...browse, offset: 100 });
    expect(entries).toHaveBeenCalledTimes(3);
  });

  it('drops an aborted listing waiter without duplicating the scan for its replacement', async () => {
    const entry = file('current.txt');
    let resume!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(resolve => { resume = resolve; });
    const scanning = new Promise<void>(resolve => { started = resolve; });
    const entries = vi.fn(async function* () {
      started();
      await gate;
      yield [entry.name, entry];
    });
    const root = dir('Granted', []);
    const source = createGrantedDirectorySource(asDirectory({ ...root, entries }));
    const browse = { action: 'browse', mode: 'file' } as const;
    const controller = new AbortController();
    const stale = source.request({ ...browse, query: 'stale' }, controller.signal);
    await scanning;
    controller.abort();
    await expect(stale).rejects.toMatchObject({ name: 'AbortError' });
    const current = source.request({ ...browse, query: 'current', refresh: true });
    resume();
    await expect(current).resolves.toMatchObject({ status: 'listing', entries: [{ name: 'current.txt' }] });
    expect(entries).toHaveBeenCalledOnce();
  });

  it('does not reuse an old or failed snapshot after a refresh error', async () => {
    const root = dir('Granted', [file('first.txt')]);
    const entries = vi.fn(root.entries);
    const source = createGrantedDirectorySource(asDirectory({ ...root, entries }));
    const browse = { action: 'browse', mode: 'file' } as const;
    await expect(source.request(browse)).resolves.toMatchObject({ status: 'listing' });
    entries.mockImplementationOnce(async function* () {
      throw new DOMException('revoked', 'NotAllowedError');
    });
    await expect(source.request({ ...browse, refresh: true }))
      .resolves.toEqual({ status: 'error', reason: 'permission' });
    await expect(source.request(browse)).resolves.toMatchObject({ status: 'listing' });
    expect(entries).toHaveBeenCalledTimes(3);
  });

  it('does not commit a file selection if the capability resolves after abort', async () => {
    const root = dir('Granted', []);
    let finish!: (value: MockEntry) => void;
    root.getFileHandle.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const source = createGrantedDirectorySource(asDirectory(root));
    const controller = new AbortController();
    const pending = source.request({ action: 'select', mode: 'file', path: '/file.txt' }, controller.signal);
    await Promise.resolve();
    controller.abort();
    finish(file('file.txt') as unknown as MockEntry);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await expect(source.getSelectedFile('/file.txt')).rejects.toThrow('not-selectable');
  });
});
