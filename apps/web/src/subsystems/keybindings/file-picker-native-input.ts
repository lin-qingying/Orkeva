import { gestureUsesNativeKey, nativeEditorKey, type NativeKey } from './native-editor-input';

export type FilePickerNativeFocus = { typing: boolean; activation: boolean };

const nativeActivators = 'button, input[type="button"], input[type="submit"], input[type="reset"], ' +
  'input[type="checkbox"], input[type="radio"], [role="button"], a[href], summary';

/** Only the actual event target/focused element can own native activation. */
export function hasFilePickerNativeActivation(element: Element | null): boolean {
  return Boolean(element?.closest(nativeActivators));
}

/** The browser retains native dialog traversal, activation, and editing keys. */
export function filePickerNativeKey(event: NativeKey, focus: FilePickerNativeFocus, platform: 'mac' | 'other' = 'other'): boolean {
  if (focus.typing && nativeEditorKey(event, platform)) return true;
  if (!event.altKey && !event.ctrlKey && !event.metaKey) {
    if (event.key === 'Tab') return true; // Includes Shift+Tab.
    return (event.key === 'Enter' || event.key === ' ' || event.key === 'Space') && focus.activation;
  }
  return false;
}

export function filePickerNativeGesture(combo: string, focus: FilePickerNativeFocus, platform: 'mac' | 'other'): boolean {
  return gestureUsesNativeKey(combo, platform, event => filePickerNativeKey(event, focus, platform));
}
