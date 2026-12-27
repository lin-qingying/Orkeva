import { create } from 'zustand';
import { apiClient } from '../../services/api-client';
import { useSettingsStore } from '../../stores/settingsStore';
import { hasOpenDialogs } from '../../components/ui/Dialog';
import { resolveLocale, translate } from '../i18n';
import { useNotificationStore } from '../notifications/notificationStore';
import { canGrantBrowserDirectory, requestBrowserDirectory } from './browser-directory-source';
import { chooseSystemWorkspacePath, systemWorkspacePickerError } from './native-workspace-provider';
import { chooseSystemFiles } from './system-provider';
import type { FileChoiceRequest, FileChoiceResult, OpenFilesChoiceRequest } from './types';

type Phase = 'browser-owned' | 'grant' | 'browsing' | 'validating' | 'native-path' |
  'settings-loading' | 'settings-error' | 'system-activation';
export type ChooserSession = {
  id: number;
  request: FileChoiceRequest;
  phase: Phase;
  nested: boolean;
  anchor: HTMLElement | null;
  controller: AbortController;
  grant?: FileSystemDirectoryHandle;
  granting?: boolean;
  grantFailed?: boolean;
  settle(result: FileChoiceResult): void;
};

export const useChooserSession = create<{ active: ChooserSession | null }>(() => ({ active: null }));
let lastGrant: FileSystemDirectoryHandle | undefined;
let nextId = 0;

export function isActiveChooser(session: ChooserSession): boolean {
  return useChooserSession.getState().active?.id === session.id && !session.controller.signal.aborted;
}

function update(session: ChooserSession, patch: Partial<Pick<ChooserSession, 'phase' | 'grant' | 'granting' | 'grantFailed'>>) {
  if (!isActiveChooser(session)) return;
  useChooserSession.setState(({ active }) => ({ active: active ? { ...active, ...patch } : null }));
}

export function cancelChoice(session: ChooserSession) {
  if (isActiveChooser(session)) session.settle({ status: 'cancelled' });
}

function startOrkevaPicker(session: ChooserSession) {
  if (session.request.kind === 'open-files') {
    update(session, { phase: lastGrant ? 'browsing' : 'grant', grant: lastGrant, grantFailed: false });
  } else {
    update(session, { phase: 'browsing' });
  }
}

export function changeGrantedFolder(session: ChooserSession) {
  update(session, { phase: 'grant', granting: false, grantFailed: false });
}

export { canGrantBrowserDirectory };

export function grantBrowserFolder(session: ChooserSession) {
  if (!isActiveChooser(session) || useChooserSession.getState().active?.granting) return;
  update(session, { granting: true, grantFailed: false });
  // The call must remain under the click's browser user activation.
  void requestBrowserDirectory(session.controller.signal).then(result => {
    if (!isActiveChooser(session)) return;
    if (result.status === 'selected') {
      lastGrant = result.handle;
      update(session, { phase: 'browsing', grant: result.handle, granting: false });
    } else if (result.status === 'cancelled') {
      update(session, { granting: false });
    } else {
      update(session, { granting: false, grantFailed: true });
    }
  }, () => update(session, { granting: false, grantFailed: true }));
}

function accepts(file: File, filters: readonly string[]): boolean {
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  return filters.length === 0 || filters.some(pattern => {
    const filter = pattern.trim().toLowerCase();
    if (filter.startsWith('.')) return name.endsWith(filter);
    if (filter.endsWith('/*')) return mime.startsWith(filter.slice(0, -1));
    return mime === filter;
  });
}

/** Both providers give consumers the same file/type/size guarantee. */
export function validateChosenFiles(request: OpenFilesChoiceRequest, files: File[]): FileChoiceResult<OpenFilesChoiceRequest> {
  if (files.length === 0) return { status: 'cancelled' };
  const limit = request.multiple ? Math.min(request.maxFiles ?? 128, 128) : 1;
  if (files.length > limit) return { status: 'error', reason: 'too-many' };
  if (!files.every(file => accepts(file, request.accept ?? []))) return { status: 'error', reason: 'invalid-selection' };
  if (request.maxFileBytes !== undefined && files.some(file => file.size > request.maxFileBytes!)) {
    return { status: 'error', reason: 'too-large' };
  }
  return { status: 'selected', files };
}

export function startSystemFiles(session: ChooserSession) {
  if (!isActiveChooser(session) || session.request.kind !== 'open-files' ||
      useChooserSession.getState().active?.phase === 'browser-owned') return;
  const request = session.request;
  update(session, { phase: 'browser-owned' });
  // Avoid await/microtask before opening a true system chooser; it requires user activation.
  void chooseSystemFiles(request, session.controller.signal).then(result => {
    if (isActiveChooser(session)) session.settle(result.status === 'selected' ? validateChosenFiles(request, result.files) : result);
  }, () => {
    if (isActiveChooser(session)) session.settle({ status: 'error', reason: 'unavailable' });
  });
}

