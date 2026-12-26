import { ProjectListFeedback } from '../projects/ProjectListFeedback';
import { useProjectStore } from '../../stores/projectStore';
import { ActionButton } from '../../components/ui/ActionButton';
import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { Project } from '@orkeva/shared';
import { Check, Folder, Plus, Search } from 'lucide-react';
import { stopPopupEvent } from '../../components/ui/combobox-results';
import { useEditorComposition } from '../../components/ui/editor-composition';
import { useI18n } from '../../subsystems/i18n';

type ProjectOption = { project: Project; pathLabel?: string };
type ComposerProjectPickerProps = {
  id: string;
  projects: readonly Project[];
  selectedId: string | null;
  maxHeight: number;
  onSelect(projectId: string): void;
  onCreate(): void;
  ownsKey(event: globalThis.KeyboardEvent): boolean;
  onTabBoundary(): void;
};

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\\/g, '/');

export function composerProjectOptions(projects: readonly Project[], query: string): ProjectOption[] {
  const byName = new Map<string, Project[]>();
  for (const project of projects) {
    const name = normalize(project.name);
    const siblings = byName.get(name);
    if (siblings) siblings.push(project);
    else byName.set(name, [project]);
  }
  const words = normalize(query).trim().split(/\s+/u).filter(Boolean);
  return projects.flatMap(project => {
    const { name, repoPath, gitStatus } = project;
    const searchable = normalize([name, repoPath, gitStatus?.branch].join(' '));
    if (!words.every(word => searchable.includes(word))) return [];
    const sameName = byName.get(normalize(name))!;
    if (sameName.length === 1) return [{ project }];

    // Use the shortest distinguishing suffix; unrelated rows don't need path chrome.
    const parts = (path: string) => path.split(/[\\/]+/u).filter(Boolean);
    const current = parts(repoPath);
    const peers = sameName.filter(other => other.id !== project.id).map(other => parts(other.repoPath));
    for (let count = 1; count <= current.length; count++) {
      const suffix = current.slice(-count).join('/');
      if (peers.every(peer => peer.slice(-count).join('/') !== suffix)) return [{ project, pathLabel: suffix }];
    }
    const full = current.join('/') || repoPath;
    return [{ project, pathLabel: gitStatus?.branch ? full + ' · ' + gitStatus.branch : full }];
  });
}

