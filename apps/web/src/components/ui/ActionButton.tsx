import type { ReactNode } from 'react';
import { useI18n } from '../../subsystems/i18n';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { Button, type ButtonProps } from './Button';
import type { FixedEditorShortcut } from './fixed-editor-shortcut';
import type { KbdVariant } from './Kbd';
import { ShortcutAffordance, ShortcutKeycap } from './ShortcutHint';
import { describeShortcutTrigger } from './shortcut-trigger-props';
import { Tooltip, type TooltipTrigger } from './Tooltip';

type Trigger = ReturnType<typeof describeShortcutTrigger>;

export interface ActionButtonProps extends Omit<ButtonProps, 'title'> {
  label: string;
  commandId?: string;
  scope?: string;
  fixedShortcut?: FixedEditorShortcut;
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
  label, commandId, scope, fixedShortcut, tooltip = true, description, disabled, shortcutDisabled,
  hintClassName, hintVariant, hintMode, trailing, trailingClassName, trailingFirst,
  onPointerEnter, onPointerLeave, onFocus, onBlur, children, ...props
}: ActionButtonProps) {
  const { t } = useI18n();
  const accessibleDescription = description ?? props['aria-description'];
  const unavailable = disabled || props['aria-disabled'] === true || props['aria-disabled'] === 'true';
  const suppressShortcut = unavailable || shortcutDisabled;
  const render = ({ title, ...trigger }: Trigger, hint?: ReactNode) => {
    const tail = trailingFirst ? <>{trailing}{hint}</> : <>{hint}{trailing}</>;
    const button = ({
      'data-tooltip-content': popupContent, onPointerEnter: enter, onPointerLeave: leave,
      onFocus: focus, onBlur: blur,
    }: TooltipTrigger) => (
      <Button {...props} disabled={disabled} {...trigger}
        title={undefined} data-tooltip-content={popupContent}
        onPointerEnter={e => { onPointerEnter?.(e); enter?.(e); }}
        onPointerLeave={e => { onPointerLeave?.(e); leave?.(e); }}
        onFocus={e => { onFocus?.(e); focus?.(e); }}
        onBlur={e => { onBlur?.(e); blur?.(e); }}>
        {children}{trailingClassName && (hint || trailing) ? <span className={trailingClassName}>{tail}</span> : tail}
      </Button>
    );
    return <Tooltip content={title ?? ''} decorative disabled={disabled}>{button}</Tooltip>;
  };
  if (commandId) return (
    <ShortcutAffordance commandId={commandId} scope={scope} label={label} description={accessibleDescription}
      tooltip={tooltip} disabled={suppressShortcut} className={hintClassName} variant={hintVariant} mode={hintMode}>
      {({ triggerProps, hint }) => render(triggerProps, hint)}
    </ShortcutAffordance>
  );
  const fixed = suppressShortcut ? undefined : fixedShortcut;
  const shortcutLabel = fixed ? formatComboLabel(fixed.combo, t) : undefined;
  // Local editor confirmations normally describe, not actively track, keys being edited.
  const hint = fixed && hintMode === 'always'
    ? <span aria-hidden="true" className={hintClassName}><ShortcutKeycap combo={fixed.combo} variant={hintVariant} /></span>
    : undefined;
  return render(describeShortcutTrigger(label, shortcutLabel, fixed?.ariaKeyshortcuts, accessibleDescription, {
    tooltip, shortcutCaption: t('kb.shortcutColumn'),
  }), hint);
}

export type IconButtonProps = Omit<ActionButtonProps, 'children' | 'size' | 'iconOnly'> & {
  icon: ReactNode;
  size?: NonNullable<ButtonProps['size']> | 'auto';
  tone?: 'neutral' | 'accent' | 'danger';
};

const iconSize = { xs: 'size-6 rounded-md', sm: 'size-7 rounded-md', md: 'size-8 rounded-lg', auto: 'rounded-md' };
const iconTone = {
  neutral: 'text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]',
  accent: 'text-[var(--accent)] enabled:hover:bg-[var(--accent-soft)]',
  danger: 'text-[var(--text-secondary)] enabled:hover:bg-rose-500/12 enabled:hover:text-rose-500 dark:enabled:hover:text-rose-300',
};

export function IconButton({
  icon, label, size = 'sm', tone, className = '', variant = 'plain', 'aria-pressed': pressed, ...props
}: IconButtonProps) {
  const selected = pressed === true || pressed === 'true';
  const positioned = /(?:^|\s)!?(?:absolute|fixed|sticky|static|relative)!?(?:\s|$)/.test(className);
  const interaction = 'inline-flex shrink-0 cursor-pointer items-center justify-center transition-colors ' +
    'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)] ' +
    'disabled:cursor-default disabled:opacity-35';
  const color = tone ? iconTone[tone] : variant === 'plain' ? iconTone[selected ? 'accent' : 'neutral'] : undefined;
  return <ActionButton {...props} variant={variant} label={label} aria-label={props['aria-label'] ?? label} aria-pressed={pressed}
    iconOnly className={[interaction, !positioned && 'relative', iconSize[size], color, selected && variant === 'plain' && 'bg-[var(--bg-active)]', className].filter(Boolean).join(' ')}>
    <span aria-hidden="true" className="inline-flex items-center justify-center">{icon}</span>
  </ActionButton>;
}
