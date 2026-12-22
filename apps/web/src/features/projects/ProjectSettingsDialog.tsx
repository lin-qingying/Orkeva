import { useEffect, useId, useState } from 'react';
import { ExternalLink, FileText, FolderGit2, GitBranch } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input, Textarea } from '../../components/ui/Input';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { platformBridge } from '../../services/platform-bridge';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';

export function ProjectSettingsDialog() {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const projectSettingsId = useLayoutStore((s) => s.projectSettingsId);
  const close = useLayoutStore((s) => s.closeProjectSettings);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const projects = useProjectStore((s) => s.projects);
  const updateProject = useProjectStore((s) => s.updateProject);

  const project = projects.find((p) => p.id === projectSettingsId) ?? null;

  const fieldId = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [instructions, setInstructions] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setName(project?.name ?? '');
    setDescription(project?.description ?? '');
    setInstructions(project?.instructions ?? '');
    setDefaultModel(project?.defaultModel ?? '');
  }, [project?.id, project?.name, project?.description, project?.instructions, project?.defaultModel]);

  if (!project) return null;

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      await updateProject(project.id, {
        name: trimmed,
        description: description.trim(),
        instructions,
        defaultModel,
      });
      notify(t('settings.saved'), { kind: 'success' });
      close();
    } finally {
      setSaving(false);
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
      <div className="max-h-[72vh] space-y-4 overflow-y-auto p-5">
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
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('project.namePlaceholder')}
            />
          </div>
          <div>
            <label htmlFor={fieldId + '-description'} className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
              {t('project.descLabel')}
            </label>
            <Input
              id={fieldId + '-description'}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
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
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            rows={6}
            placeholder={t('project.instructionsPlaceholder')}
          />
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
          <span className="text-[12px] text-[var(--text-secondary)]">
            {t('project.defaultModel')}
          </span>
          <ModelSelect
            value={defaultModel}
            onChange={setDefaultModel}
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

        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button variant="ghost" size="sm" onClick={close}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={saving || !name.trim()}
            onClick={() => void handleSave()}
          >
            {saving ? t('common.saving') : t('common.save')}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
