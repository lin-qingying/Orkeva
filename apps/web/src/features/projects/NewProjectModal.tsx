import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Project } from '@orkeva/shared';
import { FolderOpen } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { WorkspacePathPicker } from '../../components/ui/WorkspacePathPicker';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useProjectRegistrationStore } from '../../stores/projectRegistrationStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

export function NewProjectModal() {
  const request = useProjectRegistrationStore(s => s.request);
  const setRoute = useLayoutStore(s => s.setRoute);
  const clearActiveTask = useGraphStore(s => s.clearActiveTask);

  useEffect(() => () => { useProjectRegistrationStore.getState().dismiss(); }, []);
  if (!request) return null;
  const close = () => useProjectRegistrationStore.getState().dismiss(request.id);
  if (request.state === 'picking') {
    return <WorkspacePathPicker key={request.id} open mode="directory" returnFocus={request.returnFocus}
      onClose={close} onSelect={path => useProjectRegistrationStore.getState().selectDirectory(request.id, path)} />;
  }
  return (
    <NewProjectDialog
      key={request.id}
      open
      returnFocus={request.returnFocus}
      initialPath={request.path}
      onClose={close}
      onCreated={(project) => {
        const registration = useProjectRegistrationStore.getState();
        if (registration.request?.id !== request.id) return;
        registration.dismiss(request.id);
        if (request.scope) request.scope.onCreated(project);
        else {
          clearActiveTask();
          setRoute({ kind: 'new_task', projectId: project.id });
        }
      }}
    />
  );
}

interface NewProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (project: Project) => void;
  returnFocus?: HTMLElement | null;
  initialPath: string;
}

/** The registered path comes from the chooser; changing it uses the same validated picker. */
export function NewProjectDialog({ open, onClose, onCreated, returnFocus, initialPath }: NewProjectDialogProps) {
  const { t } = useI18n();
  const notify = useNotificationStore(s => s.notify);
  const createProject = useProjectStore(s => s.createProject);
  const fieldId = useId();
  const submittingRef = useRef(false);
  const [repoPath, setRepoPath] = useState(initialPath);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [pickerAnchor, setPickerAnchor] = useState<HTMLButtonElement | null>(null);
  const choosing = pickerAnchor !== null;
  const [error, setError] = useState<string | null>(null);

  const dismiss = () => { if (!submittingRef.current && !choosing) onClose(); };
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || !repoPath || choosing) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const project = await createProject({
        repoPath,
        name: name.trim() || undefined,
        description: description.trim() || undefined,
      });
      onCreated(project);
      notify(project.name, { kind: 'success' });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('project.createFailed'));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return <>
    <Dialog open={open} onClose={dismiss} title={t('project.newTitle')} ariaLabel={t('project.newTitle')}
      closeLabel={t('common.close')} trapFocus returnFocus={returnFocus} description={t('project.newDesc')}
      maxWidthClass="max-w-[560px]">
      <form onSubmit={handleSubmit} aria-busy={submitting} className="space-y-4 p-5"
        onKeyDown={event => { if (event.key === 'Enter' && event.repeat) event.preventDefault(); }}>
        <div>
          <label htmlFor={fieldId + '-path'} className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
            {t('project.pathLabel')}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[min(100%,11rem)] flex-1">
              <Input id={fieldId + '-path'} mono value={repoPath} readOnly title={repoPath} />
            </div>
            <Button type="button" size="md" onClick={event => setPickerAnchor(event.currentTarget)} disabled={submitting}>
              <FolderOpen size={14} aria-hidden />
              {t('project.chooseFolder')}
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={fieldId + '-name'} className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              {t('project.nameLabel')}
            </label>
            <Input id={fieldId + '-name'} data-dialog-initial-focus="" value={name}
              onChange={e => setName(e.target.value)} placeholder={t('project.namePlaceholder')} />
          </div>
          <div>
            <label htmlFor={fieldId + '-desc'} className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              {t('project.descLabel')}
            </label>
            <Input id={fieldId + '-desc'} value={description} onChange={e => setDescription(e.target.value)}
              placeholder={t('project.descPlaceholder')} />
          </div>
        </div>

        {error && <div role="alert" className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-500 dark:text-rose-200">{error}</div>}
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button variant="ghost" onClick={dismiss} disabled={submitting}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" disabled={submitting || !repoPath || choosing}>{t('common.create')}</Button>
        </div>
      </form>
    </Dialog>
    {choosing && <WorkspacePathPicker open nested mode="directory" initialPath={repoPath}
      returnFocus={pickerAnchor} onClose={() => setPickerAnchor(null)} onSelect={path => {
        setRepoPath(path);
        setError(null);
        setPickerAnchor(null);
      }} />}
  </>;
}
