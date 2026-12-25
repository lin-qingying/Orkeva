import { Check, FolderOpen } from 'lucide-react';
import { ActionButton } from '../components/ui/ActionButton';

export function MoveDestinationAction({ projectId, currentProjectId, label, onSelect }: {
  projectId: string | null;
  currentProjectId: string | null | undefined;
  label: string;
  onSelect: (projectId: string | null, label: string) => void;
}) {
  const selected = currentProjectId === projectId;
  return (
    <ActionButton label={label} variant="plain" aria-pressed={selected} touchTarget="comfortable"
      icon={projectId === null ? undefined : <FolderOpen className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
      trailing={selected ? <Check aria-hidden="true" className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--accent)]" /> : undefined}
      onClick={() => onSelect(projectId, label)}
      className={`flex w-full cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left text-[12.5px] transition ${
        selected
          ? 'border-[var(--accent)] bg-[var(--bg-active)] text-[var(--text-primary)]'
          : projectId === null
            ? 'border-dashed border-[var(--border-subtle)] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
      }`}>
      <span className="min-w-0 truncate font-medium">{label}</span>
    </ActionButton>
  );
}
