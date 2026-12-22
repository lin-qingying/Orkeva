import type { MouseEventHandler, ReactNode } from 'react';
import { ActionButton } from './ActionButton';

/** A page selector: full caption on a wide layout, labelled icon rail on narrow screens. */
export function NavigationAction({ label, icon, current = false, onClick, compactOnSmall = true }: {
  label: string;
  icon: ReactNode;
  current?: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
  compactOnSmall?: boolean;
}) {
  return (
    <ActionButton label={label} aria-label={label} aria-current={current ? 'page' : undefined}
      variant="navigation" size="auto" touchTarget="comfortable" onClick={onClick}
      className={'h-auto w-full gap-2.5 py-2 text-left text-[12.5px] ' +
        (compactOnSmall ? 'justify-center px-0 sm:justify-start sm:px-2.5' : 'justify-start px-2.5')}>
      <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center">{icon}</span>
      <span className={compactOnSmall ? 'hidden truncate sm:inline' : 'truncate'}>{label}</span>
    </ActionButton>
  );
}
