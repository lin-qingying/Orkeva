import { useEffect, useRef, type ComponentPropsWithRef } from 'react';
import { isProtectedEditorKey } from './editor-composition';

type EditorFormProps = ComponentPropsWithRef<'form'>;

/**
 * Native form semantics, but never interpret an IME candidate confirmation
 * as an implicit submit. Browsers may end composition before dispatching
 * submit for that same Enter, so track the originating gesture at capture.
 */
export function EditorForm({
  onSubmit, onKeyDownCapture, onCompositionStartCapture, onCompositionEndCapture,
  onBlurCapture, onPointerDownCapture, ...props
}: EditorFormProps) {
  const composing = useRef<EventTarget | null>(null);
  const protectedEnter = useRef(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const clearProtectedEnter = () => {
    protectedEnter.current = false;
    clearTimeout(resetTimer.current);
    resetTimer.current = undefined;
  };
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  return <form {...props}
    onCompositionStartCapture={event => {
      if (event.target instanceof Node && event.currentTarget.contains(event.target)) composing.current = event.target;
      onCompositionStartCapture?.(event);
    }}
    onCompositionEndCapture={event => {
      if (composing.current === event.target) composing.current = null;
      onCompositionEndCapture?.(event);
    }}
    onBlurCapture={event => {
      if (composing.current === event.target) composing.current = null;
      onBlurCapture?.(event);
    }}
    onPointerDownCapture={event => {
      // A subsequent deliberate pointer action is not this keyboard gesture.
      if (event.target instanceof Node && event.currentTarget.contains(event.target)) clearProtectedEnter();
      onPointerDownCapture?.(event);
    }}
    onKeyDownCapture={event => {
      onKeyDownCapture?.(event);
      if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
      const native = event.nativeEvent;
      const potentialEnter = event.key === 'Enter' || native.keyCode === 229;
      if (!potentialEnter) return;
      clearProtectedEnter();
      if (isProtectedEditorKey(native, composing.current === event.target)) {
        protectedEnter.current = true;
        resetTimer.current = setTimeout(clearProtectedEnter, 0);
        // Do not cancel the native key: it still belongs to the IME.
        return;
      }
      const implicitInput = event.target instanceof HTMLInputElement;
      const submitButton = event.target instanceof HTMLButtonElement && event.target.type === 'submit';
      const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
      // Native implicit submit can be fired even with Shift+Enter. Only
      // plain Enter commits from the field; textareas retain their own keys.
      if (event.key === 'Enter' && ((implicitInput && (modified || event.repeat)) || (submitButton && event.repeat))) {
        event.preventDefault();
      }
    }}
    onSubmit={event => {
      if (event.target !== event.currentTarget) return;
      if (protectedEnter.current || composing.current) {
        event.preventDefault();
        return;
      }
      onSubmit?.(event);
    }}
  />;
}
