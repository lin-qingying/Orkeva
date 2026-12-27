import type { Ref } from 'react';
import { ActionButton } from './ActionButton';

/** An action accompanying an empty selector, not an option of its listbox.
 * The selector retains ownership of focus, keys and popup dismissal. */
export function EmptyChoiceAction({ label, ref, onClick, layout = 'inline' }: {
  label: string;
  ref?: Ref<HTMLButtonElement>;
  onClick: () => void;
  layout?: 'inline' | 'block';
}) {
  return <ActionButton ref={ref} label={label} variant="plain" touchTarget="comfortable" onClick={onClick}
    className={layout === 'block'
      ? 'mt-2 w-full cursor-pointer rounded-lg bg-[var(--bg-elevated)] px-2.5 py-1.5 text-ui-11-5px font-medium text-[var(--text-primary)] hover:bg-[var(--bg-active)]'
      : 'mt-2.5 inline-flex cursor-pointer items-center rounded-lg bg-[var(--accent-soft)] px-3 py-1.5 text-ui-11-5px font-medium text-[var(--accent)] transition hover:brightness-105'} />;
}
