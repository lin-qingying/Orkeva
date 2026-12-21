import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Project } from '@orkeva/shared';
import { FolderOpen } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useProjectRegistrationStore } from '../../stores/projectRegistrationStore';
import { chooseFile } from '../../subsystems/file-chooser';
import { resolveLocale, translate, useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { useSettingsStore } from '../../stores/settingsStore';

export async function selectNewProjectDirectory(id: number, returnFocus: HTMLElement | null | undefined, signal: AbortSignal, onError?: () => void) {
  if (signal.aborted) return { status: 'cancelled' } as const;
  const result = await chooseFile({ kind: 'directory', returnFocus }, { signal });
  if (signal.aborted) return { status: 'cancelled' } as const;
  const registration = useProjectRegistrationStore.getState();
  if (result.status === 'selected') registration.selectDirectory(id, result.path);
  else {
    if (result.status === 'error' && !result.reported && registration.request?.id === id) onError?.();
    registration.dismiss(id);
  }
  return result;
}

export function NewProjectModal() {
  const request = useProjectRegistrationStore(s => s.request);
  const setRoute = useLayoutStore(s => s.setRoute);
  const clearActiveTask = useGraphStore(s => s.clearActiveTask);
  const notify = useNotificationStore(s => s.notify);

  useEffect(() => {
    if (request?.state !== 'picking') return;
    const controller = new AbortController();
    const onError = () => {
      // A locale change must not restart an ongoing selection.
      const locale = resolveLocale(useSettingsStore.getState().settings?.locale);
      notify(translate(locale, 'workspacePicker.unavailable'), { kind: 'error' });
    };
    // Do not open a provider for a StrictMode effect already cleaned up.
    void Promise.resolve().then(() => selectNewProjectDirectory(request.id, request.returnFocus, controller.signal, onError)).catch(() => {
        if (!controller.signal.aborted) {
          useProjectRegistrationStore.getState().dismiss(request.id);
        onError();
        }
      });
    return () => controller.abort();
  }, [notify, request]);

  useEffect(() => () => { useProjectRegistrationStore.getState().dismiss(); }, []);
  if (request?.state !== 'ready') return null;
  const close = () => useProjectRegistrationStore.getState().dismiss(request.id);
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
  const chooser = useRef<AbortController | null>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => () => { chooser.current?.abort(); }, []);
  const [error, setError] = useState<string | null>(null);

  const dismiss = () => {
    if (submittingRef.current) return;
    const selection = chooser.current;
    if (selection) {
      // A reselect must be cancellable from this form without discarding the draft.
      chooser.current = null;
      selection.abort();
      setChoosing(false);
    } else onClose();
  };
  const chooseAgain = async (anchor: HTMLButtonElement) => {
    if (submittingRef.current || chooser.current) return;
    const request = new AbortController();
    chooser.current = request;
    setChoosing(true);
    try {
      const result = await chooseFile({ kind: 'directory', initialPath: repoPath, returnFocus: anchor }, { signal: request.signal });
      if (request.signal.aborted) return;
      if (result.status === 'selected') {
        setRepoPath(result.path);
        setError(null);
      } else if (result.status === 'error' && !result.reported) setError(t('workspacePicker.unavailable'));
    } catch {
      if (!request.signal.aborted) setError(t('workspacePicker.unavailable'));
    } finally {
      if (chooser.current === request) {
        chooser.current = null;
        if (!request.signal.aborted) setChoosing(false);
      }
    }
  };
  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || !repoPath || chooser.current) return;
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

  return (
    <Dialog open={open} onClose={dismiss} onEscape={event => { if (!event.repeat) dismiss(); }}
      title={t('project.newTitle')} ariaLabel={t('project.newTitle')}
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
            <Button type="button" size="md" onClick={event => void chooseAgain(event.currentTarget)} disabled={submitting || choosing}>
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
  );
}
