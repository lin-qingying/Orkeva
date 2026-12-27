import type { ComponentPropsWithRef, ReactNode } from 'react';
import { isProtectedEditorKey } from './editor-composition';
import { allowRepeatedButtonClick, consumeRepeatedNativeActivation, suppressRepeatedButtonClick } from './native-activation';

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'plain' | 'navigation';
  size?: 'xs' | 'sm' | 'md' | 'auto';
  /** Square or caller-sized action; the IconButton supplies its own geometry. */
  iconOnly?: boolean;
  /** Only for controls intentionally activated repeatedly by a held Enter/Space. */
  allowRepeatedActivation?: boolean;
  children: ReactNode;
}

const VARIANT_CLASS: Record<Exclude<NonNullable<ButtonProps['variant']>, 'plain'>, string> = {
  primary:
    'bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] hover:bg-[var(--btn-primary-hover)] font-medium',
  secondary:
    'border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]',
  ghost:
    'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
  navigation:
    'justify-start rounded-md text-left text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)] aria-[current=page]:bg-[var(--accent-soft)] aria-[current=page]:text-[var(--accent)] aria-[current=page]:font-medium',
  danger:
    'border border-rose-500/35 bg-rose-500/10 text-rose-500 dark:text-rose-300 hover:bg-rose-500/18',
};

const SIZE_CLASS: Record<NonNullable<ButtonProps['size']>, string> = {
  auto: '',
  xs: 'h-6 px-2 text-ui-11px rounded-md gap-1',
  sm: 'h-7 px-2.5 text-ui-12px rounded-lg gap-1.5',
  md: 'h-8 px-3.5 text-ui-12-5px rounded-lg gap-1.5',
};

export function Button({
  variant = 'secondary',
  size = 'sm',
  iconOnly,
  className = '',
  onKeyDown,
  allowRepeatedActivation = false,
  children,
  ...props
}: ButtonProps) {
  const popup = props['aria-haspopup'];
  const opensPopup = Boolean(popup && popup !== 'false');
  return (
    <button
      type="button"
      className={variant === 'plain' ? className : `shrink-0 cursor-pointer items-center transition-colors duration-120 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-40 ${variant === 'navigation' ? 'flex' : 'inline-flex'} ${variant !== 'navigation' ? 'justify-center' : ''} ${VARIANT_CLASS[variant]} ${iconOnly ? '' : SIZE_CLASS[size]} ${className}`}
      {...props}
      onKeyDown={event => {
        // Popup launchers retain their stricter ownership. Ordinary controls
        // cancel only the repeated native click, not application shortcuts.
        if (!allowRepeatedActivation && opensPopup && !isProtectedEditorKey(event.nativeEvent) &&
            consumeRepeatedNativeActivation(event)) return;
        onKeyDown?.(event);
        if (allowRepeatedActivation) allowRepeatedButtonClick(event.nativeEvent);
        else if (!opensPopup) suppressRepeatedButtonClick(event);
      }}
    >
      {children}
    </button>
  );
}
