import { useId, type ComponentProps } from 'react';
import { Input } from './Input';
import { useFieldControlLabels } from './field-control-labels';
import { parseIntegerDraft, type IntegerRules, type NumericDraft } from './numeric-draft';
import { useI18n } from '../../subsystems/i18n';

type Props = Omit<ComponentProps<typeof Input>, 'type' | 'value' | 'onChange' | 'onInput' | 'min' | 'max' | 'step'> &
  IntegerRules & { draft: NumericDraft; onDraftChange: (next: NumericDraft) => void };

/** Complete input draft + shared, linked validation; the owning consumer
 * determines when an admissible value is committed to its own authority. */
export function NumberInput({ min, max, optional, draft, onDraftChange, ...input }: Props) {
  const { t } = useI18n();
  const { describedBy } = useFieldControlLabels();
  const errorId = useId();
  const invalid = !parseIntegerDraft(draft, { min, max, optional }).valid;
  const description = [input['aria-describedby'] ?? describedBy, invalid ? errorId : undefined].filter(Boolean).join(' ');
  // Native input fires even when value stays empty but badInput changes.
  return <div className="min-w-0 w-full">
    <Input {...input} type="number" min={min} max={max} step={1} value={draft.text}
      aria-invalid={invalid || undefined}
      aria-describedby={description || undefined}
      onInput={event => onDraftChange({ text: event.currentTarget.value, badInput: event.currentTarget.validity.badInput })}
    />
    {invalid && <div id={errorId} role="alert" className="mt-1 break-words text-ui-11px text-rose-600 dark:text-rose-300">
      {t(optional ? 'common.optionalIntegerRange' : 'common.integerRange', { min, max })}
    </div>}
  </div>;
}
