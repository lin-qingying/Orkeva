import { Fragment, useLayoutEffect, useRef, type ReactNode } from 'react';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { isGestureModifier, parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import type { EffectiveKeybinding } from '../../subsystems/keybindings/keymap';
import { describeGestureLabel, formatComboLabel } from '../../subsystems/keybindings/label';
import { isMacPlatform } from '../../subsystems/keybindings/registry';
import { useHeldShortcutKeys } from '../../subsystems/keybindings/reveal';
import {
  invalidateShortcutPresentation, useShortcutPresentation,
} from '../../subsystems/keybindings/runtime';
import { projectHeldShortcutBindings, shortcutQualifications, type ShortcutQualification } from '../../subsystems/keybindings/shortcut-presentation';
import { Kbd, type KbdVariant } from './Kbd';
import { describeShortcutTrigger } from './shortcut-trigger-props';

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

/** The same semantic tokens, stages and phases in grouped hints or individual editor caps. */
export function ShortcutKeycap({ combo, className, variant, matched, layout = 'grouped', qualification }: {
  combo: string; className?: string; variant?: KbdVariant; matched?: readonly number[];
  layout?: 'grouped' | 'individual';
  qualification?: string;
}) {
  const { t } = useI18n();
  const gesture = describeGestureLabel(combo, t);
  if (!gesture) return null;
  const individual = layout === 'individual';
  // The remaining keys are instructions, not disabled controls. Preserve
  // full legibility while distinguishing only currently held keys.
  const content = <>
    {gesture.steps.map((tokens, stage) => <Fragment key={stage}>
      {stage > 0 && <span aria-hidden="true" className={individual ? 'px-0.5 text-[var(--text-secondary)]' : undefined}>{individual ? '→' : ' → '}</span>}
      {tokens.map((token, i) => {
        const held = stage === 0 && Boolean(matched?.includes(i));
        return <Fragment key={i}>
          {!individual && i > 0 && gesture.chordSeparator && <span>{gesture.chordSeparator}</span>}
          {individual ? <Kbd variant={variant} held={held} className="max-w-full h-auto! min-h-[18px] whitespace-normal! [overflow-wrap:anywhere]">{token}</Kbd> :
            <span className={held ? 'font-semibold text-[var(--text-primary)]' : undefined}>{token}</span>}
        </Fragment>;
      })}
    </Fragment>)}
    {gesture.phaseBadge && <span className={['ml-1 text-ui-10px', individual && 'max-w-full whitespace-normal [overflow-wrap:anywhere] text-[var(--text-secondary)]'].filter(Boolean).join(' ')}>{gesture.phaseBadge}</span>}
    {qualification && <span className={individual ? "ml-1 text-ui-10px text-[var(--text-secondary)]" : "ml-1 text-ui-10px"}>{qualification}</span>}
  </>;
  return individual
    ? <span className={`inline-flex min-w-0 max-w-full flex-wrap items-center gap-0.5 whitespace-nowrap ${className ?? ''}`} title={gesture.label}>{content}</span>
    : <Kbd className={className} variant={variant}>{content}</Kbd>;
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
    constraint === 'field' ? 'max-w-[min(12rem,calc(100cqw-8rem))]' : 'max-w-[calc(100vw-1rem)]';
  const offset = placement.startsWith('above') ? (constraint ? 'mb-0.5' : 'mb-1') :
    placement.startsWith('below') ? (constraint ? 'mt-0.5' : 'mt-1') :
    placement === 'before' ? (constraint ? 'mr-0.5' : 'mr-1') :
    placement === 'after' ? (constraint ? 'ml-0.5' : 'ml-1') : '';
  return 'absolute z-30 w-max overflow-hidden whitespace-nowrap ' + hintPositions[placement] + ' ' + width + (offset ? ' ' + offset : '');
}

type BadgeStyle = { className?: string; variant?: KbdVariant };
type BadgeProps = BadgeStyle & { reserve: EffectiveKeybinding; positioned?: boolean; reserveQualification?: string };

const qualificationKeys: Record<ShortcutQualification, readonly [TranslationKey, TranslationKey]> = {
  order: ['kb.qualificationOrder', 'kb.qualificationOrderShort'],
  release: ['kb.qualificationRelease', 'kb.qualificationReleaseShort'],
  modifierLast: ['kb.qualificationModifierLast', 'kb.qualificationModifierLastShort'],
  baseLast: ['kb.qualificationBaseLast', 'kb.qualificationBaseLastShort'],
  phase: ['kb.qualificationPhase', 'kb.qualificationPhaseShort'],
};
type QualificationIndex = ReadonlyMap<string, readonly EffectiveKeybinding[]>;
function qualificationText(index: QualificationIndex, binding: EffectiveKeybinding, t: ReturnType<typeof useI18n>['t'], compact: boolean) {
  return shortcutQualifications(index, binding).map(note => t(qualificationKeys[note][compact ? 1 : 0])).join('; ');
}

function ShortcutBadge({
  reserve, active, className = '', variant, matched, visible, positioned, qualification, reserveQualification,
}: BadgeProps & { active?: EffectiveKeybinding; matched?: readonly number[]; visible: boolean; qualification?: string }) {
  const binding = active ?? reserve;
  const alternate = binding.combo !== reserve.combo;
  const surface = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = surface.current;
    const window = node?.ownerDocument.defaultView;
    if (!positioned || !visible || !node || !window) return;
    // Shift just enough to keep edge-anchored chords inside the viewport. This
    // is a decorative out-of-flow surface; the control never moves.
    const fitEdge = () => {
      node.style.transform = '';
      const rect = node.getBoundingClientRect();
      const right = node.ownerDocument.documentElement.clientWidth - 4;
      const shift = rect.left < 4 ? 4 - rect.left : rect.right > right ? right - rect.right : 0;
      if (shift) node.style.transform = `translateX(${shift}px)`;
    };
    fitEdge();
    window.addEventListener('resize', fitEdge);
    return () => { window.removeEventListener('resize', fitEdge); node.style.transform = ''; };
  }, [positioned, visible, binding.combo, className, qualification, reserveQualification]);
  const fitLine = positioned
    ? 'max-w-full h-auto! flex-wrap whitespace-normal! [overflow-wrap:anywhere] ' + (variant === 'compact' ? 'min-h-4' : 'min-h-[18px]')
    : undefined;
  return <span
    ref={surface}
    aria-hidden="true"
    data-shortcut-command={binding.commandId}
    data-shortcut-scope={binding.scope}
    data-shortcut-visible={visible ? 'true' : 'false'}
    data-shortcut-binding={binding.id}
    className={'pointer-events-none inline-flex items-center transition-opacity duration-150 ease-out motion-reduce:transition-none ' +
      (visible ? 'opacity-100 ' : 'opacity-0 ') + className}
  >
    {/* Anchored hints are already outside layout. Size them from the actual
        gesture, never from a possibly shorter, invisible primary binding. */}
    {positioned || !alternate
      ? <ShortcutKeycap combo={binding.combo} variant={variant} matched={matched} className={fitLine} qualification={active ? qualification : reserveQualification} />
      : <span className="relative inline-flex">
        <ShortcutKeycap combo={reserve.combo} variant={variant} className="invisible" qualification={reserveQualification} />
        <ShortcutKeycap combo={binding.combo} variant={variant}
          className="absolute right-0 top-0 z-10 w-max" matched={matched} qualification={qualification} />
      </span>}
  </span>;
}

