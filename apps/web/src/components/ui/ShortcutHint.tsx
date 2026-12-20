import { Fragment } from 'react';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';
import { getRevealProgress, useHeldKeyTokens } from '../../subsystems/keybindings/reveal';
import {
  formatComboPart,
  getComboSeparator,
  getEffectiveCombo,
  parseSequenceCombo,
  tapComboParts,
  type CommandId,
} from '../../subsystems/keybindings/registry';
import { heldKeyToken } from '../../subsystems/keybindings/reveal';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { Kbd } from './Kbd';

interface ShortcutHintProps {
  commandId: CommandId;
  className?: string;
}

/**
 * Shortcut badge that stays hidden until the keys currently held down form a
 * prefix of the command's combo. Holding more keys narrows the reveal.
 */
export function ShortcutHint({ commandId, className = '' }: ShortcutHintProps) {
  const { t } = useI18n();
  const keybindings = useSettingsStore((s) => s.settings?.keybindings);
  const heldTokens = useHeldKeyTokens();
  const combo = getEffectiveCombo(commandId, keybindings);

  const sequence = parseSequenceCombo(combo);
  if (sequence) {
    // Reveal the whole sequence badge once the first step starts being pressed.
    const lead = sequence[0]!;
    const leadTap = tapComboParts(lead);
    const visible = leadTap
      ? heldTokens.includes(heldKeyToken(leadTap.key) ?? leadTap.key)
      : getRevealProgress(lead, heldTokens) > 0;
    return (
      <span
        aria-hidden={visible ? undefined : true}
        data-shortcut-visible={visible ? 'true' : 'false'}
        className={`pointer-events-none inline-flex items-center transition-opacity duration-150 ease-out ${
          visible ? 'opacity-100' : 'opacity-0'
        } ${className}`}
      >
        <Kbd>{formatComboLabel(combo, t)}</Kbd>
      </span>
    );
  }

  const tap = tapComboParts(combo);
  if (tap) {
    // Reveal the gesture badge while the first tap of that key is held.
    const visible = heldTokens.includes(heldKeyToken(tap.key) ?? tap.key);
    return (
      <span
        aria-hidden={visible ? undefined : true}
        data-shortcut-visible={visible ? 'true' : 'false'}
        className={`pointer-events-none inline-flex items-center transition-opacity duration-150 ease-out ${
          visible ? 'opacity-100' : 'opacity-0'
        } ${className}`}
      >
        <Kbd>{formatComboLabel(combo, t)}</Kbd>
      </span>
    );
  }

  if (!combo) return null;

  const parts = combo.split('+');
  const progress = getRevealProgress(combo, heldTokens);
  const visible = progress > 0;
  const separator = getComboSeparator();

  return (
    <span
      aria-hidden={visible ? undefined : true}
      data-shortcut-visible={visible ? 'true' : 'false'}
      className={`pointer-events-none inline-flex items-center transition-opacity duration-150 ease-out ${
        visible ? 'opacity-100' : 'opacity-0'
      } ${className}`}
    >
      <Kbd>
        {parts.map((part, i) => (
          <Fragment key={`${part}-${i}`}>
            {i > 0 && separator && <span className="opacity-50">{separator}</span>}
            <span className={i < progress ? 'font-semibold' : 'opacity-50'}>
              {formatComboPart(part)}
            </span>
          </Fragment>
        ))}
      </Kbd>
    </span>
  );
}
