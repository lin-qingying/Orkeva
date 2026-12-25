import type { ComponentPropsWithRef, ReactNode } from 'react';
import { useI18n } from '../../subsystems/i18n';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { Button, type ButtonProps } from './Button';
import type { FixedEditorShortcut } from './fixed-editor-shortcut';
import type { KbdVariant } from './Kbd';
import { ShortcutAffordance, ShortcutKeycap, shortcutHintPlacementClass, type ShortcutHintPlacement } from './ShortcutHint';
import { describeShortcutTrigger } from './shortcut-trigger-props';
import { Tooltip, type TooltipTrigger } from './Tooltip';
import './action-button.css';

type Trigger = ReturnType<typeof describeShortcutTrigger>;

export interface ActionButtonProps extends Omit<ButtonProps, 'title' | 'children'> {
  label: string;
  /** Ordinary labeled actions may supply a decorative icon without composing it in feature JSX. */
  icon?: ReactNode;
  iconPosition?: 'before' | 'after';
  children?: ReactNode;
  commandId?: string;
  scope?: string;
  fixedShortcut?: FixedEditorShortcut;
  tooltip?: boolean;
  /** Optional 32px coarse-pointer layout; icon actions already have a 24px minimum. */
  touchTarget?: 'comfortable';
  description?: string;
  /** Additional visible hover detail, also exposed without repeating the accessible name. */
  tooltipDetail?: string;
  shortcutDisabled?: boolean;
  hintClassName?: string;
  hintPlacement?: ShortcutHintPlacement;
  hintConstraint?: 'picker' | 'field';
  hintVariant?: KbdVariant;
  hintMode?: 'held' | 'always';
  trailing?: ReactNode;
  trailingClassName?: string;
  trailingFirst?: boolean;
}

/** The action owns one native button; tooltip and shortcuts are internal composition. */
export function ActionButton({
  label, icon, iconPosition = 'before', commandId, scope, fixedShortcut, tooltip = true, description, tooltipDetail, disabled, shortcutDisabled,
  hintClassName, hintPlacement, hintConstraint, hintVariant, hintMode, trailing, trailingClassName, trailingFirst, touchTarget, className,
  onPointerEnter, onPointerLeave, onFocus, onBlur, iconOnly, children, ...props
}: ActionButtonProps) {
  const { t } = useI18n();
  const accessibleDescription = [...new Set([description ?? props['aria-description'], tooltipDetail].filter(Boolean))].join('. ') || undefined;
  const tooltipLabel = tooltipDetail ? label + ' · ' + tooltipDetail : label;
  const unavailable = disabled || props['aria-disabled'] === true || props['aria-disabled'] === 'true';
  const suppressShortcut = unavailable || shortcutDisabled;
  const render = ({ title, ...trigger }: Trigger, hint?: ReactNode) => {
    const tail = trailingFirst ? <>{trailing}{hint}</> : <>{hint}{trailing}</>;
    const button = ({
      'data-tooltip-content': popupContent, onPointerEnter: enter, onPointerLeave: leave,
      onFocus: focus, onBlur: blur,
    }: TooltipTrigger) => (
      <Button {...props} iconOnly={iconOnly} disabled={disabled} {...trigger}
        className={['orkeva-action-button', className].filter(Boolean).join(' ')} data-action-touch-target={touchTarget ?? (iconOnly ? 'minimum' : undefined)}
        title={undefined} data-tooltip-content={popupContent}
        onPointerEnter={e => { onPointerEnter?.(e); enter?.(e); }}
        onPointerLeave={e => { onPointerLeave?.(e); leave?.(e); }}
        onFocus={e => { onFocus?.(e); focus?.(e); }}
        onBlur={e => { onBlur?.(e); blur?.(e); }}>
        {iconPosition === 'before' && icon ? iconGlyph(icon) : null}
        {children === undefined ? (!iconOnly && <span>{label}</span>) : children}
        {iconPosition === 'after' && icon ? iconGlyph(icon) : null}
        {trailingClassName && (hint || trailing) ? <span className={trailingClassName}>{tail}</span> : tail}
      </Button>
    );
    return <Tooltip content={title ?? ''} decorative disabled={disabled}>{button}</Tooltip>;
  };
  if (commandId) return (
    <ShortcutAffordance commandId={commandId} scope={scope} label={tooltipLabel} description={accessibleDescription}
      tooltip={tooltip} disabled={suppressShortcut} className={hintClassName} placement={hintPlacement} constraint={hintConstraint} variant={hintVariant} mode={hintMode}>
      {({ triggerProps, hint }) => render(triggerProps, hint)}
    </ShortcutAffordance>
  );
  const fixed = suppressShortcut ? undefined : fixedShortcut;
  const shortcutLabel = fixed ? formatComboLabel(fixed.combo, t) : undefined;
  // Editor-owned modifier feedback uses the same keycaps as command buttons; no global editable-input listening.
  const hint = fixed && (hintMode === 'always' || fixed.matched?.length)
    ? <span aria-hidden="true" className={['pointer-events-none', shortcutHintPlacementClass(hintPlacement, hintConstraint), hintClassName].filter(Boolean).join(' ')}><ShortcutKeycap combo={fixed.combo} variant={hintVariant} matched={fixed.matched} /></span>
    : undefined;
  return render(describeShortcutTrigger(tooltipLabel, shortcutLabel, fixed?.ariaKeyshortcuts, accessibleDescription, {
    tooltip, shortcutCaption: t('kb.shortcutColumn'),
  }), hint);
}

