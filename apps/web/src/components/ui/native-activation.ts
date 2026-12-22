interface NativeActivationEvent {
  key: string;
  repeat: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

/**
 * Do not let a held button key become a new native click after a popup moves
 * focus from its launcher to an item (or back). The first Enter/Space still
 * belongs to the native button, and navigation keys can repeat normally.
 */
export function consumeRepeatedNativeActivation(event: NativeActivationEvent): boolean {
  if (!event.repeat || (event.key !== 'Enter' && event.key !== ' ')) return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}
