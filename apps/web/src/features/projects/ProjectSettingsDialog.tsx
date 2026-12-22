import { useId, useRef, useState, useSyncExternalStore } from 'react';
import type { Project } from '@orkeva/shared';
import { ExternalLink, FileText, FolderGit2, GitBranch } from 'lucide-react';
import { createActionLeases } from '../../components/ui/action-leases';
import { Button } from '../../components/ui/Button';
import { hasOpenPopovers, topDialogFor } from '../../components/ui/dialog-layer';
import { Dialog } from '../../components/ui/Dialog';
import { Input, Textarea } from '../../components/ui/Input';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { useTrackedState } from '../../components/ui/use-tracked-state';
import { platformBridge } from '../../services/platform-bridge';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { projectContainsUpdate, sameProjectRecord } from '../../stores/project-update-acknowledgement';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

import {
  ownsProjectSettingsOpening, prepareProjectSettingsPatch, projectSettingsDraft, rebaseProjectSettingsDraft,
  type ProjectSettingsDraft,
} from './project-settings-draft';

const saveLeases = createActionLeases();
const notSavingOnServer = () => false;

export function ProjectSettingsDialog() {
  const projectId = useLayoutStore(state => state.projectSettingsId);
  const generation = useLayoutStore(state => state.projectSettingsOpening);
  const project = useProjectStore(state => state.projects.find(item => item.id === projectId));
  return project ? <OpenProjectSettings key={JSON.stringify([project.id, project.createdAt, project.repoPath, generation])}
    project={project} generation={generation} /> : null;
}

