import type { ReactNode } from 'react';
import { Button, type ButtonProps } from './Button';
import type { KbdVariant } from './Kbd';
import { ShortcutAffordance } from './ShortcutHint';
import { describeShortcutTrigger } from './shortcut-trigger-props';
import { Tooltip } from './Tooltip';

type Trigger = ReturnType<typeof describeShortcutTrigger>;

export interface ActionButtonProps extends Omit<ButtonProps, 'title'> {
  label: string;
  commandId?: string;
  scope?: string;
  tooltip?: boolean;
  description?: string;
  shortcutDisabled?: boolean;
  hintClassName?: string;
  hintVariant?: KbdVariant;
  hintMode?: 'held' | 'always';
  trailing?: ReactNode;
  trailingClassName?: string;
  trailingFirst?: boolean;
}

/** The action owns one native button; tooltip and shortcuts are internal composition. */
export function ActionButton({
  label, commandId, scope, tooltip = true, description, disabled, shortcutDisabled,
  hintClassName, hintVariant, hintMode, trailing, trailingClassName, trailingFirst,
  onMouseEnter, onMouseLeave, onFocus, onBlur, children, ...props
}: ActionButtonProps) {
  const accessibleDescription = description ?? props['aria-description'];
  const render = ({ title, ...trigger }: Trigger, hint?: ReactNode) => {
    const tail = trailingFirst ? <>{trailing}{hint}</> : <>{hint}{trailing}</>;
    const button = ({
      'aria-describedby': tooltipDescription, title: titleForButton, onMouseEnter: enter, onMouseLeave: leave,
      onFocus: focus, onBlur: blur,
    }: Pick<ButtonProps, 'title' | 'aria-describedby' | 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur'>) => (
      <Button disabled={disabled} {...props} {...trigger}
        title={titleForButton}
        aria-describedby={[props['aria-describedby'], tooltipDescription].filter(Boolean).join(' ') || undefined}
        onMouseEnter={e => { onMouseEnter?.(e); enter?.(e); }}
        onMouseLeave={e => { onMouseLeave?.(e); leave?.(e); }}
        onFocus={e => { onFocus?.(e); focus?.(e); }}
        onBlur={e => { onBlur?.(e); blur?.(e); }}>
        {children}{trailingClassName ? <span className={trailingClassName}>{tail}</span> : tail}
      </Button>
    );
    return title ? <Tooltip content={title}>{button}</Tooltip> : button({});
  };
  return commandId ? (
    <ShortcutAffordance commandId={commandId} scope={scope} label={label} description={accessibleDescription}
      tooltip={tooltip} disabled={disabled || shortcutDisabled} className={hintClassName} variant={hintVariant} mode={hintMode}>
      {({ triggerProps, hint }) => render(triggerProps, hint)}
    </ShortcutAffordance>
  ) : render(describeShortcutTrigger(label, undefined, undefined, accessibleDescription, { tooltip }));
}

type IconButtonProps = Omit<ActionButtonProps, 'children'> & { icon: ReactNode };

export function IconButton({
  icon, label, className, variant = 'plain', 'aria-pressed': pressed, ...props
}: IconButtonProps) {
  return <ActionButton variant={variant} label={label} aria-label={label} aria-pressed={pressed} className={className ??
    ('relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] ' +
    'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:opacity-35 ' +
    (pressed === true || pressed === 'true' ? 'bg-[var(--bg-active)] text-[var(--accent)]' : ''))} {...props}>
    <span aria-hidden="true" className="inline-flex items-center justify-center">{icon}</span>
  </ActionButton>;
}
