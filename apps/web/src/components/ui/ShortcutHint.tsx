import { Fragment, useMemo, type ReactNode } from 'react';
import { useI18n } from '../../subsystems/i18n';
import { selectShortcutBindings } from '../../subsystems/keybindings/candidate-selection';
import { FILE_PICKER_SCOPE, isFilePickerShortcut } from '../../subsystems/keybindings/file-picker-shortcut-definitions';
import { parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import type { EffectiveKeybinding } from '../../subsystems/keybindings/keymap';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { formatComboPart, getComboSeparator } from '../../subsystems/keybindings/registry';
import { getHeldShortcutProgress, useHeldShortcutKeys } from '../../subsystems/keybindings/reveal';
import {
  currentWorkbenchShortcutContext, preferredShortcutBindings, shortcutCommands, useEffectiveShortcutBindings,
} from '../../subsystems/keybindings/runtime';
import { Kbd, type KbdVariant } from './Kbd';
import { Tooltip } from './Tooltip';

export function useShortcutLabels(scope?: string): (commandId: string) => string | undefined {
  const bindings = useEffectiveShortcutBindings();
  const preferred = useMemo(() => preferredShortcutBindings(bindings, scope), [bindings, scope]);
  const { t } = useI18n();
  return commandId => {
    const binding = preferred.get(commandId);
    return binding ? formatComboLabel(binding.combo, t) : undefined;
  };
}

export function useShortcutTitles(scope?: string): (commandId: string, label: string) => string {
  const labelFor = useShortcutLabels(scope);
  return (commandId, label) => {
    const key = labelFor(commandId);
    return key ? label + ' (' + key + ')' : label;
  };
}

export function ShortcutTooltip({ commandId, scope, content, children }: {
  commandId: string; scope?: string; content: string; children: ReactNode;
}) {
  const title = useShortcutTitles(scope);
  return <Tooltip content={title(commandId, content)}>{children}</Tooltip>;
}

/** Raw shortcut presentation for palettes, sequence hints and non-editor keycap labels. */
export function ShortcutKeycap({ combo, className, variant, progress = -1 }: {
  combo: string; className?: string; variant?: KbdVariant; progress?: number;
}) {
  const { t } = useI18n();
  const expression = parseGestureExpression(combo);
  if (!expression) return null;
  const parts = expression.kind === 'down' ? expression.chord.tokens : undefined;
  const separator = getComboSeparator();
  return <Kbd className={className} variant={variant}>
    {!parts ? formatComboLabel(combo, t) : parts.map((part, i) => <Fragment key={part}>
      {i > 0 && separator && <span className={progress > 0 ? 'opacity-50' : ''}>{separator}</span>}
      <span className={progress > 0 ? i < progress ? 'font-semibold' : 'opacity-50' : ''}>
        {formatComboPart(part)}
      </span>
    </Fragment>)}
  </Kbd>;
}

interface ShortcutHintProps {
  commandId: string;
  scope?: string;
  className?: string;
  variant?: KbdVariant;
  mode?: 'held' | 'always';
}

type BadgeProps = Pick<ShortcutHintProps, 'className' | 'variant'> & { binding: EffectiveKeybinding };

function ShortcutBadge({ binding, className = '', variant, progress, visible }: BadgeProps & { progress: number; visible: boolean }) {
  return <span
    aria-hidden="true"
    data-shortcut-command={binding.commandId}
    data-shortcut-scope={binding.scope}
    data-shortcut-visible={visible ? 'true' : 'false'}
    className={'pointer-events-none inline-flex items-center transition-opacity duration-150 ease-out motion-reduce:transition-none ' +
      (visible ? 'opacity-100 ' : 'opacity-0 ') + className}
  ><ShortcutKeycap combo={binding.combo} variant={variant} progress={progress} /></span>;
}

function HeldShortcutBadge(props: BadgeProps) {
  const held = useHeldShortcutKeys();
  const progress = getHeldShortcutProgress(props.binding.combo, held);
  let visible = false;
  if (progress > 0) {
    const context = currentWorkbenchShortcutContext();
    // Mirror the workbench's exclusive filter: an extension cannot borrow
    // the picker scope even if it installs a matching binding.
    if (!context.values.filePickerOpen || props.binding.scope === FILE_PICKER_SCOPE && isFilePickerShortcut(props.binding.commandId)) {
      visible = selectShortcutBindings([props.binding], context,
        binding => shortcutCommands.isEnabled(binding.commandId, context, binding.args)).active.length > 0;
    }
  }
  return <ShortcutBadge {...props} progress={visible ? progress : -1} visible={visible} />;
}

/** Passive by default: use a stable or absolute slot and expose shortcut text via a shared tooltip. */
export function ShortcutHint({ commandId, scope, mode = 'held', className, variant }: ShortcutHintProps) {
  const bindings = useEffectiveShortcutBindings();
  const binding = useMemo(() => preferredShortcutBindings(bindings, scope).get(commandId), [bindings, commandId, scope]);
  if (!binding) return null;
  return mode === 'always'
    ? <ShortcutBadge binding={binding} className={className} variant={variant} progress={-1} visible />
    : <HeldShortcutBadge binding={binding} className={className} variant={variant} />;
}
