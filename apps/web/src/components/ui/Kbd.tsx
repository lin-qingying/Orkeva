import type { ReactNode } from 'react';

export type KbdVariant = 'default' | 'compact';

export function Kbd({ children, variant = 'default', className = '' }: {
  children: ReactNode; variant?: KbdVariant; className?: string;
}) {
  const size = variant === 'compact' ? 'h-[16px] min-w-[16px] shrink-0 whitespace-nowrap px-1 text-[9px]' : 'h-[18px] min-w-[18px] px-1 text-[10px]';
  return (
    <kbd className={'inline-flex items-center justify-center rounded border border-[var(--border-default)] bg-[var(--bg-elevated)] font-mono text-[var(--text-muted)] ' +
      size + ' ' + className}>
      {children}
    </kbd>
  );
}
