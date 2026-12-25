import type { Ref } from 'react';
import { Button } from './Button';
import { useFieldControlLabels } from './field-control-labels';

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** A pending acknowledgement keeps focus and the confirmed checked value. */
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

export function Switch({
  checked, onChange, disabled = false, busy = false, ref,
  'aria-label': label,
  'aria-labelledby': labelledBy,
  'aria-describedby': describedBy,
}: SwitchProps) {
  const field = useFieldControlLabels();
  return (
    <Button
      ref={ref}
      variant="plain"
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy ?? (label ? undefined : field.labelledBy)}
      aria-describedby={describedBy ?? field.describedBy}
      disabled={disabled}
      aria-busy={busy || undefined}
      aria-disabled={busy || undefined}
      onClick={() => { if (!busy && !disabled) onChange(!checked); }}
      style={{
        backgroundColor: checked ? 'var(--accent)' : 'var(--switch-off-bg)',
      }}
      className="relative inline-flex h-[20px] w-[36px] shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45 aria-disabled:cursor-wait aria-disabled:opacity-60"
    >
      <span aria-hidden="true"
        className={`inline-block h-[16px] w-[16px] rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.28)] transition-transform duration-150 ${
          checked ? 'translate-x-[16px]' : 'translate-x-0'
        }`}
      />
    </Button>
  );
}
