import { ActionButton } from './ActionButton';
import { useFieldControlLabels } from './field-control-labels';

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  options: Array<SegmentedOption<T>>;
  onChange: (value: T) => void;
  ariaLabel?: string;
  /** Keep the confirmed selection and focus while its acknowledgement is pending. */
  busy?: boolean;
  /** Shared selection semantics; only the track and spacing differ by surface. */
  appearance?: 'field' | 'compact' | 'chips';
  /** Permit a toolbar group to reflow instead of clipping adjacent controls. */
  wrap?: boolean;
  touchTarget?: 'comfortable';
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  busy = false,
  appearance = 'field',
  wrap = false,
  touchTarget,
}: SegmentedControlProps<T>) {
  const field = useFieldControlLabels();
  const label = ariaLabel || undefined;
  const labelledBy = label ? undefined : field.labelledBy;
  return (
    <div
      role={label || labelledBy ? 'group' : undefined}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-describedby={field.describedBy}
      aria-busy={busy || undefined}
      style={appearance === 'field' ? { backgroundColor: 'var(--seg-track)' } : undefined}
      className={appearance === 'field'
        ? 'inline-flex items-center gap-0.5 rounded-[10px] border border-[var(--border-subtle)] p-[3px]' + (wrap ? ' min-w-0 max-w-full flex-wrap' : '')
        : appearance === 'compact'
          ? 'flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-0.5 text-ui-11px' + (wrap ? ' min-w-0 max-w-full flex-wrap' : '')
          : 'flex min-w-0 max-w-full flex-wrap items-center gap-1'}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <ActionButton
            key={opt.value} label={opt.label} tooltip={false} touchTarget={touchTarget}
            type="button"
            variant="plain"
            aria-pressed={active}
            aria-disabled={busy || undefined}
            onClick={() => { if (!busy) onChange(opt.value); }}
            style={
              active && appearance === 'field'
                ? { backgroundColor: 'var(--seg-thumb)', boxShadow: 'var(--seg-thumb-shadow)' }
                : undefined
            }
            className={(wrap ? 'min-w-0 max-w-full [overflow-wrap:anywhere] ' : '') + (appearance === 'field'
              ? `cursor-pointer rounded-[7px] px-2.5 py-1 text-ui-11-5px font-medium transition-all duration-140 ${
                active ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`
              : `min-w-0 cursor-pointer rounded-md px-2 text-ui-11px transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] ${
                appearance === 'compact' ? 'py-1' : 'tabular-nums break-words py-0.5'
              } ${active ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`)}
          />
        );
      })}
    </div>
  );
}
