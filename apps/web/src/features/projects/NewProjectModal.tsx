import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Project } from '@orkeva/shared';
import { FolderOpen, LoaderCircle } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { isAbsoluteProjectPath, useProjectRegistrationStore, type FolderNote } from '../../stores/projectRegistrationStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

export { isAbsoluteProjectPath } from '../../stores/projectRegistrationStore';

/** The pending native picker is not an app modal. Only a ready registration appears here. */
export function NewProjectModal() {
  const request = useProjectRegistrationStore(s => s.request);
  const setRoute = useLayoutStore(s => s.setRoute);
  const clearActiveTask = useGraphStore(s => s.clearActiveTask);

  useEffect(() => () => { useProjectRegistrationStore.getState().dismiss(); }, []);
  if (request?.state !== 'ready') return null;
  return (
    <NewProjectDialog
      key={request.id}
      open
      trapFocus
      returnFocus={request.returnFocus}
      initialPath={request.initialPath}
      initialFolderNote={request.folderNote}
      onClose={() => useProjectRegistrationStore.getState().dismiss(request.id)}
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
  trapFocus?: boolean;
  returnFocus?: HTMLElement | null;
  initialPath?: string;
  initialFolderNote?: FolderNote | null;
}

const folderNoteKeys = {
  unavailable: 'project.folderPickerUnavailable',
  busy: 'project.folderPickerBusy',
  error: 'project.folderPickerFailed',
} as const;
/** Shared form to register an existing local folder, with caller-controlled navigation. */
export function NewProjectDialog({
  open, onClose, onCreated, trapFocus, returnFocus, initialPath = '', initialFolderNote = null,
}: NewProjectDialogProps) {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const createProject = useProjectStore((s) => s.createProject);
  const fieldId = useId();
  const submittingRef = useRef(false);
  const choosingRef = useRef(false);
  const pickerRequest = useRef(0);
  const pathRevision = useRef(0);

  const [repoPath, setRepoPath] = useState(initialPath);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [folderNote, setFolderNote] = useState<FolderNote | null>(initialFolderNote);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      pickerRequest.current += 1;
      choosingRef.current = false;
    };
  }, [open]);

  const dismiss = () => {
    if (submittingRef.current) return;
    pickerRequest.current += 1;
    choosingRef.current = false;
    onClose();
  };

  const chooseFolder = async () => {
    if (choosingRef.current || submittingRef.current) return;
    choosingRef.current = true;
    const request = ++pickerRequest.current;
    const revision = pathRevision.current;
    setChoosing(true);
    try {
      const result = await useProjectRegistrationStore.getState().chooseFolder();
      if (request !== pickerRequest.current) return;
      switch (result.status) {
        case 'selected':
          if (typeof result.path !== 'string' || !isAbsoluteProjectPath(result.path)) {
            setFolderNote('error');
            break;
          }
          if (revision === pathRevision.current) {
            setRepoPath(result.path);
            setError(null);
          }
          setFolderNote(null);
          break;
        case 'cancelled':
          break;
        case 'unavailable':
        case 'busy':
        case 'error':
          setFolderNote(result.status);
          break;
        default:
          setFolderNote('error');
      }
    } catch {
      if (request === pickerRequest.current) setFolderNote('error');
    } finally {
      if (request === pickerRequest.current) {
        choosingRef.current = false;
        setChoosing(false);
      }
    }
  };

  const pathValid = isAbsoluteProjectPath(repoPath);
  const pathInvalid = Boolean(repoPath.trim()) && !pathValid;
  const folderMessage = choosing ? t('project.folderPickerPending') : folderNote && t(folderNoteKeys[folderNote]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || !pathValid) return;
    // The user has explicitly chosen to register this draft, even if a picker is still pending.
    pathRevision.current += 1;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const project = await createProject({
        repoPath: repoPath.trim(),
        name: name.trim() || undefined,
        description: description.trim() || undefined,
      });
      pickerRequest.current += 1;
      choosingRef.current = false;
      setRepoPath('');
      setName('');
      setDescription('');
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
    <Dialog
      open={open}
      onClose={dismiss}
      title={t('project.newTitle')}
      ariaLabel={t('project.newTitle')}
      closeLabel={t('common.close')}
      trapFocus={trapFocus}
      returnFocus={returnFocus}
      description={t('project.newDesc')}
      maxWidthClass="max-w-[560px]"
    >
      <form onSubmit={handleSubmit} aria-busy={submitting} className="space-y-4 p-5"
        onKeyDown={(event) => {
          // A held Enter may still repeat after the native dialog hands focus back.
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
      >
        <div>
          <label htmlFor={fieldId + '-path'} className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
            {t('project.pathLabel')}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[min(100%,11rem)] flex-1">
              <Input
                id={fieldId + '-path'}
                mono
                data-dialog-initial-focus={trapFocus && !initialPath ? '' : undefined}
                value={repoPath}
                aria-invalid={pathInvalid || undefined}
                aria-describedby={[pathInvalid && fieldId + '-invalid-path', folderMessage && fieldId + '-picker-status'].filter(Boolean).join(' ') || undefined}
                onChange={(event) => {
                  pathRevision.current += 1;
                  setRepoPath(event.target.value);
                  setError(null);
                }}
                placeholder={t('project.pathPlaceholder')}
                spellCheck={false}
                autoComplete="off"
              />
            </div>
            <Button
              type="button"
              size="md"
              onClick={() => void chooseFolder()}
              disabled={choosing || submitting}
            >
              {choosing ? <LoaderCircle size={14} aria-hidden className="animate-spin" /> : <FolderOpen size={14} aria-hidden />}
              {t('project.chooseFolder')}
            </Button>
          </div>
          {pathInvalid && <p id={fieldId + '-invalid-path'} className="mt-1.5 text-[11px] text-rose-500 dark:text-rose-200">
            {t('project.absolutePathRequired')}
          </p>}
          {folderMessage && (
            <p id={fieldId + '-picker-status'} role="status" className="mt-1.5 text-[11px] text-[var(--text-muted)]">
              {folderMessage}
            </p>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor={fieldId + '-name'} className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              {t('project.nameLabel')}
            </label>
            <Input
              id={fieldId + '-name'}
              data-dialog-initial-focus={trapFocus && initialPath ? '' : undefined}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('project.namePlaceholder')}
            />
          </div>
          <div>
            <label htmlFor={fieldId + '-desc'} className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
              {t('project.descLabel')}
            </label>
            <Input
              id={fieldId + '-desc'}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('project.descPlaceholder')}
            />
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-500 dark:text-rose-200">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button variant="ghost" onClick={dismiss} disabled={submitting}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={submitting || !pathValid}>
            {t('common.create')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