export type IconButtonProps = Omit<ActionButtonProps, 'children' | 'size' | 'iconOnly' | 'icon' | 'iconPosition'> & {
  icon: ReactNode;
  size?: NonNullable<ButtonProps['size']>;
  /** Show all the time on touch/hybrid; on mouse, reveal from a ContextActionGroup. */
  visibility?: 'always' | 'contextual';
  tone?: 'neutral' | 'accent' | 'danger';
};

const iconSize = { xs: 'size-6 rounded-md', sm: 'size-7 rounded-md', md: 'size-8 rounded-lg', auto: 'rounded-md' };
const iconSurface = 'inline-flex shrink-0 cursor-pointer items-center justify-center transition-colors';
const iconGlyph = (icon: ReactNode) => <span aria-hidden="true" className="inline-flex shrink-0 items-center justify-center">{icon}</span>;
const iconTone = {
  neutral: 'text-[var(--text-secondary)] enabled:hover:bg-[var(--bg-hover)] enabled:hover:text-[var(--text-primary)]',
  accent: 'text-[var(--accent)] enabled:hover:bg-[var(--accent-soft)]',
  danger: 'text-[var(--text-secondary)] enabled:hover:bg-rose-500/12 enabled:hover:text-rose-500 dark:enabled:hover:text-rose-300',
};

/**
 * Contains a row or thumbnail and its actions. Real controls keep their own
 * layout area, accessible name, focus and activation semantics.
 */
export function ContextActionGroup(props: ComponentPropsWithRef<'div'>) {
  return <div {...props} data-context-actions="" />;
}

export function IconButton({
  icon, label, size = 'sm', tone, className = '', variant = 'plain', visibility = 'always', touchTarget, 'aria-pressed': pressed, ...props
}: IconButtonProps) {
  const selected = pressed === true || pressed === 'true';
  const positioned = /(?:^|\s)!?(?:absolute|fixed|sticky|static|relative)!?(?:\s|$)/.test(className);
  const interaction = iconSurface + ' disabled:cursor-default disabled:opacity-35';
  const color = tone ? iconTone[tone] : variant === 'plain' ? iconTone[selected ? 'accent' : 'neutral'] : undefined;
  return <ActionButton {...props} variant={variant} label={label} aria-label={props['aria-label'] ?? label} aria-pressed={pressed}
    iconOnly touchTarget={visibility === 'contextual' ? 'comfortable' : touchTarget}
    data-contextual-action={visibility === 'contextual' ? '' : undefined} className={[interaction, !positioned && 'relative', iconSize[size], color, selected && variant === 'plain' && 'bg-[var(--bg-active)]', className].filter(Boolean).join(' ')}>
    {iconGlyph(icon)}
  </ActionButton>;
}

/** A native link action: preserve href/download, without pretending it is a button or shortcut. */
export function IconActionLink({
  label, icon, className, size = 'xs', onPointerEnter, onPointerLeave, onFocus, onBlur, ...props
}: Omit<ComponentPropsWithRef<'a'>, 'title' | 'children'> & {
  label: string; icon: ReactNode; size?: NonNullable<ButtonProps['size']>;
}) {
  return <Tooltip content={label} decorative>
    {trigger => <a {...props} aria-label={props['aria-label'] ?? label}
      className={['orkeva-action-button', iconSurface, iconSize[size], 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]', className].filter(Boolean).join(' ')}
      data-action-touch-target="comfortable" data-tooltip-content={trigger['data-tooltip-content']}
      onPointerEnter={event => { onPointerEnter?.(event); trigger.onPointerEnter?.(event); }}
      onPointerLeave={event => { onPointerLeave?.(event); trigger.onPointerLeave?.(event); }}
      onFocus={event => { onFocus?.(event); trigger.onFocus?.(event); }}
      onBlur={event => { onBlur?.(event); trigger.onBlur?.(event); }}>
      {iconGlyph(icon)}
    </a>}
  </Tooltip>;
}
