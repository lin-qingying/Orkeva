import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppSettingsSchema, applySettingsPatch } from '@orkeva/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '../../stores/settingsStore';
import { chooseFile, grantBrowserFolder, useChooserSession, validateChosenFiles } from './choose-file';
import type { OpenFilesChoiceRequest } from './types';

const { systemFiles, browserDirectory, workspacePath } = vi.hoisted(() => ({
  systemFiles: vi.fn(), browserDirectory: vi.fn(), workspacePath: vi.fn(),
}));
vi.mock('./system-provider', () => ({ chooseSystemFiles: systemFiles }));
vi.mock('./browser-directory-source', () => ({ canGrantBrowserDirectory: () => true, requestBrowserDirectory: browserDirectory }));
vi.mock('../../services/api-client', () => ({ apiClient: { workspacePicker: workspacePath } }));
vi.mock('../../components/ui/Dialog', () => ({ hasOpenDialogs: () => false }));

function setProvider(filePickerProvider: 'orkeva' | 'system') {
  useSettingsStore.setState({ settings: AppSettingsSchema.parse({ filePickerProvider }) });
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
  afterEach(() => { useChooserSession.getState().active?.settle({ status: 'cancelled' }); });

  it('defaults existing settings to Orkeva and patches the provider without resetting other settings', () => {
    const settings = AppSettingsSchema.parse({ locale: 'zh-CN' });
    expect(settings.filePickerProvider).toBe('orkeva');
    expect(applySettingsPatch(settings, { filePickerProvider: 'system' })).toMatchObject({ filePickerProvider: 'system', locale: 'zh-CN' });
  });

  it('opens a verified-path picker directly even when System is preferred', async () => {
    setProvider('system');
    const directory = chooseFile({ kind: 'directory', initialPath: '/work' });
    expect(session()).toMatchObject({ phase: 'browsing', request: { initialPath: '/work' } });
    expect(systemFiles).not.toHaveBeenCalled();
    expect(workspacePath).not.toHaveBeenCalled();
    session().settle({ status: 'selected', path: '/work' });
    await expect(directory).resolves.toEqual({ status: 'selected', path: '/work' });

    const project = chooseFile({ kind: 'project-file', projectId: 'registered' });
    expect(session()).toMatchObject({ phase: 'browsing', request: { projectId: 'registered' } });
    expect(systemFiles).not.toHaveBeenCalled();
    session().settle({ status: 'cancelled' });
    await expect(project).resolves.toEqual({ status: 'cancelled' });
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

  it('validates explicit quick @ selections in the registered scope, not through a parallel provider', async () => {
    workspacePath.mockResolvedValue({ status: 'selected', kind: 'file', path: '/work/docs/说明.md', relativePath: 'docs/说明.md' });
    const request = { kind: 'project-file', projectId: 'registered', suggestedRelativePath: 'docs/说明.md' } as const;
    await expect(chooseFile(request)).resolves.toEqual({ status: 'selected', relativePath: 'docs/说明.md' });
    expect(workspacePath).toHaveBeenCalledExactlyOnceWith({
      action: 'select', mode: 'file', projectId: 'registered', relativePath: 'docs/说明.md',
    }, expect.any(AbortSignal));
    expect(systemFiles).not.toHaveBeenCalled();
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
  const bypass = /WorkspacePathPicker|workspacePicker\s*\(|show(?:OpenFile|SaveFile|Directory)Picker\b|createGrantedDirectorySource|chooseSystemFiles|<input\b[^>]*\btype=["']file["']|filePickerProvider/;
  for (const path of [...featureSources(join(root, 'features')), ...featureSources(join(root, 'shell'))]) {
    if (path.endsWith(join('settings', 'GeneralSection.tsx'))) continue; // preference editor, not chooser consumer
    expect(readFileSync(path, 'utf8'), path).not.toMatch(bypass);
  }
});
