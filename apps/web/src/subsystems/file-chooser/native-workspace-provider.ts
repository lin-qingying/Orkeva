import { apiClient } from '../../services/api-client';
import type { TranslationKey } from '../i18n';
import type { DirectoryChoiceRequest, FileChoiceError, FileChoiceResult, ProjectFileChoiceRequest } from './types';

type NativePathRequest = DirectoryChoiceRequest | ProjectFileChoiceRequest;
export type SystemWorkspacePickerCapability = 'available' | 'platform' | 'non-interactive' | 'unavailable';

/** A status-only check. Opening a picker never waits on this request. */
export async function checkSystemWorkspacePicker(signal?: AbortSignal): Promise<SystemWorkspacePickerCapability> {
  try {
    const result = await apiClient.workspaceNativePicker({ action: 'capability' }, signal);
    if (result?.status === 'capability') {
      if (result.available === true) return 'available';
      if (result.reason === 'platform' || result.reason === 'non-interactive') return result.reason;
    }
  } catch {
    // Older or unreachable local servers cannot open a host path picker.
  }
  return 'unavailable';
}

export async function chooseSystemWorkspacePath(
  request: NativePathRequest,
  signal: AbortSignal,
): Promise<FileChoiceResult<NativePathRequest>> {
  if (signal.aborted) return { status: 'cancelled' };
  try {
    const result = await apiClient.workspaceNativePicker(request.kind === 'directory'
      ? { action: 'pick', mode: 'directory', initialPath: request.initialPath }
      : { action: 'pick', mode: 'file', projectId: request.projectId,
          initialPath: request.initialPath, extensions: request.extensions ? [...request.extensions] : undefined }, signal);
    if (signal.aborted || result?.status === 'cancelled') return { status: 'cancelled' };
    if (result?.status === 'selected') {
      // Preserve the native path verbatim. Project callers only receive the server-validated relative path.
      if (request.kind === 'directory' && result.kind === 'directory' && typeof result.path === 'string' && result.path) {
        return { status: 'selected', path: result.path };
      }
      if (request.kind === 'project-file' && result.kind === 'file' && typeof result.relativePath === 'string' && result.relativePath) {
        return { status: 'selected', relativePath: result.relativePath };
      }
      return { status: 'error', reason: 'invalid-selection' };
    }
    if (result?.status === 'error') {
      switch (result.reason) {
        case 'busy':
        case 'unsupported-location':
        case 'permission':
          return { status: 'error', reason: result.reason };
        case 'not-selectable':
          return { status: 'error', reason: 'invalid-selection' };
      }
    }
  } catch {
    if (signal.aborted) return { status: 'cancelled' };
  }
  return { status: 'error', reason: 'unavailable' };
}

export function systemWorkspacePickerError(reason: FileChoiceError): TranslationKey {
  switch (reason) {
    case 'busy': return 'fileChooser.nativeBusy';
    case 'unsupported-location': return 'fileChooser.nativeUnsupported';
    case 'permission': return 'fileChooser.nativePermission';
    case 'invalid-selection': return 'fileChooser.nativeNotSelectable';
    default: return 'fileChooser.nativeUnavailable';
  }
}
