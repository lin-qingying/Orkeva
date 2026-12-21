import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { ArrowUp, ChevronRight, File, Folder, FolderOpen, HardDrive, Home, LoaderCircle, Search } from 'lucide-react';
import type { WorkspacePickerResponse } from '@orkeva/shared';
import { suspendWorkbenchShortcutInput } from '../../subsystems/keybindings/recording';
import { apiClient } from '../../services/api-client';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { Button } from './Button';
import { Dialog } from './Dialog';
import { Input } from './Input';

type Mode = 'directory' | 'file';
type Sort = 'name-asc' | 'name-desc';
type Result = WorkspacePickerResponse;
type Selected = Extract<Result, { status: 'selected' }>;
type Listing = Extract<Result, { status: 'listing' }>;
type ListingEntry = Listing['entries'][number];
type ErrorReason = Extract<Result, { status: 'error' }>['reason'];

export type WorkspacePathPickerProps = {
  open: boolean;
  mode: Mode;
  projectId?: string;
  initialPath?: string;
  extensions?: readonly string[];
  returnFocus?: HTMLElement | null;
  nested?: boolean;
  onSelect(path: string, result: Selected): void;
  onClose(): void;
};

type Browse = { path?: string; query: string; showHidden: boolean; sort: Sort; offset: number; delay?: number; initial?: boolean; updateAddress?: boolean };
type BrowseState = { completed?: Browse; listing?: Listing; error?: ErrorReason };
const errorKeys: Record<ErrorReason, TranslationKey> = {
  'invalid-path': 'workspacePicker.invalidPath',
  'unsupported-location': 'workspacePicker.unsupported',
  'not-found': 'workspacePicker.notFound',
  'not-directory': 'workspacePicker.notDirectory',
  permission: 'workspacePicker.permission',
  'not-selectable': 'workspacePicker.notSelectable',
  unavailable: 'workspacePicker.unavailable',
};
const locationKeys = {
  home: 'workspacePicker.home', root: 'workspacePicker.root', drive: 'workspacePicker.drive', project: 'workspacePicker.project',
} as const;

export function mergeWorkspacePickerPage(previous: Listing, page: Listing): Listing {
  if (previous.path !== page.path) return page;
  const entries = new Map(previous.entries.map(entry => [entry.path, entry]));
  for (const entry of page.entries) entries.set(entry.path, entry);
  return { ...page, entries: [...entries.values()], truncated: page.truncated || previous.truncated };
}

export function workspacePickerMove(current: number, count: number, key: string): number {
  if (!count) return -1;
  switch (key) {
    case 'ArrowUp': return current < 0 ? count - 1 : Math.max(0, current - 1);
    case 'ArrowDown': return Math.min(count - 1, current + 1);
    case 'Home': return 0;
    case 'End': return count - 1;
    default: return -1;
  }
}

/** An edited or invalid address cannot silently select the previously displayed directory. */
export function workspacePickerTarget(mode: Mode, directory: string | undefined, address: string, selected?: ListingEntry) {
  if (!directory) return undefined;
  if (selected?.kind === mode) return selected.path;
  return mode === 'directory' && address === directory ? directory : undefined;
}

export function WorkspacePathPicker(props: WorkspacePathPickerProps) {
  if (!props.open) return null;
  return <WorkspacePathPickerSession key={JSON.stringify([props.mode, props.projectId, props.initialPath, props.extensions])} {...props} />;
}

