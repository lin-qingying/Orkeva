import { useEffect, useRef, useState } from 'react';
import type { ChatAttachment, Project } from '@orkeva/shared';
import { ArrowUp, AtSign, FolderGit2, Layers, Paperclip, X } from 'lucide-react';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { Select } from '../../components/ui/Select';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';

interface RichComposerProps {
  projectId: string | null;
  onProjectChange?: (projectId: string) => void;
  showProjectSelector?: boolean;
  placeholder?: string;
  size?: 'hero' | 'compact';
  onSubmit: (payload: {
    content: string;
    model: string;
    attachments: ChatAttachment[];
  }) => Promise<void> | void;
}

export function RichComposer({
  projectId,
  onProjectChange,
  showProjectSelector = false,
  placeholder,
  size = 'compact',
  onSubmit,
}: RichComposerProps) {
  const { t } = useI18n();
  const projects = useProjectStore((s) => s.projects);
  const roleModel = useSettingsStore(
    (s) => s.settings?.roleModels.assistant || s.settings?.roleModels.defaultModel || '',
  );
  const graph = useGraphStore((s) => s.graph);
  const selectedNodeId = useGraphStore((s) => s.selectedNodeId);
  const selectNode = useGraphStore((s) => s.selectNode);
  const sending = useGraphStore((s) => s.sendingMessage);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const activeProject: Project | undefined = projects.find((p) => p.id === projectId) ?? projects[0];
  const selectedNode = graph?.nodes.find((n) => n.id === selectedNodeId);

  const [value, setValue] = useState('');
  const [model, setModel] = useState(activeProject?.defaultModel || roleModel || '');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [fileQuery, setFileQuery] = useState('');
  const [fileResults, setFileResults] = useState<string[]>([]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!model && (activeProject?.defaultModel || roleModel)) {
      setModel(activeProject?.defaultModel || roleModel);
    }
  }, [activeProject?.defaultModel, model, roleModel]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxH = size === 'hero' ? 200 : 140;
    el.style.height = `${Math.min(maxH, Math.max(size === 'hero' ? 68 : 40, el.scrollHeight))}px`;
  }, [value, size]);

  useEffect(() => {
    if (!filePickerOpen || !activeProject) return;
    let cancelled = false;
    void apiClient
      .searchProjectFiles(activeProject.id, fileQuery)
      .then((res) => {
        if (!cancelled) setFileResults(res.files);
      })
      .catch(() => {
        if (!cancelled) setFileResults([]);
      });
    return () => {
      cancelled = true;
    };
  }, [filePickerOpen, fileQuery, activeProject]);

  const handleAddFile = (relPath: string) => {
    if (!attachments.some((a) => a.kind === 'file' && a.value === relPath)) {
      setAttachments((prev) => [...prev, { kind: 'file', label: relPath, value: relPath }]);
    }
    setFilePickerOpen(false);
    setFileQuery('');
    textareaRef.current?.focus();
  };

  const handleSend = async () => {
    const trimmed = value.trim();
    if (!trimmed || sending) return;
    const payload = { content: trimmed, model, attachments };
    setValue('');
    setAttachments([]);
    await onSubmit(payload);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void handleSend();
    } else if (e.key === '@' && activeProject) {
      setFilePickerOpen(true);
      setFileQuery('');
    }
  };

  return (
    <div
      className={`relative rounded-2xl border border-[var(--border-default)] bg-[var(--bg-surface)] transition-colors focus-within:border-[var(--border-strong)] ${
        size === 'hero' ? 'p-3.5 shadow-[var(--shadow-popover)]' : 'p-2.5'
      }`}
    >
      {/* Attached Files & Focused Node Chips */}
      {(attachments.length > 0 || (selectedNode && size === 'compact')) && (
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          {selectedNode && size === 'compact' && (
            <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-default)] bg-[var(--bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]">
              <Layers className="h-3 w-3 text-[var(--accent)]" />
              <span className="max-w-[150px] truncate">{selectedNode.title}</span>
              <button
                type="button"
                onClick={() => selectNode(null)}
                className="ml-0.5 cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          )}
          {attachments.map((att) => (
            <span
              key={att.value}
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]"
            >
              <Paperclip className="h-2.5 w-2.5 text-[var(--text-muted)]" />
              <button
                type="button"
                onClick={() => {
                  if (activeProject) setFilePreview({ projectId: activeProject.id, path: att.value });
                }}
                className="max-w-[170px] cursor-pointer truncate hover:text-[var(--text-primary)]"
              >
                {att.label}
              </button>
              <button
                type="button"
                onClick={() => setAttachments((p) => p.filter((x) => x.value !== att.value))}
                className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                <X className="h-2.5 w-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder ?? t('composer.placeholderActive')}
        rows={size === 'hero' ? 3 : 2}
        className={`w-full resize-none bg-transparent text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none ${
          size === 'hero' ? 'px-1 text-[14px] leading-relaxed' : 'px-1 text-[13px] leading-relaxed'
        }`}
      />

      {/* @File Real Repository Picker */}
      {filePickerOpen && activeProject && (
        <div className="absolute right-3 bottom-full left-3 z-40 mb-2 overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]">
          <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
            <AtSign className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <input
              type="text"
              autoFocus
              value={fileQuery}
              onChange={(e) => setFileQuery(e.target.value)}
              placeholder={t('composer.searchFiles')}
              className="w-full bg-transparent text-[12px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
            />
            <button
              type="button"
              onClick={() => setFilePickerOpen(false)}
              className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto p-1">
            {fileResults.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11.5px] text-[var(--text-muted)]">
                {t('composer.noFilesFound')}
              </div>
            ) : (
              fileResults.map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => handleAddFile(f)}
                  className="flex w-full cursor-pointer items-center rounded-lg px-2.5 py-1.5 text-left font-mono text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                  <span className="truncate">{f}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Calm Action Footer */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {showProjectSelector && projects.length > 0 && (
            <Select
              size="xs"
              value={activeProject?.id ?? ''}
              onChange={(val) => onProjectChange?.(val)}
              prefix={<FolderGit2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />}
              options={projects.map((p) => ({
                value: p.id,
                label: p.name,
                hint: p.gitStatus?.branch ? p.gitStatus.branch : p.repoPath,
              }))}
              className="max-w-[180px]"
            />
          )}

          {activeProject && (
            <button
              type="button"
              onClick={() => setFilePickerOpen((v) => !v)}
              className="flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <AtSign className="h-3.5 w-3.5" />
              <span>{t('composer.files')}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <ModelSelect
            value={model}
            onChange={setModel}
            size="xs"
            align="right"
            className="max-w-[175px]"
          />

          <button
            type="button"
            disabled={!value.trim() || sending}
            onClick={() => void handleSend()}
            aria-label={t('composer.send')}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg bg-[var(--btn-primary-bg)] text-[var(--btn-primary-fg)] transition hover:bg-[var(--btn-primary-hover)] disabled:cursor-not-allowed disabled:opacity-30"
          >
            <ArrowUp className="h-4 w-4 stroke-[2.2]" />
          </button>
        </div>
      </div>
    </div>
  );
}
