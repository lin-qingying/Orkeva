import { useEffect, useRef, useState, type ComponentPropsWithRef } from 'react';
import { useI18n } from '../../subsystems/i18n';
import { isProtectedEditorKey } from './editor-composition';

type EditorFormProps = ComponentPropsWithRef<'form'> & { pending?: boolean };

/**
 * Explicit single-flight ownership for a form whose successful receipt closes
 * the submitted draft. The ref claims synchronously, before the next render.
 * Keep editable text read-only (not disabled) to retain focus/caret and allow
 * copying; disable mutable selection controls until the exact request settles.
 */
export function useEditorSubmission() {
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  return {
    pending,
    isPending: () => active.current,
    begin: () => {
      if (active.current) return false;
      active.current = true;
      setPending(true);
      return true;
    },
    finish: () => {
      active.current = false;
      setPending(false);
    },
  };
}

/** Keep the live status outside the aria-busy form so it can be announced. */
export function EditorCreationStatus({ pending, dismissible = false }: { pending: boolean; dismissible?: boolean }) {
  const { t } = useI18n();
  return pending ? <div role="status" className="border-b border-[var(--border-subtle)] px-5 py-2 text-ui-12px text-[var(--text-secondary)]">
    {t(dismissible ? 'common.creatingContinues' : 'common.creating')}
  </div> : null;
}

/**
 * Native form semantics, but never interpret an IME candidate confirmation
 * as an implicit submit. Browsers may end composition before dispatching
 * submit for that same Enter, so track the originating gesture at capture.
 */
export function EditorForm({
  onSubmit, onKeyDownCapture, onCompositionStartCapture, onCompositionEndCapture,
  onBlurCapture, onPointerDownCapture, pending = false, ...props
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

  return <form {...props} aria-busy={pending || props['aria-busy'] || undefined}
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
      if (pending || protectedEnter.current || composing.current) {
        event.preventDefault();
        return;
      }
      onSubmit?.(event);
    }}
  />;
}
