import { Button } from './Button';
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
  /** Shared selection semantics; only the track and spacing differ by surface. */
  appearance?: 'field' | 'compact' | 'chips';
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  appearance = 'field',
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
      style={appearance === 'field' ? { backgroundColor: 'var(--seg-track)' } : undefined}
      className={appearance === 'field'
        ? 'inline-flex items-center gap-0.5 rounded-[10px] border border-[var(--border-subtle)] p-[3px]'
        : appearance === 'compact'
          ? 'flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-0.5 text-[11px]'
          : 'flex min-w-0 flex-wrap items-center gap-1'}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <Button
            key={opt.value}
            type="button"
            variant="plain"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            style={
              active && appearance === 'field'
                ? { backgroundColor: 'var(--seg-thumb)', boxShadow: 'var(--seg-thumb-shadow)' }
                : undefined
            }
            className={appearance === 'field'
              ? `cursor-pointer rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-all duration-140 ${
                active ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`
              : `min-w-0 cursor-pointer rounded-md px-2 text-[11px] transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)] ${
                appearance === 'compact' ? 'py-1' : 'tabular-nums break-words py-0.5'
              } ${active ? 'bg-[var(--bg-active)] font-medium text-[var(--text-primary)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'}`}
          >
            {opt.label}
          </Button>
        );
      })}
    </div>
  );
}
