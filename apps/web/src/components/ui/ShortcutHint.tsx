import { Fragment, useMemo, type ReactNode } from 'react';
import { useI18n } from '../../subsystems/i18n';
import { isDefinitelySystemReserved, selectShortcutBindings } from '../../subsystems/keybindings/candidate-selection';
import { compileWhen } from '../../subsystems/keybindings/context';
import { FILE_PICKER_SCOPE, isFilePickerShortcut } from '../../subsystems/keybindings/file-picker-shortcut-definitions';
import { isGestureModifier, parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import type { EffectiveKeybinding } from '../../subsystems/keybindings/keymap';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { formatComboPart, getComboSeparator, isMacPlatform } from '../../subsystems/keybindings/registry';
import { getHeldShortcutMatch, useHeldShortcutKeys } from '../../subsystems/keybindings/reveal';
import {
  currentWorkbenchShortcutContext, shortcutCommands, useEffectiveShortcutBindings,
} from '../../subsystems/keybindings/runtime';
import { Kbd, type KbdVariant } from './Kbd';
import { describeShortcutTrigger } from './shortcut-trigger-props';

function useCommandBindings(commandId: string, scope: string | undefined, platform: 'mac' | 'other') {
  const bindings = useEffectiveShortcutBindings();
  return useMemo(() => bindings.filter(binding =>
    binding.commandId === commandId && (!scope || binding.scope === scope) && displayableBinding(binding, platform))
    .sort((a, b) => Number(b.id === commandId) - Number(a.id === commandId) || b.sourceRank - a.sourceRank),
  [bindings, commandId, platform, scope]);
}

function displayableBinding(binding: EffectiveKeybinding | undefined, platform: 'mac' | 'other') {
  if (!binding || isDefinitelySystemReserved(binding.combo, platform)) return undefined;
  const gesture = parseGestureExpression(binding.combo);
  if (!gesture) return undefined;
  if (binding.scope === FILE_PICKER_SCOPE) {
    if (!isFilePickerShortcut(binding.commandId)) return undefined;
    // The picker reserves bare Tab/Shift+Tab for native focus traversal, not
    // command dispatch, even if old/imported settings list it as an assignment.
    const steps = gesture.kind === 'tap' ? [[gesture.token]] : gesture.kind === 'sequence'
      ? gesture.steps.map(step => step.tokens) : [gesture.chord.tokens];
    if (steps.some(tokens => tokens.some(token => token === 'Tab' || token === 'Code:Tab') &&
        !tokens.some(token => isGestureModifier(token) && !/Shift/.test(token)))) return undefined;
  } else if (isFilePickerShortcut(binding.commandId)) {
    return undefined;
  }
  return binding;
}

/** ARIA's shortcut syntax describes one logical chord; do not imply a sequence, side, phase, or position. */
export function shortcutAriaKeyshortcuts(combo: string, platform: 'mac' | 'other'): string | undefined {
  const gesture = parseGestureExpression(combo);
  if (gesture?.kind !== 'down') return undefined;
  const mods = new Set<string>();
  let base: string | undefined;
  for (const token of gesture.chord.tokens) {
    if (isGestureModifier(token)) {
      const name = token === 'Mod' ? platform === 'mac' ? 'Meta' : 'Control' :
        token === 'Ctrl' ? 'Control' : token;
      if (!['Alt', 'Control', 'Meta', 'Shift'].includes(name) || mods.has(name)) return undefined;
      mods.add(name);
    } else {
      if (base !== undefined || /^(?:Code:|Mouse:|Numpad)/.test(token)) return undefined;
      base = token === 'GreaterThan' ? '>' : token;
    }
  }
  return base ? [...mods, base].join('+') : undefined;
}

/** Raw shortcut presentation for palettes, sequence hints and non-editor keycap labels. */
export function ShortcutKeycap({ combo, className, variant, matched }: {
  combo: string; className?: string; variant?: KbdVariant; matched?: readonly number[];
}) {
  const { t } = useI18n();
  const expression = parseGestureExpression(combo);
  if (!expression) return null;
  const parts = expression.kind === 'down' ? expression.chord.tokens : undefined;
  const separator = getComboSeparator();
  return <Kbd className={className} variant={variant}>
    {!parts ? formatComboLabel(combo, t) : parts.map((part, i) => <Fragment key={part}>
      {i > 0 && separator && <span className={matched ? 'opacity-50' : ''}>{separator}</span>}
      <span className={matched ? matched.includes(i) ? 'font-semibold' : 'opacity-50' : ''}>
        {formatComboPart(part)}
      </span>
    </Fragment>)}
  </Kbd>;
}

export type ShortcutHintPlacement =
  'above-start' | 'above-end' | 'below-start' | 'below-end' | 'before' | 'after' | 'row-end';
export type ShortcutHintConstraint = 'picker' | 'field';

const hintPositions: Record<ShortcutHintPlacement, string> = {
  'above-start': 'bottom-full left-0',
  'above-end': 'bottom-full right-0',
  'below-start': 'top-full left-0',
  'below-end': 'top-full right-0',
  before: 'right-full top-1/2 -translate-y-1/2',
  after: 'left-full top-1/2 -translate-y-1/2',
  'row-end': 'right-4 top-1/2 -translate-y-1/2',
};

/** Position a badge without altering the trigger's measured width or height. */
export function shortcutHintPlacementClass(placement?: ShortcutHintPlacement, constraint?: ShortcutHintConstraint) {
  if (!placement) return '';
  const width = constraint === 'picker' ? 'max-w-[min(12rem,calc(100cqw-3rem))]' :
    constraint === 'field' ? 'max-w-[min(12rem,calc(100cqw-8rem))]' : 'max-w-48';
  const offset = placement.startsWith('above') ? (constraint ? 'mb-0.5' : 'mb-1') :
    placement.startsWith('below') ? (constraint ? 'mt-0.5' : 'mt-1') :
    placement === 'before' ? (constraint ? 'mr-0.5' : 'mr-1') :
    placement === 'after' ? (constraint ? 'ml-0.5' : 'ml-1') : '';
  return 'absolute z-30 overflow-hidden whitespace-nowrap ' + hintPositions[placement] + ' ' + width + (offset ? ' ' + offset : '');
}

type BadgeStyle = { className?: string; variant?: KbdVariant };
type BadgeProps = BadgeStyle & { reserve: EffectiveKeybinding };

function ShortcutBadge({
  reserve, active, className = '', variant, matched, visible,
}: BadgeProps & { active?: EffectiveKeybinding; matched?: readonly number[]; visible: boolean }) {
  const binding = active ?? reserve;
  const alternate = binding.combo !== reserve.combo;
  return <span
    aria-hidden="true"
    data-shortcut-command={binding.commandId}
    data-shortcut-scope={binding.scope}
    data-shortcut-visible={visible ? 'true' : 'false'}
    data-shortcut-binding={binding.id}
    className={'pointer-events-none inline-flex items-center transition-opacity duration-150 ease-out motion-reduce:transition-none ' +
      (visible ? 'opacity-100 ' : 'opacity-0 ') + className}
  >
    <span className="relative inline-flex">
      <ShortcutKeycap combo={reserve.combo} variant={variant} className={alternate ? 'invisible' : undefined}
        matched={alternate ? undefined : matched} />
      {alternate && <ShortcutKeycap combo={binding.combo} variant={variant} className="absolute right-0 top-0" matched={matched} />}
    </span>
  </span>;
}

function HeldShortcutBadge({ alternatives, ...props }: BadgeProps & { alternatives: readonly EffectiveKeybinding[] }) {
  const held = useHeldShortcutKeys();
  if (held.length) {
    const context = currentWorkbenchShortcutContext();
    if (context) {
      const owned = context.values.filePickerOpen
        ? alternatives.filter(binding => binding.scope === FILE_PICKER_SCOPE && isFilePickerShortcut(binding.commandId))
        : alternatives;
      for (const binding of selectShortcutBindings(owned, context,
        candidate => shortcutCommands.isEnabled(candidate.commandId, context, candidate.args)).active) {
        const matched = getHeldShortcutMatch(binding.combo, held);
        if (matched) return <ShortcutBadge {...props} active={binding} matched={matched} visible />;
      }
    }
  }
  return <ShortcutBadge {...props} visible={false} />;
}

function describedBinding(alternatives: readonly EffectiveKeybinding[], discover: boolean) {
  const preferred = alternatives[0];
  if (!preferred || discover) return preferred;
  const context = currentWorkbenchShortcutContext();
  const inContext = context ? alternatives.filter(binding => context.scopes.includes(binding.scope)) : [];
  // An unfocused control advertises the configured binding for its own scope.
  // When the scope is known, don't advertise a false condition or disabled command.
  if (!context || !inContext.length) return preferred;
  return inContext.find(binding => {
    if (shortcutCommands.get(binding.commandId) &&
        !shortcutCommands.isEnabled(binding.commandId, context, binding.args)) return false;
    try { return !binding.when || compileWhen(binding.when).test(context.values); }
    catch { return false; }
  });
}

type TriggerProps = ReturnType<typeof describeShortcutTrigger>;
interface ShortcutAffordanceProps extends BadgeStyle {
  placement?: ShortcutHintPlacement;
  constraint?: ShortcutHintConstraint;
  commandId: string;
  scope?: string;
  mode?: 'held' | 'always';
  label: string;
  disabled?: boolean;
  tooltip?: boolean;
  /** Preserve a native title that communicates other data, e.g. the full path of a row. */
  title?: string;
  description?: string;
  children: (slots: { triggerProps: TriggerProps; hint: ReactNode }) => ReactNode;
}

/**
 * One command binding supplies a control's native title, accessible metadata
 * and optional visual hint. This component adds no DOM or layout wrapper.
 */
export function ShortcutAffordance({
  commandId, scope, label, disabled, tooltip = true, title, description, children, mode, className, variant, placement, constraint,
}: ShortcutAffordanceProps) {
  const platform = isMacPlatform() ? 'mac' : 'other';
  const alternatives = useCommandBindings(commandId, scope, platform);
  const { t } = useI18n();
  const discover = mode === 'always';
  const reserve = disabled ? undefined : alternatives[0];
  const binding = reserve ? describedBinding(alternatives, discover) : undefined;
  const shortcutLabel = binding ? formatComboLabel(binding.combo, t) : undefined;
  const aria = binding ? shortcutAriaKeyshortcuts(binding.combo, platform) : undefined;
  const triggerProps = describeShortcutTrigger(label, shortcutLabel, aria, description, {
    title, tooltip, shortcutCaption: t('kb.shortcutColumn'),
  });
  const hintClass = [shortcutHintPlacementClass(placement, constraint), className].filter(Boolean).join(' ');
  const hint = reserve ? discover
    ? <ShortcutBadge reserve={reserve} className={hintClass} variant={variant} visible />
    : <HeldShortcutBadge reserve={reserve} alternatives={alternatives} className={hintClass} variant={variant} />
    : null;
  return children({ triggerProps, hint });
}