const noCandidates: readonly EffectiveKeybinding[] = [];

function HeldShortcutBadge({ ranked, commandId, scope, platform, activeIndex, ...props }: BadgeProps & {
  ranked: readonly EffectiveKeybinding[]; commandId: string; scope?: string; platform: 'mac' | 'other'; activeIndex: QualificationIndex;
}) {
  const held = useHeldShortcutKeys();
  const { t } = useI18n();
  const candidate = projectHeldShortcutBindings(ranked, held, platform).get(commandId)
    ?.find(({ binding }) => !scope || binding.scope === scope);
  return candidate
    ? <ShortcutBadge {...props} active={candidate.binding} matched={candidate.matched} qualification={qualificationText(activeIndex, candidate.binding, t, true)} visible />
    : <ShortcutBadge {...props} visible={false} />;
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
  const presentation = useShortcutPresentation();
  // Local consumers can change command enablement even without changing store
  // state (e.g. a selection inside a mounted picker). This is coalesced globally.
  useLayoutEffect(() => { invalidateShortcutPresentation(); });
  const { t } = useI18n();
  const discover = mode === 'always';
  const scoped = (bindings: readonly EffectiveKeybinding[] | undefined) => scope && bindings
    ? bindings.filter(binding => binding.scope === scope) : bindings ?? noCandidates;
  const index = discover ? presentation.discovery : presentation.active;
  const alternatives = scoped(index.get(commandId));
  const reserve = disabled ? undefined : scoped(presentation.configured.get(commandId))[0] ?? alternatives[0];
  const binding = disabled ? undefined : alternatives[0];
  const qualification = binding ? qualificationText(index, binding, t, false) : '';
  const reserveQualification = reserve ? qualificationText(index, reserve, t, true) : '';
  const shortcutLabel = binding ? [formatComboLabel(binding.combo, t), qualification].filter(Boolean).join('; ') : undefined;
  // ARIA's single-chord syntax cannot express the reported order or wait.
  const aria = binding && !qualification ? shortcutAriaKeyshortcuts(binding.combo, platform) : undefined;
  const triggerProps = describeShortcutTrigger(label, shortcutLabel, aria, description, {
    title, tooltip, shortcutCaption: t('kb.shortcutColumn'),
  });
  const hintClass = [shortcutHintPlacementClass(placement, constraint), className].filter(Boolean).join(' ');
  const hint = discover
    ? binding && <ShortcutBadge reserve={binding} positioned={Boolean(placement)} className={hintClass} variant={variant} reserveQualification={reserveQualification} visible />
    : reserve && <HeldShortcutBadge reserve={reserve} ranked={presentation.ranked} activeIndex={index} reserveQualification={reserveQualification} commandId={commandId} scope={scope} platform={platform} positioned={Boolean(placement)} className={hintClass} variant={variant} />;
  return children({ triggerProps, hint });
}
