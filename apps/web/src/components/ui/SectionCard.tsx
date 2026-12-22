import { useId, type ReactNode } from 'react';
import { FieldControlLabelContext } from './field-control-labels';

export function SectionCard({
  title,
  action,
  children,
}: {
  title?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {(title || action) && (
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-2.5">
          {title && (
            <h3 className="text-[12.5px] font-medium text-[var(--text-primary)]">{title}</h3>
          )}
          {action}
        </div>
      )}
      <div className="divide-y divide-[var(--border-subtle)]">{children}</div>
    </div>
  );
}

export function FieldRow({
  label,
  description,
  control,
  layout = 'row',
  className = '',
}: {
  label: string;
  description?: string;
  control: ReactNode;
  /** Stack a visible, linked label above a compact toolbar or editor control. */
  layout?: 'row' | 'stacked';
  className?: string;
}) {
  const fieldId = useId();
  const labelledBy = fieldId + '-label';
  const describedBy = description ? fieldId + '-description' : undefined;
  const labeledControl = <FieldControlLabelContext.Provider value={{ labelledBy, describedBy }}>
    {control}
  </FieldControlLabelContext.Provider>;
  if (layout === 'stacked') return (
    <div className={'min-w-0 ' + className}>
      <div id={labelledBy} className="mb-1 text-[11px] font-medium text-[var(--text-secondary)]">{label}</div>
      {labeledControl}
      {description && <div id={describedBy} className="mt-0.5 text-[11px] text-[var(--text-muted)]">{description}</div>}
    </div>
  );
  return (
    <div
      style={{ paddingTop: 'var(--row-py)', paddingBottom: 'var(--row-py)' }}
      className={'flex items-center justify-between gap-4 px-4 ' + className}
    >
      <div className="min-w-0">
        <div id={labelledBy} className="text-[12.5px] font-medium text-[var(--text-primary)]">{label}</div>
        {description && (
          <div id={describedBy} className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">{description}</div>
        )}
      </div>
      <div className="shrink-0">{labeledControl}</div>
    </div>
  );
}
