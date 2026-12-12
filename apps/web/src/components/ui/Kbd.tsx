import type { ReactNode } from 'react';

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] px-1 font-mono text-[10px] text-[var(--text-muted)]">
      {children}
    </kbd>
  );
}
