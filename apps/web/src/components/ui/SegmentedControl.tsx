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
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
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
      style={{ backgroundColor: 'var(--seg-track)' }}
      className="inline-flex items-center gap-0.5 rounded-[10px] border border-[var(--border-subtle)] p-[3px]"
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
              active
                ? {
                    backgroundColor: 'var(--seg-thumb)',
                    boxShadow: 'var(--seg-thumb-shadow)',
                  }
                : undefined
            }
            className={`cursor-pointer rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-all duration-140 ${
              active
                ? 'text-[var(--text-primary)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {opt.label}
          </Button>
        );
      })}
    </div>
  );
}
