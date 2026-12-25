import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppSettingsSchema, applySettingsPatch } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../../stores/settingsStore';
import { useNotificationStore } from '../notifications/notificationStore';
import { chooseFile, grantBrowserFolder, retryProviderSettings, startSystemFiles, useChooserSession, validateChosenFiles } from './choose-file';
import { checkSystemWorkspacePicker } from './native-workspace-provider';
import type { OpenFilesChoiceRequest } from './types';

const { systemFiles, browserDirectory, workspacePath, nativeWorkspacePath, getSettings } = vi.hoisted(() => ({
  systemFiles: vi.fn(), browserDirectory: vi.fn(), workspacePath: vi.fn(), nativeWorkspacePath: vi.fn(), getSettings: vi.fn(),
}));
vi.mock('./system-provider', () => ({ chooseSystemFiles: systemFiles }));
vi.mock('./browser-directory-source', () => ({ canGrantBrowserDirectory: () => true, requestBrowserDirectory: browserDirectory }));
vi.mock('../../services/api-client', () => ({ apiClient: { workspacePicker: workspacePath, workspaceNativePicker: nativeWorkspacePath, getSettings } }));
vi.mock('../../components/ui/Dialog', () => ({ hasOpenDialogs: () => false }));

function setProvider(filePickerProvider: 'orkeva' | 'system') {
  useSettingsStore.setState({ settings: AppSettingsSchema.parse({ filePickerProvider, locale: 'en-US' }), readStatus: 'loaded' });
}
function session() {
  const active = useChooserSession.getState().active;
  if (!active) throw Error('expected active chooser session');
  return active;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}
const image = (length: number, filename = 'chosen.png', type = 'image/png') =>
  new File(['x'.repeat(length)], filename, { type });
const imageRequest: OpenFilesChoiceRequest = { kind: 'open-files', accept: ['image/*'], multiple: true, maxFileBytes: 16 };

