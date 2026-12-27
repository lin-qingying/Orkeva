import type { KeymapBinding } from '@orkeva/shared';
import { FILE_PICKER_SCOPE, isFilePickerShortcut } from './file-picker-shortcut-definitions';

/** The picker owns input until its session closes. Other workbench and plugin
 * scopes are not considered while active, even when the picker is unfocused. */
export function filePickerOwnedScopes(active: boolean, focused: boolean): string[] | undefined {
  if (!active) return undefined;
  return focused ? [FILE_PICKER_SCOPE] : [];
}

/** Binding scope is not authority to claim a picker session. */
export function hasOwnedFilePickerScope(scope: string, focused: boolean): boolean {
  return scope === FILE_PICKER_SCOPE && focused;
}

/** The same exclusive session and binding ownership rules apply to candidate
 * selection, and to the hypothetical pair considered by Settings. */
export function filePickerOwnsBinding(binding: Pick<KeymapBinding, 'commandId' | 'scope'>): boolean {
  return hasOwnedFilePickerScope(binding.scope, true) && isFilePickerShortcut(binding.commandId);
}

export function workbenchBindingsMaySharePickerScope(a: KeymapBinding, b: KeymapBinding): boolean {
  if (a.scope !== FILE_PICKER_SCOPE && b.scope !== FILE_PICKER_SCOPE) return true;
  // Outside a picker session, even a dynamically registered extension scope
  // named file-picker fails the session gate; inside, no other scope is active.
  return filePickerOwnsBinding(a) && filePickerOwnsBinding(b);
}
