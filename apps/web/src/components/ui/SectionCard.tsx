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
            <h3 className="text-ui-12-5px font-medium text-[var(--text-primary)]">{title}</h3>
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
  /** A render function receives the ID for one labelable native control. */
  control: ReactNode | ((controlId: string) => ReactNode);
  /** Stack a visible, linked label above a compact toolbar or editor control. */
  layout?: 'row' | 'stacked';
  className?: string;
}) {
  const fieldId = useId();
  const labelledBy = fieldId + '-label';
  const describedBy = description ? fieldId + '-description' : undefined;
  const nativeControl = typeof control === 'function';
  const labelElement = (style: string) => nativeControl
    ? <label id={labelledBy} htmlFor={fieldId} className={`block ${style}`}>{label}</label>
    : <div id={labelledBy} className={style}>{label}</div>;
  const labeledControl = <FieldControlLabelContext.Provider value={{ labelledBy, describedBy }}>
    {nativeControl ? control(fieldId) : control}
  </FieldControlLabelContext.Provider>;
  if (layout === 'stacked') return (
    <div className={'min-w-0 ' + className}>
      {labelElement("mb-1 text-ui-11px font-medium text-[var(--text-secondary)]")}
      {labeledControl}
      {description && <div id={describedBy} className="mt-0.5 text-ui-11px text-[var(--text-muted)]">{description}</div>}
    </div>
  );
  return (
    <div
      style={{ paddingTop: 'var(--row-py)', paddingBottom: 'var(--row-py)' }}
      className={'flex items-center justify-between gap-4 px-4 ' + className}
    >
      <div className="min-w-0">
        {labelElement("text-ui-12-5px font-medium text-[var(--text-primary)]")}
        {description && (
          <div id={describedBy} className="mt-0.5 text-ui-11-5px text-[var(--text-muted)]">{description}</div>
        )}
      </div>
      <div className="shrink-0">{labeledControl}</div>
    </div>
  );
}
