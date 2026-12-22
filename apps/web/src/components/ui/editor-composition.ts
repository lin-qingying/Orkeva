import { useRef, type CompositionEvent, type FocusEvent, type KeyboardEvent as ReactKeyEvent } from 'react';

type EditableKey = Pick<KeyboardEvent, 'key' | 'keyCode' | 'isComposing' | 'getModifierState'>;

/** Text composition and keyboard-layout input are owned by the browser, not an app action. */
export function isProtectedEditorKey(event: EditableKey, composing = false): boolean {
  return composing || event.isComposing || event.keyCode === 229 ||
    event.key === 'Dead' || event.key === 'Process' || event.getModifierState('AltGraph');
}

type PlainEditorKey = EditableKey & Pick<KeyboardEvent,
  'defaultPrevented' | 'repeat' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

/** Only a new, unmodified Enter can submit a single-line editor. */
export function plainEditorEnterDecision(event: PlainEditorKey, composing = false): 'pass' | 'repeat' | 'activate' {
  if (event.key !== 'Enter' || event.defaultPrevented || isProtectedEditorKey(event, composing) ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 'pass';
  return event.repeat ? 'repeat' : 'activate';
}

/** Track the exact editable field; closing one inline picker won't suppress another editor. */
export function useEditorComposition() {
  const owner = useRef<HTMLElement | null>(null);
  return {
    isActive: (element: HTMLElement) => owner.current === element,
    isProtected: (event: ReactKeyEvent<HTMLElement>) =>
      isProtectedEditorKey(event.nativeEvent, owner.current === event.currentTarget),
    plainEnterDecision: (event: ReactKeyEvent<HTMLElement>) =>
      plainEditorEnterDecision(event.nativeEvent, owner.current === event.currentTarget),
    bindings: {
      onCompositionStart: (event: CompositionEvent<HTMLElement>) => { owner.current = event.currentTarget; },
      onCompositionEnd: (event: CompositionEvent<HTMLElement>) => {
        if (owner.current === event.currentTarget) owner.current = null;
      },
      onBlur: (event: FocusEvent<HTMLElement>) => {
        if (owner.current === event.currentTarget) owner.current = null;
      },
    },
  };
}