export function ComposerProjectPicker({
  id, projects, selectedId, maxHeight, onSelect, onCreate, ownsKey, onTabBoundary,
}: ComposerProjectPickerProps) {
  const { locale } = useI18n();
  const zh = locale === 'zh-CN';
  const searchLabel = zh ? '搜索项目' : 'Search projects';
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const loadStatus = useProjectStore(s => s.loadStatus);
  const create = useRef<HTMLButtonElement>(null);
  const composition = useEditorComposition();
  const [query, setQuery] = useState('');
  const [activeId, setActiveId] = useState<string | null>(null);
  const options = useMemo(() => composerProjectOptions(projects, query), [projects, query]);
  const active = options.find(option => option.project.id === activeId)
    ?? (!query.trim() ? options.find(option => option.project.id === selectedId) : undefined)
    ?? options[0];
  const listId = id + '-list';
  const optionId = (projectId: string) => listId + '-' + encodeURIComponent(projectId);

  useLayoutEffect(() => {
    const scrollbox = list.current;
    if (!scrollbox || !active) return;
    const row = scrollbox.ownerDocument.getElementById(optionId(active.project.id));
    if (!row) return;
    // Scroll only the dropdown list, not the composer or its outer viewport.
    const bounds = scrollbox.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    if (rowBounds.top < bounds.top) scrollbox.scrollTop += rowBounds.top - bounds.top;
    else if (rowBounds.bottom > bounds.bottom) scrollbox.scrollTop += rowBounds.bottom - bounds.bottom;
  }, [active, listId]);

  const handleSearchKeys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (!ownsKey(event.nativeEvent) || composition.isProtected(event) || event.shiftKey) return;
    const enter = composition.plainEnterDecision(event);
    if (enter !== 'pass') {
      event.preventDefault(); event.stopPropagation();
      if (enter === 'activate' && active) onSelect(active.project.id);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault(); event.stopPropagation();
    if (!options.length) return;
    const index = options.findIndex(option => option.project.id === active?.project.id);
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    const next = options[(index + direction + options.length) % options.length];
    if (next) setActiveId(next.project.id);
  };

  return (
    <div id={id} role="dialog" aria-label={zh ? '选择项目' : 'Select project'}
      style={{ maxHeight, boxShadow: 'var(--shadow-dropdown)' }}
      className="flex w-64 max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-primary)]"
      onKeyDown={event => {
        stopPopupEvent(event);
        if (event.key !== 'Tab' || !ownsKey(event.nativeEvent)) return;
        if (!event.shiftKey && event.target === search.current && create.current) {
          event.preventDefault(); (retry.current ?? create.current).focus({ preventScroll: true });
        } else if (retry.current && event.target === retry.current) {
          event.preventDefault(); (event.shiftKey ? search.current : create.current)?.focus({ preventScroll: true });
        } else if (event.shiftKey && event.target === create.current && search.current) {
          event.preventDefault(); (retry.current ?? search.current).focus({ preventScroll: true });
        } else {
          // The portal sits after the app in DOM order. Continue native Tab from
          // the launcher, rather than stepping through the end of document.
          onTabBoundary();
        }
      }}
      onKeyUp={stopPopupEvent} onMouseDown={stopPopupEvent} onClick={stopPopupEvent}
    >
      <div className="mx-1.5 mt-1.5 flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 focus-within:border-[var(--border-strong)]">
        <Search size={13} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
        <input ref={search} data-popup-initial-focus="" type="text" aria-label={searchLabel} placeholder={searchLabel}
          role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls={listId}
          aria-activedescendant={active && optionId(active.project.id)}
          autoComplete="off" spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-ui-12px outline-none placeholder:text-[var(--text-muted)]"
          value={query} onChange={event => { setQuery(event.target.value); setActiveId(null); }}
          {...composition.bindings}
          onKeyDown={handleSearchKeys}
        />
      </div>
      <div ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 py-1">
        <div id={listId} role="listbox" aria-label={zh ? '项目' : 'Projects'}>
          {options.map(({ project, pathLabel }) => {
            const selected = project.id === selectedId;
            const highlighted = project.id === active?.project.id;
            const title = [project.name, project.repoPath, project.gitStatus?.branch].filter(Boolean).join(' · ');
            return (
              <button key={project.id} id={optionId(project.id)} type="button" role="option" aria-selected={selected} tabIndex={-1}
                title={title} onMouseDown={event => event.preventDefault()} onClick={() => onSelect(project.id)}
                onPointerMove={event => { if (event.pointerType === 'mouse') setActiveId(project.id); }}
                className={'flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-ui-12px transition-colors ' +
                  (highlighted ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}>
                <Folder size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
                <span className={'min-w-0 flex-1 truncate ' + (selected ? 'font-medium text-[var(--text-primary)]' : '')}>{project.name}</span>
                {pathLabel && <span className="max-w-[47%] min-w-0 truncate text-ui-10-5px text-[var(--text-muted)]">{pathLabel}</span>}
                {selected && <Check size={13} aria-hidden className="shrink-0 text-[var(--text-primary)]" />}
              </button>
            );
          })}
        </div>
        <ProjectListFeedback retryRef={retry} focusAfterRetry={() => search.current?.focus({ preventScroll: true })} />
        {loadStatus === 'ready' && !options.length && <div role="status" className="px-2 py-1.5 text-ui-11px text-[var(--text-muted)]">
          {projects.length ? (zh ? '未找到项目' : 'No matching projects') : (zh ? '暂无项目' : 'No projects yet')}
        </div>}
      </div>
      <div className="shrink-0 border-t border-[var(--border-subtle)] p-1">
        <ActionButton label={zh ? '新建项目' : 'New project'} variant="plain" icon={<Plus size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />} ref={create} type="button" onClick={onCreate}
          className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-ui-12px text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-[var(--accent)]" />
      </div>
    </div>
  );
}
