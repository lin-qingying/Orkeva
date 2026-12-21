import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Project } from '@orkeva/shared';
import { FolderOpen, LoaderCircle } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input } from '../../components/ui/Input';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

/** Global entry points retain their behavior of opening a fresh task for the project. */
export function NewProjectModal() {
  const open = useLayoutStore((s) => s.newProjectOpen);
  const setOpen = useLayoutStore((s) => s.setNewProjectOpen);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);

  return (
    <NewProjectDialog
      open={open}
      onClose={() => setOpen(false)}
      onCreated={(project) => {
        clearActiveTask();
        setRoute({ kind: 'new_task', projectId: project.id });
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
}

const folderNoteKeys = {
  unavailable: 'project.folderPickerUnavailable',
  busy: 'project.folderPickerBusy',
  error: 'project.folderPickerFailed',
} as const;
type FolderNote = keyof typeof folderNoteKeys;

/** The browser can validate path shape, but only the Orkeva host can verify the directory. */
export function isAbsoluteProjectPath(input: string): boolean {
  const value = input.trim();
  return !value.includes('\0') && (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) ||
    /^\\\\[^\\/]+[\\/][^\\/]+/.test(value));
}

/** Shared form to register an existing local folder, with caller-controlled navigation. */
export function NewProjectDialog({ open, onClose, onCreated, trapFocus, returnFocus }: NewProjectDialogProps) {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const createProject = useProjectStore((s) => s.createProject);
  const fieldId = useId();
  const submittingRef = useRef(false);
  const choosingRef = useRef(false);
  const pickerRequest = useRef(0);
  const pathRevision = useRef(0);

  const [repoPath, setRepoPath] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [folderNote, setFolderNote] = useState<FolderNote | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) { setError(null); setFolderNote(null); setChoosing(false); }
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
      const result = await apiClient.selectWorkspaceFolder();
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
      onClose();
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
      <form onSubmit={handleSubmit} aria-busy={submitting} className="space-y-4 p-5">
        <div>
          <label htmlFor={fieldId + '-path'} className="mb-1.5 block text-[12px] font-medium text-[var(--text-secondary)]">
            {t('project.pathLabel')}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-[min(100%,11rem)] flex-1">
              <Input
                id={fieldId + '-path'}
                mono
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
              data-dialog-initial-focus={trapFocus ? '' : undefined}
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
