import { useLayoutEffect, useRef, type ComponentPropsWithoutRef, type MouseEventHandler, type ReactNode } from 'react';
import { ActionButton } from './ActionButton';
import { revealWithinSurface } from './focus-visibility';
import './adaptive-navigation.css';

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
      className={'orkeva-navigation-action h-auto w-full gap-2.5 py-2 text-left text-ui-12-5px ' +
        (compactOnSmall ? 'justify-center px-0 sm:justify-start sm:px-2.5' : 'justify-start px-2.5')}>
      <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center">{icon}</span>
      <span className={compactOnSmall ? 'orkeva-navigation-caption hidden truncate sm:inline' : 'truncate'}>{label}</span>
    </ActionButton>
  );
}


type NavigationItem<Key extends string> = { id: Key; label: string; icon: ReactNode };

/**
 * Full sidebar on desktop; an icon rail on a narrow hover-capable window;
 * readable sections in a horizontally scrollable rail on narrow touch screens.
 */
export function AdaptiveNavigationLayout<Key extends string>({
  label, items, current, onNavigate, children, className, ...props
}: Omit<ComponentPropsWithoutRef<'div'>, 'children'> & {
  label: string;
  items: readonly NavigationItem<Key>[];
  current: Key;
  onNavigate: (id: Key) => void;
  children: ReactNode;
}) {
  const rail = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const nav = rail.current;
    const selected = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (nav && selected) revealWithinSurface(selected, nav);
  }, [current]);

  return (
    <div {...props} className={['orkeva-adaptive-navigation-layout flex min-w-0', className].filter(Boolean).join(' ')}>
      <aside className="orkeva-adaptive-navigation-aside flex w-[50px] shrink-0 flex-col select-none border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] sm:w-[216px]">
        <div className="orkeva-adaptive-navigation-heading flex h-[48px] shrink-0 items-center px-4">
          <span className="sr-only text-ui-13-5px font-semibold text-[var(--text-primary)] sm:not-sr-only">{label}</span>
        </div>
        <nav ref={rail} aria-label={label} className="orkeva-adaptive-navigation-rail min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2.5 pb-3"
          onFocusCapture={event => {
            // Do not move a partially visible button until its pointer press has committed.
            if (event.target.matches(':focus-visible')) revealWithinSurface(event.target, event.currentTarget);
          }}>
          {items.map(item => <NavigationAction key={item.id} label={item.label} icon={item.icon}
            current={current === item.id} onClick={() => onNavigate(item.id)} />)}
        </nav>
      </aside>
      {children}
    </div>
  );
}