describe('central file chooser contract', () => {
  beforeEach(() => { vi.resetAllMocks(); setProvider('orkeva'); });
  afterEach(() => {
    useChooserSession.getState().active?.settle({ status: 'cancelled' });
    useNotificationStore.setState({ items: [] });
  });

  it('defaults existing settings to Orkeva and patches the provider without resetting other settings', () => {
    const settings = AppSettingsSchema.parse({ locale: 'zh-CN' });
    expect(settings.filePickerProvider).toBe('orkeva');
    expect(applySettingsPatch(settings, { filePickerProvider: 'system' })).toMatchObject({ filePickerProvider: 'system', locale: 'zh-CN' });
  });

  it('opens the system path provider directly, with no capability preflight or internal dialog', async () => {
    setProvider('system');
    const path = 'C:\\Orkeva\\项目 e\u0301';
    nativeWorkspacePath.mockResolvedValueOnce({ status: 'selected', kind: 'directory', path });
    const directory = chooseFile({ kind: 'directory', initialPath: path });
    expect(session()).toMatchObject({ phase: 'native-path', request: { initialPath: path } });
    expect(nativeWorkspacePath).toHaveBeenCalledExactlyOnceWith({
      action: 'pick', mode: 'directory', initialPath: path,
    }, expect.any(AbortSignal));
    expect(systemFiles).not.toHaveBeenCalled();
    expect(workspacePath).not.toHaveBeenCalled();
    await expect(directory).resolves.toEqual({ status: 'selected', path });

    nativeWorkspacePath.mockResolvedValueOnce({ status: 'selected', kind: 'file', relativePath: 'docs/项目.md' });
    const project = chooseFile({ kind: 'project-file', projectId: 'registered', extensions: ['.md'] });
    expect(session()).toMatchObject({ phase: 'native-path', request: { projectId: 'registered' } });
    expect(nativeWorkspacePath).toHaveBeenLastCalledWith({
      action: 'pick', mode: 'file', projectId: 'registered', initialPath: undefined, extensions: ['.md'],
    }, expect.any(AbortSignal));
    await expect(project).resolves.toEqual({ status: 'selected', relativePath: 'docs/项目.md' });
  });

  it.each(['system', 'orkeva'] as const)('waits for the shared cold settings receipt before dispatching %s', async filePickerProvider => {
    useSettingsStore.setState({ settings: null, readStatus: 'idle' });
    const pending = deferred<{ settings: ReturnType<typeof AppSettingsSchema.parse> }>();
    getSettings.mockReturnValueOnce(pending.promise);
    const sharedRead = useSettingsStore.getState().loadSettings();
    const result = chooseFile({ kind: 'directory' });
    expect(session().phase).toBe('settings-loading');
    expect(nativeWorkspacePath).not.toHaveBeenCalled();
    nativeWorkspacePath.mockResolvedValue({ status: 'cancelled' });
    pending.resolve({ settings: AppSettingsSchema.parse({ filePickerProvider }) });
    await sharedRead;
    expect(getSettings).toHaveBeenCalledTimes(1);
    if (filePickerProvider === 'system') {
      await expect(result).resolves.toEqual({ status: 'cancelled' });
      expect(nativeWorkspacePath).toHaveBeenCalledTimes(1);
    } else {
      expect(session().phase).toBe('browsing');
      expect(nativeWorkspacePath).not.toHaveBeenCalled();
      session().settle({ status: 'cancelled' });
      await result;
    }
  });

  it('requires explicit retry after a failed cold preference and opens no wrong picker', async () => {
    useSettingsStore.setState({ settings: null, readStatus: 'idle' });
    getSettings.mockRejectedValueOnce(new Error('unavailable'));
    const result = chooseFile({ kind: 'directory' });
    await vi.waitFor(() => expect(session().phase).toBe('settings-error'));
    expect(nativeWorkspacePath).not.toHaveBeenCalled();
    getSettings.mockResolvedValueOnce({ settings: AppSettingsSchema.parse({ filePickerProvider: 'system' }) });
    nativeWorkspacePath.mockResolvedValueOnce({ status: 'cancelled' });
    retryProviderSettings(session());
    retryProviderSettings(session());
    await expect(result).resolves.toEqual({ status: 'cancelled' });
    expect(getSettings).toHaveBeenCalledTimes(2);
    expect(nativeWorkspacePath).toHaveBeenCalledTimes(1);
  });

  it('does not reopen a cancelled chooser when the old settings read resolves', async () => {
    useSettingsStore.setState({ settings: null, readStatus: 'idle' });
    const pending = deferred<{ settings: ReturnType<typeof AppSettingsSchema.parse> }>();
    getSettings.mockReturnValueOnce(pending.promise);
    const abort = new AbortController();
    const result = chooseFile({ kind: 'directory' }, { signal: abort.signal });
    const sharedRead = useSettingsStore.getState().loadSettings();
    abort.abort();
    await expect(result).resolves.toEqual({ status: 'cancelled' });
    pending.resolve({ settings: AppSettingsSchema.parse({ filePickerProvider: 'system' }) });
    await sharedRead;
    expect(useChooserSession.getState().active).toBeNull();
    expect(nativeWorkspacePath).not.toHaveBeenCalled();
  });

  it('a newer chooser joining the same shared settings read owns the only dispatch', async () => {
    useSettingsStore.setState({ settings: null, readStatus: 'idle' });
    const pending = deferred<{ settings: ReturnType<typeof AppSettingsSchema.parse> }>();
    getSettings.mockReturnValueOnce(pending.promise);
    nativeWorkspacePath.mockResolvedValueOnce({ status: 'cancelled' });
    const abort = new AbortController();
    const oldChoice = chooseFile({ kind: 'directory', initialPath: 'old' }, { signal: abort.signal });
    abort.abort();
    await expect(oldChoice).resolves.toEqual({ status: 'cancelled' });
    const next = chooseFile({ kind: 'directory', initialPath: 'new' });
    pending.resolve({ settings: AppSettingsSchema.parse({ filePickerProvider: 'system' }) });
    await expect(next).resolves.toEqual({ status: 'cancelled' });
    expect(getSettings).toHaveBeenCalledTimes(1);
    expect(nativeWorkspacePath).toHaveBeenCalledExactlyOnceWith({
      action: 'pick', mode: 'directory', initialPath: 'new',
    }, expect.any(AbortSignal));
  });

  it('asks for a new system file gesture when receipt is asynchronous and activation is unavailable', async () => {
    useSettingsStore.setState({ settings: null, readStatus: 'idle' });
    getSettings.mockResolvedValueOnce({ settings: AppSettingsSchema.parse({ filePickerProvider: 'system' }) });
    systemFiles.mockResolvedValueOnce({ status: 'cancelled' });
    const result = chooseFile(imageRequest);
    await vi.waitFor(() => expect(session().phase).toBe('system-activation'));
    expect(systemFiles).not.toHaveBeenCalled();
    startSystemFiles(session());
    await expect(result).resolves.toEqual({ status: 'cancelled' });
    expect(systemFiles).toHaveBeenCalledTimes(1);
  });

  it('validates selected project suggestions even when the provider setting is unknown', async () => {
    useSettingsStore.setState({ settings: null, readStatus: 'idle' });
    workspacePath.mockResolvedValueOnce({ status: 'selected', kind: 'file', path: '/work/docs/a.md', relativePath: 'docs/a.md' });
    await expect(chooseFile({ kind: 'project-file', projectId: 'registered', suggestedRelativePath: 'docs/a.md' }))
      .resolves.toEqual({ status: 'selected', relativePath: 'docs/a.md' });
    expect(getSettings).not.toHaveBeenCalled();
    expect(nativeWorkspacePath).not.toHaveBeenCalled();
    expect(workspacePath).toHaveBeenCalledTimes(1);
  });

  it('checks capability without opening a prompt or creating a chooser session', async () => {
    const signal = new AbortController().signal;
    nativeWorkspacePath.mockResolvedValueOnce({ status: 'capability', available: false, reason: 'platform' });
    await expect(checkSystemWorkspacePicker(signal)).resolves.toBe('platform');
    expect(nativeWorkspacePath).toHaveBeenCalledExactlyOnceWith({ action: 'capability' }, signal);
    expect(useChooserSession.getState().active).toBeNull();
    expect(workspacePath).not.toHaveBeenCalled();
    expect(systemFiles).not.toHaveBeenCalled();
    expect(useNotificationStore.getState().items).toEqual([]);

    nativeWorkspacePath.mockResolvedValueOnce({ status: 'capability', available: true });
    await expect(checkSystemWorkspacePicker(signal)).resolves.toBe('available');
    nativeWorkspacePath.mockRejectedValueOnce(new Error('unreachable'));
    await expect(checkSystemWorkspacePicker(signal)).resolves.toBe('unavailable');
  });

  it('settles a native cancel silently without opening another picker', async () => {
    setProvider('system');
    nativeWorkspacePath.mockResolvedValueOnce({ status: 'cancelled' });
    await expect(chooseFile({ kind: 'directory' })).resolves.toEqual({ status: 'cancelled' });
    expect(nativeWorkspacePath).toHaveBeenCalledTimes(1);
    expect(workspacePath).not.toHaveBeenCalled();
    expect(systemFiles).not.toHaveBeenCalled();
    expect(useChooserSession.getState().active).toBeNull();
    expect(useNotificationStore.getState().items).toEqual([]);
  });

  it.each([
    ['unavailable', 'unavailable', 'System path picker unavailable. Select Orkeva in Settings.'],
    ['busy', 'busy', 'The system path picker is already open.'],
    ['unsupported-location', 'unsupported-location', 'This location is not supported by the system path picker.'],
    ['not-selectable', 'invalid-selection', 'This item cannot be selected here.'],
    ['permission', 'permission', 'Access to this location was denied.'],
  ])('reports native %s once, without fallback', async (providerReason, reason, message) => {
    setProvider('system');
    nativeWorkspacePath.mockResolvedValueOnce({ status: 'error', reason: providerReason });
    await expect(chooseFile({ kind: 'directory' })).resolves.toEqual({ status: 'error', reason, reported: true });
    expect(useNotificationStore.getState().items).toEqual([expect.objectContaining({ kind: 'error', announce: true, message })]);
    expect(workspacePath).not.toHaveBeenCalled();
    expect(systemFiles).not.toHaveBeenCalled();
    expect(useChooserSession.getState().active).toBeNull();
  });

  it('never reports an error or restores a native selection after its caller aborts', async () => {
    setProvider('system');
    const late = deferred<{ status: 'error'; reason: 'unavailable' }>();
    nativeWorkspacePath.mockReturnValue(late.promise);
    const abort = new AbortController();
    const directory = chooseFile({ kind: 'directory' }, { signal: abort.signal });
    const transportSignal = nativeWorkspacePath.mock.calls[0]?.[1] as AbortSignal;
    abort.abort();
    await expect(directory).resolves.toEqual({ status: 'cancelled' });
    expect(transportSignal.aborted).toBe(true);

    setProvider('orkeva');
    const next = chooseFile({ kind: 'directory' });
    await expect(chooseFile({ kind: 'directory' })).resolves.toEqual({ status: 'error', reason: 'busy' });
    late.resolve({ status: 'error', reason: 'unavailable' });
    await late.promise;
    expect(session().phase).toBe('browsing');
    expect(useNotificationStore.getState().items).toEqual([]);
    session().settle({ status: 'cancelled' });
    await expect(next).resolves.toEqual({ status: 'cancelled' });
  });

  it('opens the actual native-file provider synchronously and never falls back after cancel', async () => {
    setProvider('system');
    const pending = deferred<{status:'cancelled'}>();
    systemFiles.mockReturnValue(pending.promise);
    const first = chooseFile(imageRequest);
    expect(systemFiles).toHaveBeenCalledExactlyOnceWith(imageRequest, expect.any(AbortSignal));
    expect(session().phase).toBe('browser-owned');
    setProvider('orkeva');
    expect(session().phase).toBe('browser-owned');
    pending.resolve({ status: 'cancelled' });
    await expect(first).resolves.toEqual({ status: 'cancelled' });
    expect(useChooserSession.getState().active).toBeNull();
    expect(browserDirectory).not.toHaveBeenCalled();
  });

  it('Orkeva file browsing requires a user grant; an actual chooser cancel does not become another chooser', async () => {
    browserDirectory.mockResolvedValue({ status: 'cancelled' });
    const result = chooseFile(imageRequest);
    expect(session().phase).toBe('grant');
    expect(browserDirectory).not.toHaveBeenCalled();
    grantBrowserFolder(session());
    await vi.waitFor(() => expect(session().granting).toBe(false));
    expect(session().phase).toBe('grant');
    expect(systemFiles).not.toHaveBeenCalled();
    session().settle({ status: 'cancelled' });
    await expect(result).resolves.toEqual({ status: 'cancelled' });
  });

  it.each(['orkeva', 'system'] as const)('validates explicit quick @ selections within the registered scope in %s without a second chooser', async provider => {
    setProvider(provider);
    workspacePath.mockResolvedValue({ status: 'selected', kind: 'file', path: '/work/docs/说明.md', relativePath: 'docs/说明.md' });
    const request = { kind: 'project-file', projectId: 'registered', suggestedRelativePath: 'docs/说明.md' } as const;
    await expect(chooseFile(request)).resolves.toEqual({ status: 'selected', relativePath: 'docs/说明.md' });
    expect(workspacePath).toHaveBeenCalledExactlyOnceWith({
      action: 'select', mode: 'file', projectId: 'registered', relativePath: 'docs/说明.md',
    }, expect.any(AbortSignal));
    expect(systemFiles).not.toHaveBeenCalled();
    expect(nativeWorkspacePath).not.toHaveBeenCalled();
  });

  it('rejects late completion after caller abort and never replaces an active chooser', async () => {
    setProvider('system');
    const native = deferred<{ status: 'selected'; files: File[] }>();
    systemFiles.mockReturnValue(native.promise);
    const abort = new AbortController();
    const first = chooseFile(imageRequest, { signal: abort.signal });
    await expect(chooseFile({ kind: 'directory' })).resolves.toEqual({ status: 'error', reason: 'busy' });
    abort.abort();
    await expect(first).resolves.toEqual({ status: 'cancelled' });
    setProvider('orkeva');
    const second = chooseFile({ kind: 'directory' });
    native.resolve({ status: 'selected', files: [image(1)] });
    await Promise.resolve();
    expect(session().phase).toBe('browsing');
    session().settle({ status: 'cancelled' });
    await expect(second).resolves.toEqual({ status: 'cancelled' });
  });

  it('returns true File values only if count, filter and size fit the request', () => {
    const selected = image(5);
    expect(validateChosenFiles(imageRequest, [selected])).toEqual({ status: 'selected', files: [selected] });
    expect(validateChosenFiles(imageRequest, [image(30)])).toEqual({ status: 'error', reason: 'too-large' });
    expect(validateChosenFiles(imageRequest, [image(1, 'text.txt', 'text/plain')])).toEqual({ status: 'error', reason: 'invalid-selection' });
    expect(validateChosenFiles({ ...imageRequest, multiple: false }, [selected, selected])).toEqual({ status: 'error', reason: 'too-many' });
    expect(validateChosenFiles({ ...imageRequest, maxFiles: 1 }, [selected, selected])).toEqual({ status: 'error', reason: 'too-many' });
    expect(validateChosenFiles({ ...imageRequest, accept: ['.json'] }, [image(2, 'keymap.JSON', '')])).toMatchObject({ status: 'selected' });
  });
});

function* featureSources(root: string): Generator<string> {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* featureSources(path);
    else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield path;
  }
}
it('prevents feature and shell code from directly using a chooser provider or branching on the preference', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const bypass = /WorkspacePathPicker|workspace(?:Native)?Picker\s*\(|show(?:OpenFile|SaveFile|Directory)Picker\b|createGrantedDirectorySource|chooseSystem(?:Files|WorkspacePath)|<input\b[^>]*\btype=["']file["']/;
  for (const path of [...featureSources(join(root, 'features')), ...featureSources(join(root, 'shell'))]) {
    const source = readFileSync(path, 'utf8');
    expect(source, path).not.toMatch(bypass);
    if (!path.endsWith(join('settings', 'GeneralSection.tsx'))) {
      expect(source, path).not.toMatch(/\bfilePickerProvider\b/);
    }
  }
});