function restoreFocus(anchor: HTMLElement | null) {
  if (!anchor || typeof window === 'undefined') return;
  window.requestAnimationFrame(() => {
    if (useChooserSession.getState().active || !anchor.isConnected || !anchor.ownerDocument.hasFocus()) return;
    const current = anchor.ownerDocument.activeElement;
    if (!current || current === anchor.ownerDocument.body) anchor.focus({ preventScroll: true });
  });
}

function startProvider(session: ChooserSession, provider: 'system' | 'orkeva', afterRead = false) {
  if (!isActiveChooser(session)) return;
  const { request, controller } = session;
  // Only an explicit system preference can open a system chooser. Older
  // confirmed settings without that field retain the established default.
  if (provider !== 'system') {
    startOrkevaPicker(session);
  } else if (request.kind === 'open-files') {
    // An async cold settings read can outlive the browser's transient activation.
    // When the preference is already known the original gesture must stay synchronous.
    const active = typeof navigator !== 'undefined' ? navigator.userActivation?.isActive : undefined;
    if (active === false || (afterRead && active !== true)) update(session, { phase: 'system-activation' });
    else startSystemFiles(session);
  } else {
    update(session, { phase: 'native-path' });
    void chooseSystemWorkspacePath(request, controller.signal).then(result => {
      if (!isActiveChooser(session)) return;
      if (result.status === 'error') {
        const locale = resolveLocale(useSettingsStore.getState().settings?.locale);
        useNotificationStore.getState().notify(translate(locale, systemWorkspacePickerError(result.reason)), {
          kind: 'error', announce: true, durationMs: 6000,
        });
        session.settle({ ...result, reported: true });
      } else session.settle(result);
    });
  }
}

function waitForProvider(session: ChooserSession) {
  if (!isActiveChooser(session)) return;
  const current = useSettingsStore.getState();
  if (current.settings) {
    startProvider(session, current.settings.filePickerProvider);
    return;
  }
  update(session, { phase: 'settings-loading' });
  // The shared store joins concurrent reads. Only this still-active session may
  // interpret the receipt; cancellation does not abort another consumer's read.
  void current.loadSettings().then(() => {
    if (!isActiveChooser(session)) return;
    const settings = useSettingsStore.getState().settings;
    if (settings) startProvider(session, settings.filePickerProvider, true);
    else update(session, { phase: 'settings-error' });
  }, () => update(session, { phase: 'settings-error' }));
}

export function retryProviderSettings(session: ChooserSession) {
  if (useChooserSession.getState().active?.phase !== 'settings-error') return;
  waitForProvider(session);
}

/** The only file/folder chooser entry point for feature code. */
export function chooseFile<T extends FileChoiceRequest>(request: T, options?: { signal?: AbortSignal }): Promise<FileChoiceResult<T>> {
  if (options?.signal?.aborted) return Promise.resolve({ status: 'cancelled' });
  if (useChooserSession.getState().active) return Promise.resolve({ status: 'error', reason: 'busy' });

  return new Promise<FileChoiceResult<T>>(resolve => {
    const external = options?.signal;
    const controller = new AbortController();
    const suggestion = request.kind === 'project-file' ? request.suggestedRelativePath : undefined;
    const anchor = request.returnFocus ??
      (typeof HTMLElement !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const session: ChooserSession = {
      id: ++nextId, request, phase: 'validating', nested: hasOpenDialogs(), anchor, controller,
      settle: result => {
        if (!isActiveChooser(session)) return;
        external?.removeEventListener('abort', cancel);
        useChooserSession.setState({ active: null });
        controller.abort();
        resolve(result as FileChoiceResult<T>);
        restoreFocus(anchor);
      },
    };
    const cancel = () => session.settle({ status: 'cancelled' });
    useChooserSession.setState({ active: session });
    external?.addEventListener('abort', cancel, { once: true });
    if (external?.aborted) { cancel(); return; }
    if (suggestion !== undefined && request.kind === 'project-file') {
      // The user already selected an autocomplete item; validate via the same
      // chooser contract rather than asking them to select the same file again.
      void apiClient.workspacePicker({
        action: 'select', mode: 'file', projectId: request.projectId, relativePath: suggestion,
      }, controller.signal).then(result => {
        if (result.status === 'selected' && result.kind === 'file' && typeof result.relativePath === 'string') {
          session.settle({ status: 'selected', relativePath: result.relativePath });
        } else {
          session.settle({ status: 'error', reason: result.status === 'error' && result.reason === 'unavailable' ? 'unavailable' : 'invalid-selection' });
        }
      }, () => session.settle({ status: 'error', reason: 'unavailable' }));
    } else {
      const current = useSettingsStore.getState();
      if (current.settings) startProvider(session, current.settings.filePickerProvider);
      else if (current.readStatus === 'error') update(session, { phase: 'settings-error' });
      else waitForProvider(session);
    }
  });
}