function WorkspacePathPickerSession({ mode, projectId, initialPath, extensions, returnFocus, nested, onSelect, onClose }: WorkspacePathPickerProps) {
  const { t } = useI18n();
  const id = useId();
  const title = t(mode === 'directory' ? 'workspacePicker.selectFolder' : 'workspacePicker.selectFile');
  const [request, setRequest] = useState<Browse>(() => ({
    path: initialPath || undefined, query: '', showHidden: false, sort: 'name-asc', offset: 0, initial: true,
  }));
  const [view, setView] = useState<BrowseState>({});
  const [address, setAddress] = useState(initialPath ?? '');
  const [highlight, setHighlight] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [chooseError, setChooseError] = useState<ErrorReason>();
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const addressRevision = useRef(0);
  const selectionSerial = useRef(0);
  const browseSerial = useRef(0);
  const selectingRequest = useRef<AbortController | null>(null);
  const selecting = useRef(false);
  const mounted = useRef(false);
  const resultFocus = useRef<{ source: Element | null } | undefined>(undefined);
  // Session is keyed on extension values above. Ignore caller array identity between renders.
  const filterExtensions = useRef(extensions?.length ? [...extensions] : undefined);

  const { listing } = view;
  const busy = view.completed !== request;
  const entries = listing?.entries ?? [];
  const activeIndex = entries.findIndex(entry => entry.path === highlight);
  const selectedEntry = activeIndex >= 0 ? entries[activeIndex] : undefined;
  const activeOptionId = entries.length ? id + '-entry-' + Math.max(0, activeIndex) : undefined;
  const target = busy ? undefined : workspacePickerTarget(mode, listing?.path, address, selectedEntry);

  useLayoutEffect(() => {
    mounted.current = true;
    const resumeShortcuts = suspendWorkbenchShortcutInput();
    return () => {
      mounted.current = false;
      selectionSerial.current += 1;
      selectingRequest.current?.abort();
      resumeShortcuts();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const serial = browseSerial.current;
    const revision = addressRevision.current;
    const timer = window.setTimeout(async () => {
      let result: Result;
      try {
        result = await apiClient.workspacePicker({
          action: 'browse', mode, projectId, path: request.path, query: request.query || undefined,
          showHidden: request.showHidden, offset: request.offset, sort: request.sort, extensions: filterExtensions.current,
        }, controller.signal);
        // A saved starting folder can go away. Recover to the host-provided Home/project
        // root, but never reinterpret a path the user explicitly submits in this session.
        if (!controller.signal.aborted && serial === browseSerial.current && request.initial && request.path && result.status === 'error' && result.reason !== 'unavailable') {
          result = await apiClient.workspacePicker({
            action: 'browse', mode, projectId, showHidden: request.showHidden, sort: request.sort, extensions: filterExtensions.current,
          }, controller.signal);
        }
      } catch {
        result = { status: 'error', reason: 'unavailable' };
      }
      if (controller.signal.aborted || serial !== browseSerial.current || !mounted.current) return;
      if (result.status === 'listing') {
        if ((request.initial || request.updateAddress) && revision === addressRevision.current) setAddress(result.path);
        setView(prev => ({
          completed: request,
          listing: request.offset && prev.listing ? mergeWorkspacePickerPage(prev.listing, result) : result,
        }));
      } else {
        setView(prev => ({ ...prev, completed: request, error: result.status === 'error' ? result.reason : 'unavailable' }));
      }
    }, request.delay ?? 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [mode, projectId, request]);

  useLayoutEffect(() => {
    if (busy) return;
    if (resultFocus.current && list.current) {
      const owner = list.current.ownerDocument;
      const focus = owner.activeElement;
      if (!focus || focus === owner.body || focus === resultFocus.current.source) list.current.focus({ preventScroll: true });
      resultFocus.current = undefined;
    }
    const box = scroller.current;
    const row = activeOptionId && box?.ownerDocument.getElementById(activeOptionId);
    if (!box || !row || activeIndex < 0) return;
    const bounds = box.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    if (rowBounds.top < bounds.top) box.scrollTop += rowBounds.top - bounds.top;
    else if (rowBounds.bottom > bounds.bottom) box.scrollTop += rowBounds.bottom - bounds.bottom;
  }, [activeIndex, activeOptionId, busy]);

  const close = () => {
    selectionSerial.current += 1;
    selectingRequest.current?.abort();
    onClose();
  };

  const run = (next: Browse, focusResult = false) => {
    if (selecting.current) return;
    browseSerial.current += 1;
    resultFocus.current = focusResult ? { source: list.current?.ownerDocument.activeElement ?? null } : undefined;
    if (!next.offset) {
      setHighlight(null);
      if (scroller.current) scroller.current.scrollTop = 0;
    }
    setChooseError(undefined);
    setRequest(next);
  };
  const navigate = (path: string, focusResult = false) => {
    if (!path.trim()) return;
    run({ ...request, path, query: '', offset: 0, delay: undefined, initial: false, updateAddress: true }, focusResult);
  };
  const changeQuery = (query: string) => {
    run({ ...request, path: listing?.path ?? request.path, query, offset: 0, delay: 180, initial: false, updateAddress: false });
  };
  const changeOptions = (patch: Pick<Partial<Browse>, 'showHidden' | 'sort'>) => {
    run({ ...request, ...patch, path: listing?.path ?? request.path, offset: 0, delay: undefined, initial: false, updateAddress: false });
  };
  const go = (event: FormEvent) => {
    event.preventDefault();
    navigate(address);
  };

  const choose = async (path: string | undefined) => {
    if (!path || busy || selecting.current) return;
    const serial = ++selectionSerial.current;
    const controller = new AbortController();
    selectingRequest.current = controller;
    selecting.current = true;
    setChoosing(true);
    setChooseError(undefined);
    try {
      const result = await apiClient.workspacePicker({
        action: 'select', mode, projectId, path, extensions: filterExtensions.current,
      }, controller.signal);
      if (!mounted.current || serial !== selectionSerial.current) return;
      if (result.status === 'selected' && result.kind === mode) onSelect(result.path, result);
      else setChooseError(result.status === 'error' ? result.reason : 'not-selectable');
    } catch {
      if (mounted.current && serial === selectionSerial.current) setChooseError('unavailable');
    } finally {
      if (mounted.current && serial === selectionSerial.current) {
        selectingRequest.current = null;
        selecting.current = false;
        setChoosing(false);
      }
    }
  };

  const activate = (entry?: ListingEntry) => {
    if (!entry || busy || choosing) return;
    if (entry.kind === 'directory') navigate(entry.path, true);
    else if (mode === 'file') void choose(entry.path);
  };

  const listKeys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
    if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Backspace'].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (busy || choosing) return;
      const entry = selectedEntry ?? entries[0];
      if (event.key === 'Enter') activate(entry);
      else if (event.key === 'Backspace') { if (listing?.parentPath) navigate(listing.parentPath, true); }
      else if (event.key === ' ') { if (entry) setHighlight(entry.path); }
      else {
        const move = workspacePickerMove(activeIndex, entries.length, event.key);
        if (move >= 0) setHighlight(entries[move]!.path);
      }
    }
  };

  const error = chooseError ?? (!busy ? view.error : undefined);
  const status = busy ? t(request.offset ? 'workspacePicker.loadingMore' : 'workspacePicker.loading')
    : !error && listing && !entries.length ? t(request.query.trim() ? 'workspacePicker.noMatches' : 'workspacePicker.empty')
      : undefined;
  const partial = Boolean(listing?.truncated && listing.nextOffset === null);

  return <Dialog open onClose={close} title={title} ariaLabel={title} trapFocus nested={nested}
    returnFocus={returnFocus} closeLabel={t('common.close')} maxWidthClass="max-w-[760px]">
    <div className="flex h-[465px] min-h-0 max-h-[calc(100dvh-86px)] flex-col text-[var(--text-primary)]">
      <div className="space-y-2 border-b border-[var(--border-subtle)] px-3 py-2.5 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Button size="md" variant="ghost" className="size-8 !px-0" disabled={!listing?.parentPath || choosing}
            title={t('workspacePicker.up')} aria-label={t('workspacePicker.up')}
            onClick={() => { if (listing?.parentPath) navigate(listing.parentPath, true); }}>
            <ArrowUp size={15} aria-hidden />
          </Button>
          <form className="flex min-w-0 flex-1 items-center gap-1.5" onSubmit={go}>
            <Input id={id + '-location'} aria-label={t('workspacePicker.location')} data-dialog-initial-focus
              mono spellCheck={false} autoComplete="off" maxLength={4096} value={address} disabled={choosing}
              placeholder={t('workspacePicker.pathPlaceholder')}
              onChange={event => {
                addressRevision.current += 1;
                setAddress(event.target.value);
                setHighlight(null);
                setChooseError(undefined);
              }} />
            <Button type="submit" size="md" disabled={!address.trim() || choosing}>{t('workspacePicker.go')}</Button>
          </form>
        </div>
        {listing?.breadcrumbs.length ? <nav aria-label={t('workspacePicker.breadcrumbs')}
          className="flex min-h-6 min-w-0 items-center gap-0.5 overflow-x-auto px-0.5 whitespace-nowrap">
          {listing.breadcrumbs.map((crumb, index) => {
            const last = index === listing.breadcrumbs.length - 1;
            return <span key={crumb.path} className="flex shrink-0 items-center gap-0.5">
              {index > 0 && <ChevronRight size={12} aria-hidden className="text-[var(--text-muted)]" />}
              {last ? <span aria-current="location" title={crumb.path} className="max-w-44 truncate px-1.5 text-[11.5px]">{crumb.name}</span>
                : <button type="button" title={crumb.path} disabled={choosing} onClick={() => navigate(crumb.path, true)}
                  className="max-w-44 cursor-pointer truncate rounded px-1.5 py-0.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                  {crumb.name}
                </button>}
            </span>;
          })}
        </nav> : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        {listing?.locations.length ? <nav aria-label={t('workspacePicker.places')}
          className="flex shrink-0 gap-1 overflow-auto border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5 sm:w-[142px] sm:flex-col sm:border-r sm:border-b-0 sm:p-2">
          {listing.locations.map(location => {
            const Icon = location.kind === 'home' ? Home : location.kind === 'project' ? FolderOpen : HardDrive;
            return <button key={location.kind + ':' + location.path} type="button" title={location.path}
              onClick={() => navigate(location.path, true)} disabled={choosing}
              className={'flex h-7 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-[11.5px] hover:bg-[var(--bg-hover)] ' +
                (location.path === listing.path ? 'bg-[var(--bg-active)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
              <Icon size={13} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
              <span className="max-w-32 truncate">{location.name || t(locationKeys[location.kind])}</span>
            </button>;
          })}
        </nav> : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
            <div className="flex h-7 min-w-[min(100%,9em)] flex-1 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 focus-within:border-[var(--accent)]">
              <Search size={13} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
              <input aria-label={t('workspacePicker.filter')} placeholder={t('workspacePicker.filter')} type="text"
                value={request.query} maxLength={256} onChange={event => changeQuery(event.target.value)} disabled={choosing}
                autoComplete="off" className="min-w-0 flex-1 bg-transparent text-[11.5px] outline-none placeholder:text-[var(--text-muted)]" />
            </div>
            <select aria-label={t('workspacePicker.sort')} value={request.sort}
              onChange={event => changeOptions({ sort: event.target.value as Sort })} disabled={choosing}
              className="h-7 cursor-pointer rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-1.5 text-[11px] text-[var(--text-secondary)]">
              <option value="name-asc">{t('workspacePicker.nameAsc')}</option>
              <option value="name-desc">{t('workspacePicker.nameDesc')}</option>
            </select>
            <label className="flex shrink-0 cursor-pointer items-center gap-1 text-[11px] text-[var(--text-secondary)]">
              <input type="checkbox" checked={request.showHidden} onChange={event => changeOptions({ showHidden: event.target.checked })}
                disabled={choosing} className="size-3.5 accent-[var(--accent)]" />
              {t('workspacePicker.hidden')}
            </label>
          </div>

          {error && <div role="alert" className="flex shrink-0 items-start gap-2 px-3 pt-2 text-[12px] text-rose-500 dark:text-rose-200">
            <span className="flex-1">{t(errorKeys[error] ?? 'workspacePicker.unavailable')}</span>
            {!chooseError && <Button size="xs" variant="ghost" onClick={() => run({ ...request, delay: undefined, initial: false })}>
              {t('workspacePicker.tryAgain')}
            </Button>}
          </div>}
          <div ref={scroller} className="min-h-0 flex-1 overflow-auto overscroll-contain p-1.5">
            <div ref={list} role="listbox" tabIndex={0} aria-busy={busy || choosing}
              aria-label={t(mode === 'directory' ? 'workspacePicker.folders' : 'workspacePicker.entries')}
              aria-activedescendant={activeOptionId} onKeyDown={listKeys}
              className="min-h-7 rounded-md outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent)]">
              {entries.map((entry, index) => {
                const active = entry.path === highlight;
                const Icon = entry.kind === 'directory' ? Folder : File;
                return <div key={entry.path} id={id + '-entry-' + index} role="option" aria-selected={active}
                  aria-description={t(entry.kind === 'directory' ? 'workspacePicker.folder' : 'workspacePicker.file')}
                  aria-disabled={busy || choosing || undefined} title={entry.path} onClick={() => { if (!busy && !choosing) { list.current?.focus({ preventScroll: true }); setHighlight(entry.path); } }}
                  onDoubleClick={() => activate(entry)}
                  className={'flex min-h-7 min-w-0 cursor-pointer select-none items-center gap-2 rounded-md px-2 text-[12px] ' +
                    (active ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]') +
                    (busy || choosing ? ' opacity-60' : '')}>
                  <Icon size={15} aria-hidden className={'shrink-0 ' + (entry.hidden ? 'opacity-55' : 'text-[var(--text-muted)]')} />
                  <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                  {entry.kind === 'directory' && <ChevronRight size={13} aria-hidden className="shrink-0 text-[var(--text-muted)]" />}
                </div>;
              })}
            </div>
            {status && <div role="status" className="flex items-center gap-1.5 px-2 py-3 text-[12px] text-[var(--text-muted)]">
              {busy && <LoaderCircle size={13} aria-hidden className="animate-spin" />}{status}
            </div>}
          </div>

          {!busy && listing && ((listing.nextOffset !== null) || partial) && (
            <div className="flex shrink-0 items-center justify-between gap-2 px-3 pb-2 text-[11px] text-[var(--text-muted)]">
              <span>{partial ? t('workspacePicker.partial') : ''}</span>
              {listing.nextOffset !== null && (
                <Button size="xs" variant="ghost" disabled={choosing}
                  onClick={() => run({ ...request, path: listing.path, offset: listing.nextOffset!, delay: undefined, initial: false, updateAddress: false }, true)}>
                  {t('workspacePicker.loadMore')}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-3 py-2.5 sm:px-4">
        <span id={id + '-selection'} title={target} className="mr-auto min-w-0 truncate font-mono text-[10.5px] text-[var(--text-muted)]">{target}</span>
        <Button size="md" variant="ghost" onClick={close}>{t('common.cancel')}</Button>
        <Button size="md" variant="primary" aria-describedby={target ? id + '-selection' : undefined} disabled={choosing || !target} onClick={() => void choose(target)}>
          {choosing && <LoaderCircle size={13} aria-hidden className="animate-spin" />}{title}
        </Button>
      </footer>
    </div>
  </Dialog>;
}
