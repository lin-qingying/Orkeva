import type { ReactNode } from 'react';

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
}: {
  label: string;
  description?: string;
  control: ReactNode;
}) {
  return (
    <div
      style={{ paddingTop: 'var(--row-py)', paddingBottom: 'var(--row-py)' }}
      className="flex items-center justify-between gap-4 px-4"
    >
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium text-[var(--text-primary)]">{label}</div>
        {description && (
          <div className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">{description}</div>
        )}
      </div>
      <div className="shrink-0">{control}</div>
    </div>
  );
}
