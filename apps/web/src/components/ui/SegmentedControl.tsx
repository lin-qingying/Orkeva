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
  return (
    <div
      role={ariaLabel ? 'group' : undefined}
      aria-label={ariaLabel}
      style={{ backgroundColor: 'var(--seg-track)' }}
      className="inline-flex items-center gap-0.5 rounded-[10px] border border-[var(--border-subtle)] p-[3px]"
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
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
          </button>
        );
      })}
    </div>
  );
}