function OpenProjectSettings({ project, generation }: { project: Project; generation: number }) {
  const { t } = useI18n();
  const notify = useNotificationStore(state => state.notify);
  const setFilePreview = useLayoutStore(state => state.setFilePreview);
  const fieldId = useId();
  const panelBody = useRef<HTMLDivElement>(null);
  const [draft, setDraft, liveDraft] = useTrackedState(() => projectSettingsDraft(project));
  const baseline = useRef(draft);
  const [ownSaving, setOwnSaving] = useState(false);
  const [feedback, setFeedback] = useState<'failed' | 'newer' | 'saved'>();
  const leaseKey = JSON.stringify([project.id, project.createdAt, project.repoPath]);
  const pending = useSyncExternalStore(saveLeases.subscribe, () => saveLeases.busy(leaseKey), notSavingOnServer);

  const ownsOpening = () => {
    if (!ownsProjectSettingsOpening(project.id, generation, useLayoutStore.getState())) return false;
    const current = useProjectStore.getState().projects.find(item => item.id === project.id);
    return !!current && sameProjectRecord(project, current);
  };
  const close = () => {
    if (ownsOpening()) useLayoutStore.getState().closeProjectSettings();
  };
  const canCloseAfterSave = () => {
    const body = panelBody.current;
    // A model chooser, settings editor or file preview can open while saving.
    // Keep their parent mounted and never take focus from the foreground layer.
    return !!body && topDialogFor(body.ownerDocument)?.panel.contains(body) && !hasOpenPopovers();
  };
  const change = (field: keyof ProjectSettingsDraft, value: string) =>
    setDraft(current => current[field] === value ? current : { ...current, [field]: value });

  const handleSave = async () => {
    if (!ownsOpening() || !liveDraft.current.name.trim() || saveLeases.busy(leaseKey)) return;
    const submitted = liveDraft.current;
    const patch = prepareProjectSettingsPatch(baseline.current, submitted);
    if (Object.keys(patch).length === 0) {
      close();
      return;
    }
    const release = saveLeases.begin(leaseKey);
    if (!release) return;
    setOwnSaving(true);
    setFeedback(undefined);
    try {
      const authoritative = await useProjectStore.getState().updateProject(project.id, patch);
      if (!ownsOpening()) return;
      if (!authoritative || !projectContainsUpdate(authoritative, patch)) {
        setFeedback('failed');
        return;
      }
      const confirmed = projectSettingsDraft(authoritative);
      const latest = liveDraft.current;
      baseline.current = confirmed;
      if (latest === submitted && canCloseAfterSave()) {
        close();
        notify(t('settings.saved'), { kind: 'success', announce: true });
        return;
      }
      const rebased = rebaseProjectSettingsDraft(submitted, latest, confirmed);
      setDraft(rebased);
      setFeedback(Object.keys(prepareProjectSettingsPatch(confirmed, rebased)).length ? 'newer' : 'saved');
    } catch {
      if (ownsOpening()) setFeedback('failed');
    } finally {
      release();
      if (ownsOpening()) setOwnSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={close}
      title={t('project.settings')}
      description={project.repoPath}
      maxWidthClass="max-w-[600px]"
    >
      <div className="flex max-h-[72vh] flex-col">
        <div ref={panelBody} className="min-h-0 space-y-4 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-secondary)]">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)]">
              <FolderGit2 className="h-3.5 w-3.5" />
            </span>
            <span className="font-medium text-[var(--text-primary)]">{project.name}</span>
            {project.gitStatus?.isGitRepo && (
              <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[10.5px]">
                <GitBranch className="h-3 w-3 text-emerald-500" />
                {project.gitStatus.branch}
                {project.gitStatus.dirtyCount > 0 && (
                  <span className="text-amber-500">· {project.gitStatus.dirtyCount}</span>
                )}
              </span>
            )}
            <Button
              variant="secondary"
              size="xs"
              className="ml-auto"
              onClick={() => platformBridge.openInExternalIde(project.repoPath)}
            >
              <ExternalLink className="h-3 w-3" />
              <span>{t('common.openInIde')}</span>
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={fieldId + '-name'} className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
                {t('project.nameLabel')}
              </label>
              <Input
                id={fieldId + '-name'}
                data-dialog-initial-focus
                value={draft.name}
                onChange={(e) => change('name', e.target.value)}
                placeholder={t('project.namePlaceholder')}
              />
            </div>
            <div>
              <label htmlFor={fieldId + '-description'} className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
                {t('project.descLabel')}
              </label>
              <Input
                id={fieldId + '-description'}
                value={draft.description}
                onChange={(e) => change('description', e.target.value)}
                placeholder={t('project.descPlaceholder')}
              />
            </div>
          </div>

          <div>
            <label htmlFor={fieldId + '-instructions'} className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
              {t('project.instructions')}
            </label>
            <Textarea
              id={fieldId + '-instructions'}
              value={draft.instructions}
              onChange={(e) => change('instructions', e.target.value)}
              rows={6}
              placeholder={t('project.instructionsPlaceholder')}
            />
          </div>

          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
            <span className="text-[12px] text-[var(--text-secondary)]">
              {t('project.defaultModel')}
            </span>
            <ModelSelect
              ariaLabel={t('project.defaultModel')}
              value={draft.defaultModel}
              onChange={(value) => change('defaultModel', value)}
              allowUnset
              size="xs"
              align="right"
              className="w-[200px]"
            />
          </div>

          <div className="border-t border-[var(--border-subtle)] pt-3">
            <div className="mb-2 text-[12px] text-[var(--text-secondary)]">
              {t('project.detectedDocs')}
            </div>
            {project.detectedDocs.length === 0 ? (
              <p className="text-[12px] text-[var(--text-muted)]">{t('project.noDocs')}</p>
            ) : (
              <div className="space-y-1.5">
                {project.detectedDocs.map((doc) => (
                  <button
                    key={doc}
                    type="button"
                    onClick={() => setFilePreview({ projectId: project.id, path: doc })}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-[11.5px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
                  >
                    <FileText className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                    <span>{doc}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

        </div>
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-5 py-3">
          <div className="min-w-0 text-[11.5px] text-[var(--text-secondary)]">
            {pending ? <p className="sr-only" role="status">
              {t(ownSaving ? 'project.savingSettings' : 'project.earlierSettingsSave')}
            </p> : feedback === 'failed' ? <p role="alert" className="break-words text-rose-500">
              {t('project.saveSettingsFailed')}
            </p> : feedback ? <p role="status" className="break-words">
              {t(feedback === 'newer' ? 'project.newerSettingsUnsaved' : 'settings.saved')}
            </p> : null}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button variant="ghost" size="sm" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button variant="primary" size="sm" disabled={!draft.name.trim()}
              aria-disabled={pending || undefined} aria-busy={pending || undefined} className="aria-disabled:opacity-50"
              onClick={() => void handleSave()}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
