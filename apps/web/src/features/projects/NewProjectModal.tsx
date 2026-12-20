import { useEffect, useState } from 'react';
import { ArrowUp, Folder, FolderOpen, HardDrive } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

export function NewProjectModal() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);

  const open = useLayoutStore((s) => s.newProjectOpen);
  const setOpen = useLayoutStore((s) => s.setNewProjectOpen);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const createProject = useProjectStore((s) => s.createProject);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);

  const [repoPath, setRepoPath] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [browsePath, setBrowsePath] = useState('');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [folders, setFolders] = useState<Array<{ name: string; path: string }>>([]);
  const [drives, setDrives] = useState<Array<{ name: string; path: string }>>([]);

  const loadFolders = async (target?: string) => {
    try {
      const res = await apiClient.browseFolders(target);
      setBrowsePath(res.currentPath);
      setParentPath(res.parentPath);
      setFolders(res.folders);
      if (res.drives) setDrives(res.drives);
      if (!repoPath && res.currentPath !== '__DRIVES__') setRepoPath(res.currentPath);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (open) {
      setError(null);
      void loadFolders();
    }
  }, [open]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoPath.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const project = await createProject({
        repoPath: repoPath.trim(),
        name: name.trim() || undefined,
        description: description.trim() || undefined,
      });
      setOpen(false);
      setName('');
      setDescription('');
      clearActiveTask();
      setRoute({ kind: 'new_task', projectId: project.id });
      notify(project.name, { kind: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => setOpen(false)}
      title={t('project.newTitle')}
      description={t('project.newDesc')}
      maxWidthClass="max-w-[560px]"
    >
      <form onSubmit={handleSubmit} className="space-y-4 p-5">
        <div>
          <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
            {t('project.pathLabel')}
          </label>
          <Input
            mono
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
            placeholder="D:\code\my-project"
          />
        </div>

        <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]">
          {drives.length > 1 && (
            <div className="flex flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5">
              <HardDrive className="mr-1 h-3 w-3 text-[var(--text-muted)]" />
              {drives.map((d) => {
                const isActiveDrive = browsePath.toLowerCase().startsWith(d.path.toLowerCase());
                return (
                  <button
                    key={d.path}
                    type="button"
                    onClick={() => {
                      setRepoPath(d.path);
                      void loadFolders(d.path);
                    }}
                    className={`cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[10.5px] transition ${
                      isActiveDrive
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {d.name}
                  </button>
                );
              })}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5 font-mono text-[11px] text-[var(--text-secondary)]">
              <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
              <span className="truncate">
                {browsePath === '__DRIVES__' ? 'Drives' : browsePath}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {parentPath && (
                <Button variant="ghost" size="xs" onClick={() => void loadFolders(parentPath)}>
                  <ArrowUp className="h-3 w-3" />
                  <span>{t('project.parentDir')}</span>
                </Button>
              )}
              {browsePath && browsePath !== '__DRIVES__' && (
                <Button variant="secondary" size="xs" onClick={() => setRepoPath(browsePath)}>
                  {t('project.useCurrentDir')}
                </Button>
              )}
            </div>
          </div>

          <div className="grid max-h-44 grid-cols-2 gap-1 overflow-y-auto p-2">
            {folders.map((f) => (
              <button
                key={f.path}
                type="button"
                onClick={() => {
                  setRepoPath(f.path);
                  void loadFolders(f.path);
                }}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                <span className="truncate">{f.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              {t('project.nameLabel')}
            </label>
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('project.namePlaceholder')}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              {t('project.descLabel')}
            </label>
            <Input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('project.descPlaceholder')}
            />
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-500 dark:text-rose-200">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={submitting}>
            {t('common.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
