import { ActionButton } from '../../components/ui/ActionButton';
import { EditorForm, EditorCreationStatus, useEditorSubmission } from '../../components/ui/EditorForm';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Project } from '@orkeva/shared';
import { FolderOpen } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { apiClient } from '../../services/api-client';
import { readRegistrationProject } from '../../stores/project-registration-acknowledgement';
import { sameProjectRecord } from '../../stores/project-update-acknowledgement';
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
      onCreated={(project, disposition) => {
        const registration = useProjectRegistrationStore.getState();
        if (registration.request?.id !== request.id) return;
        registration.dismiss(request.id);
        if (disposition === 'created') notify(project.name, { kind: 'success' });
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
  onCreated: (project: Project, disposition: 'created' | 'existing') => void;
  returnFocus?: HTMLElement | null;
  initialPath: string;
}

/** The registered path comes from the chooser; changing it uses the same validated picker. */
export function NewProjectDialog({ open, onClose, onCreated, returnFocus, initialPath }: NewProjectDialogProps) {
  const { t } = useI18n();
  const createProject = useProjectStore(s => s.createProject);
  const acceptRegisteredProject = useProjectStore(s => s.acceptRegisteredProject);
  const fieldId = useId();
  const submission = useEditorSubmission();
  const submitting = submission.pending;
  const [repoPath, setRepoPath] = useState(initialPath);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const chooser = useRef<AbortController | null>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(() => () => { chooser.current?.abort(); }, []);
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<Project | null>(null);
  const [confirmingExisting, setConfirmingExisting] = useState(false);

  const dismiss = () => {
    if (submission.isPending()) return;
    const selection = chooser.current;
    if (selection) {
      // A reselect must be cancellable from this form without discarding the draft.
      chooser.current = null;
      selection.abort();
      setChoosing(false);
    } else onClose();
  };
  const chooseAgain = async (anchor: HTMLButtonElement) => {
    if (submission.isPending() || chooser.current) return;
    const request = new AbortController();
    chooser.current = request;
    setChoosing(true);
    try {
      const result = await chooseFile({ kind: 'directory', initialPath: repoPath, returnFocus: anchor }, { signal: request.signal });
      if (request.signal.aborted) return;
      if (result.status === 'selected') {
        setRepoPath(result.path);
        setExisting(null);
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
    if (existing || !repoPath || chooser.current || !submission.begin()) return;
    setError(null);
    try {
      const receipt = await createProject({
        repoPath,
        name: name.trim() || undefined,
        description: description.trim() || undefined,
      });
      if (!receipt) { setError(t('project.registrationUnconfirmed')); return; }
      if (receipt.disposition === 'existing') {
        setExisting(receipt.project);
        return;
      }
      onCreated(receipt.project, 'created');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('project.createFailed'));
    } finally {
      submission.finish();
    }
  };

  const useExisting = async () => {
    if (!existing || chooser.current || !submission.begin()) return;
    setConfirmingExisting(true);
    setError(null);
    try {
      const opening = useProjectStore.getState().projects.find(project => project.id === existing.id) ?? null;
      const { project } = await apiClient.getProject(existing.id);
      const live = readRegistrationProject(project);
      if (!live || !sameProjectRecord(existing, live) || live.updatedAt < existing.updatedAt) {
        setError(t('project.registrationUnconfirmed'));
        return;
      }
      const accepted = acceptRegisteredProject(live, opening);
      if (!accepted) { setError(t('project.registrationUnconfirmed')); return; }
      if (accepted.name !== existing.name || accepted.description !== existing.description) {
        setExisting(accepted);
        setError(t('project.registrationChanged'));
        return;
      }
      onCreated(accepted, 'existing');
    } catch {
      setError(t('project.registrationUnconfirmed'));
    } finally {
      setConfirmingExisting(false);
      submission.finish();
    }
  };

  return (
    <Dialog open={open} onClose={dismiss} onEscape={event => { if (!event.repeat) dismiss(); }}
      title={t('project.newTitle')} ariaLabel={t('project.newTitle')}
      dismissDisabled={submitting} closeLabel={t('common.close')} returnFocus={returnFocus} description={t('project.newDesc')}
      maxWidthClass="max-w-[560px]">
      <EditorCreationStatus pending={submitting && !confirmingExisting} />
      {confirmingExisting && <div role="status" className="border-b border-[var(--border-subtle)] px-5 py-2 text-ui-12px text-[var(--text-secondary)]">{t('project.registrationChecking')}</div>}
      <EditorForm onSubmit={handleSubmit} pending={submitting} className="max-h-[calc(100dvh-9rem)] space-y-4 overflow-y-auto p-5">
        <div>
          <label htmlFor={fieldId + '-path'} className="mb-1.5 block text-ui-12px font-medium text-[var(--text-secondary)]">
            {t('project.pathLabel')}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[min(100%,11rem)] flex-1">
              <Input id={fieldId + '-path'} mono value={repoPath} readOnly title={repoPath} />
            </div>
            <ActionButton label={t('project.chooseFolder')} icon={<FolderOpen size={14} aria-hidden />} type="button" size="md" onClick={event => void chooseAgain(event.currentTarget)} disabled={submitting || choosing} />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={fieldId + '-name'} className="mb-1.5 block text-ui-12px font-medium text-[var(--text-secondary)]">
              {t('project.nameLabel')}
            </label>
            <Input id={fieldId + '-name'} data-dialog-initial-focus="" value={name} readOnly={submitting || Boolean(existing)}
              onChange={e => setName(e.target.value)} placeholder={t('project.namePlaceholder')} />
          </div>
          <div>
            <label htmlFor={fieldId + '-desc'} className="mb-1.5 block text-ui-12px font-medium text-[var(--text-secondary)]">
              {t('project.descLabel')}
            </label>
            <Input id={fieldId + '-desc'} value={description} readOnly={submitting || Boolean(existing)} onChange={e => setDescription(e.target.value)}
              placeholder={t('project.descPlaceholder')} />
          </div>
        </div>

        {existing && <div className="space-y-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 text-ui-12px">
          <p role="status" className="font-medium text-[var(--text-primary)]">{t('project.alreadyRegistered')}</p>
          <p className="break-words text-[var(--text-primary)]">{existing.name}</p>
          <p className="break-all font-mono text-[var(--text-muted)]">{existing.repoPath}</p>
          {existing.description && <p className="break-words text-[var(--text-secondary)]">{existing.description}</p>}
          <p className="text-[var(--text-muted)]">{t('project.existingDraftHint')}</p>
        </div>}
        {error && <div role="alert" className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-ui-12px text-rose-500 dark:text-rose-200">{error}</div>}
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button variant="ghost" onClick={dismiss} disabled={submitting}>{t('common.cancel')}</Button>
          {existing
            ? <Button variant="primary" type="button" disabled={submitting || choosing} onClick={() => void useExisting()}>{t('project.useExisting')}</Button>
            : <Button variant="primary" type="submit" disabled={submitting || !repoPath || choosing}>{t('common.create')}</Button>}
        </div>
      </EditorForm>
    </Dialog>
  );
}
