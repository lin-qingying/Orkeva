import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { WorkspacePickerRequest, WorkspacePickerResponse } from '@orkeva/shared';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronRight, Code2, Eye, EyeOff, File, FileArchive,
  FileImage, FileText, Folder, FolderOpen, HardDrive, Home, LoaderCircle, Pencil, RefreshCw, Search, X,
} from 'lucide-react';
import { suspendWorkbenchShortcutInput } from '../../subsystems/keybindings/recording';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { Button } from './Button';
import { Dialog } from './Dialog';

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
  multiple?: boolean;
  maxSelections?: number;
  requestPicker: (request: WorkspacePickerRequest, signal?: AbortSignal) => Promise<Result>;
  onSelect(path: string, result: Selected): void | Promise<void>;
  onSelectMany?: (entries: Selected[]) => void | Promise<void>;
  sourceNotice?: ReactNode;
  selectionError?: string;
  onClose(): void;
};

type Browse = {
  path?: string; query: string; showHidden: boolean; sort: Sort; offset: number; delay?: number;
  initial?: boolean; updateAddress?: boolean; historyIndex?: number; refresh?: boolean;
};
type BrowseState = { completed?: Browse; listing?: Listing; error?: ErrorReason };
type History = { paths: string[]; index: number };
type SelectionAction = 'replace' | 'toggle' | 'range' | 'add-range';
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

export function workspacePickerHistory(history: History, path: string, index?: number): History {
  if (index !== undefined && history.paths[index] === path) return { ...history, index };
  if (history.paths[history.index] === path) return history;
  const paths = [...history.paths.slice(0, history.index + 1), path].slice(-40);
  return { paths, index: paths.length - 1 };
}

export function workspacePickerSelection(
  previous: readonly ListingEntry[], entries: readonly ListingEntry[], target: ListingEntry,
  mode: Mode, action: SelectionAction, anchor?: string,
): ListingEntry[] {
  if (target.kind !== mode) return [...previous];
  if (action === 'toggle' && previous.some(entry => entry.path === target.path)) {
    return previous.filter(entry => entry.path !== target.path);
  }
  const targetIndex = entries.findIndex(entry => entry.path === target.path);
  const anchorIndex = anchor ? entries.findIndex(entry => entry.path === anchor) : -1;
  const range = (action === 'range' || action === 'add-range') && targetIndex >= 0 && anchorIndex >= 0;
  const picking = range ? entries.slice(Math.min(targetIndex, anchorIndex), Math.max(targetIndex, anchorIndex) + 1) : [target];
  const selected = new Map((action === 'add-range' || action === 'toggle' ? previous : []).map(entry => [entry.path, entry]));
  for (const entry of picking) if (entry.kind === mode) selected.set(entry.path, entry);
  return [...selected.values()];
}

/** An edited or invalid address cannot silently select the previously displayed directory. */
export function workspacePickerTarget(mode: Mode, directory: string | undefined, address: string, selected?: ListingEntry) {
  if (!directory) return undefined;
  if (selected?.kind === mode) return selected.path;
  return mode === 'directory' && address === directory ? directory : undefined;
}

function basename(path: string) { return path.split(/[\\/]/u).filter(Boolean).at(-1) ?? path; }

function entryAppearance(entry: ListingEntry) {
  if (entry.kind === 'directory') return { Icon: Folder, color: 'text-[var(--accent)]', ext: '' };
  const ext = entry.name.split('.').at(-1)?.toLowerCase() ?? '';
  if (/^(ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|kt|cs|rb|cpp|c|h|sh|ps1|sql|html|css)$/.test(ext)) {
    return { Icon: Code2, color: 'text-indigo-600 dark:text-indigo-300', ext };
  }
  if (/^(png|jpe?g|gif|avif|webp|svg|ico|bmp)$/.test(ext)) return { Icon: FileImage, color: 'text-teal-600 dark:text-teal-300', ext };
  if (/^(zip|gz|tar|7z|rar)$/.test(ext)) return { Icon: FileArchive, color: 'text-amber-600 dark:text-amber-300', ext };
  if (/^(md|txt|json|yaml|yml|pdf|toml|ini|log|xml)$/.test(ext)) return { Icon: FileText, color: 'text-[var(--text-secondary)]', ext };
  return { Icon: File, color: 'text-[var(--text-muted)]', ext: ext !== entry.name.toLowerCase() && ext.length <= 8 ? ext : '' };
}

export function WorkspacePathPicker(props: WorkspacePathPickerProps) {
  if (!props.open) return null;
  return <WorkspacePathPickerSession key={JSON.stringify([props.mode, props.projectId, props.initialPath, props.extensions])} {...props} />;
}

function WorkspacePathPickerSession({
  mode, projectId, initialPath, extensions, returnFocus, nested, multiple, maxSelections = 32, requestPicker, onSelect,
  onSelectMany, sourceNotice, selectionError, onClose,
}: WorkspacePathPickerProps) {
  const { t } = useI18n();
  const id = useId();
  const title = t(multiple ? (mode === 'directory' ? 'workspacePicker.selectFolders' : 'workspacePicker.selectFiles')
    : (mode === 'directory' ? 'workspacePicker.selectFolder' : 'workspacePicker.selectFile'));
  const TitleIcon = mode === 'directory' ? FolderOpen : File;
  const [request, setRequest] = useState<Browse>(() => ({
    path: initialPath || undefined, query: '', showHidden: false, sort: 'name-asc', offset: 0, initial: true,
  }));
  const [view, setView] = useState<BrowseState>({});
  const [history, setHistory] = useState<History>({ paths: [], index: -1 });
  const [address, setAddress] = useState(initialPath ?? '');
  const [locationEditing, setLocationEditing] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [many, setMany] = useState<ListingEntry[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [limitExceeded, setLimitExceeded] = useState(false);
  const [chooseError, setChooseError] = useState<ErrorReason>();
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const crumbs = useRef<HTMLElement>(null);
  const openedPath = useRef<string | undefined>(undefined);
  const rangeAnchor = useRef<string | undefined>(undefined);
  const addressRevision = useRef(0);
  const selectionSerial = useRef(0);
  const browseSerial = useRef(0);
  const selectingRequest = useRef<AbortController | null>(null);
  const selecting = useRef(false);
  const mounted = useRef(false);
  const resultFocus = useRef<{ source: Element | null } | undefined>(undefined);
  const requester = useRef(requestPicker);
  requester.current = requestPicker;
  // Session is keyed on extension values above. Ignore caller array identity between renders.
  const filterExtensions = useRef(extensions?.length ? [...extensions] : undefined);

  const { listing } = view;
  const busy = view.completed !== request;
  const entries = listing?.entries ?? [];
  const activeIndex = entries.findIndex(entry => entry.path === highlight);
  const activeEntry = activeIndex >= 0 ? entries[activeIndex] : undefined;
  const activeOptionId = entries.length ? id + '-entry-' + Math.max(0, activeIndex) : undefined;
  const target = busy || multiple ? undefined : workspacePickerTarget(mode, listing?.path, address, activeEntry);
  const paths = multiple && !busy && onSelectMany ? many.map(entry => entry.path) : target ? [target] : [];
  const selectedPaths = new Set(many.map(entry => entry.path));
  const addressUnresolved = Boolean(listing && address !== listing.path);
  const detail = multiple ? (many.length ? t('workspacePicker.selectedCount', { count: many.length }) : '') : target ? basename(target) : '';
  const searchVisible = !busy || Boolean(listing);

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
        result = await requester.current({
          action: 'browse', mode, projectId, path: request.path, query: request.query || undefined,
          showHidden: request.showHidden, offset: request.offset, sort: request.sort,
          extensions: filterExtensions.current, ...(request.refresh ? { refresh: true } : {}),
        }, controller.signal);
        if (!controller.signal.aborted && serial === browseSerial.current && request.initial && request.path && result.status === 'error' && result.reason !== 'unavailable') {
          result = await requester.current({
            action: 'browse', mode, projectId, showHidden: request.showHidden, sort: request.sort, extensions: filterExtensions.current,
          }, controller.signal);
        }
      } catch {
        result = { status: 'error', reason: 'unavailable' };
      }
      if (controller.signal.aborted || serial !== browseSerial.current || !mounted.current) return;
      if (result.status === 'listing') {
        const next = result;
        if (openedPath.current !== undefined && openedPath.current !== next.path) {
          setMany([]);
          rangeAnchor.current = undefined;
        }
        openedPath.current = next.path;
        if ((request.initial || request.updateAddress) && revision === addressRevision.current) {
          setAddress(next.path);
          if (request.updateAddress) setLocationEditing(false);
        }
        if (request.initial || request.updateAddress) {
          setHistory(previous => workspacePickerHistory(previous, next.path, request.historyIndex));
        }
        setView(prev => ({ completed: request,
          listing: request.offset && prev.listing ? mergeWorkspacePickerPage(prev.listing, next) : next,
        }));
      } else {
        setView(prev => ({ ...prev, completed: request, error: result.status === 'error' ? result.reason : 'unavailable' }));
      }
    }, request.delay ?? 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [mode, projectId, request]);

  useLayoutEffect(() => {
    if (crumbs.current) crumbs.current.scrollLeft = crumbs.current.scrollWidth;
  }, [listing?.path, locationEditing]);

  useLayoutEffect(() => {
    if (!locationEditing) return;
    addressInput.current?.focus({ preventScroll: true });
    addressInput.current?.select();
  }, [locationEditing]);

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
    const bodyTop = bounds.top + (box.querySelector('[data-picker-table-header]')?.getBoundingClientRect().height ?? 0);
    if (rowBounds.top < bodyTop) box.scrollTop += rowBounds.top - bodyTop;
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
    setLimitExceeded(false);
    setRequest(next);
  };
  const navigate = (path: string, focusResult = false, historyIndex?: number) => {
    if (!path.trim() || choosing) return;
    run({ path, query: '', showHidden: request.showHidden, sort: request.sort, offset: 0, updateAddress: true, historyIndex }, focusResult);
  };
  const stepHistory = (direction: -1 | 1) => {
    const next = history.index + direction;
    const path = history.paths[next];
    if (path && !busy) navigate(path, true, next);
  };
  const browseCurrent = (patch: Pick<Partial<Browse>, 'query' | 'showHidden' | 'sort' | 'delay' | 'refresh'>) => {
    run({ path: listing?.path ?? request.path, query: request.query, showHidden: request.showHidden, sort: request.sort, offset: 0, ...patch });
  };
  const go = (event: FormEvent) => { event.preventDefault(); navigate(address, true); };

  const editLocation = () => {
    if (choosing) return;
    setLocationEditing(true);
    addressInput.current?.select();
  };
  const discardLocation = () => {
    setAddress(listing?.path ?? '');
    addressRevision.current += 1;
    setLocationEditing(false);
    list.current?.focus({ preventScroll: true });
  };

  const choose = async (targets: readonly string[]) => {
    if (!targets.length || busy || selecting.current) return;
    const serial = ++selectionSerial.current;
    const controller = new AbortController();
    selectingRequest.current = controller;
    selecting.current = true;
    setChoosing(true);
    setChooseError(undefined);
    setLimitExceeded(false);
    try {
      const confirmed: Selected[] = [];
      // Never attach partial results. Bound concurrency when a range is selected.
      for (let index = 0; index < targets.length; index += 4) {
        const results = await Promise.all(targets.slice(index, index + 4).map(path => requester.current({
          action: 'select', mode, projectId, path, extensions: filterExtensions.current,
        }, controller.signal)));
        if (!mounted.current || serial !== selectionSerial.current) return;
        for (const result of results) {
          if (result.status !== 'selected' || result.kind !== mode) {
            setChooseError(result.status === 'error' ? result.reason : 'not-selectable');
            return;
          }
          confirmed.push(result);
        }
      }
      if (multiple) await onSelectMany?.(confirmed);
      else if (confirmed[0]) await onSelect(confirmed[0].path, confirmed[0]);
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

  const selectEntry = (entry: ListingEntry, action: SelectionAction = 'replace') => {
    if (busy || choosing) return;
    setHighlight(entry.path);
    setChooseError(undefined);
    setLimitExceeded(false);
    if (multiple && entry.kind === mode) {
      const anchor = rangeAnchor.current;
      const next = workspacePickerSelection(many, entries, entry, mode, action, anchor);
      if (next.length > maxSelections) {
        setLimitExceeded(true);
        return;
      }
      setMany(next);
      if (action === 'replace' || action === 'toggle' || !anchor) rangeAnchor.current = entry.path;
    }
  };

  const activate = (entry?: ListingEntry) => {
    if (!entry || busy || choosing) return;
    if (entry.kind === 'directory') navigate(entry.path, true);
    else if (mode === 'file') {
      if (multiple) selectEntry(entry, 'toggle');
      else void choose([entry.path]);
    }
  };

  const listKeys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.altKey) return;
    if (event.ctrlKey || event.metaKey) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'Backspace'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy || choosing) return;
    const entry = activeEntry ?? entries[0];
    if (event.key === 'Enter') activate(entry);
    else if (event.key === 'Backspace') { if (listing?.parentPath) navigate(listing.parentPath, true); }
    else if (event.key === ' ') { if (entry) selectEntry(entry, event.shiftKey ? 'range' : 'toggle'); }
    else {
      const move = workspacePickerMove(activeIndex, entries.length, event.key);
      const next = move >= 0 ? entries[move] : undefined;
      if (next) {
        if (multiple && !event.shiftKey) setHighlight(next.path);
        else {
          if (multiple && !rangeAnchor.current) rangeAnchor.current = entry?.path;
          selectEntry(next, multiple ? 'range' : 'replace');
        }
      }
    }
  };
  const pickerKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'l') {
      event.preventDefault(); event.stopPropagation(); editLocation();
    }
    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && event.target === list.current) {
      event.preventDefault(); event.stopPropagation(); filterInput.current?.focus();
    }
    if (event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp'].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      if (event.key === 'ArrowUp') { if (listing?.parentPath) navigate(listing.parentPath, true); }
      else stepHistory(event.key === 'ArrowLeft' ? -1 : 1);
    }
  };

  const error = chooseError ?? (!busy ? view.error : undefined);
  const status = busy && !request.offset ? t('workspacePicker.loading') : undefined;
  const notice = selectionError ?? (limitExceeded ? t('workspacePicker.tooMany', { count: maxSelections })
    : error ? t(errorKeys[error] ?? 'workspacePicker.unavailable') : undefined);
  const empty = !busy && !notice && listing && !entries.length;
  const partial = Boolean(listing?.truncated && listing.nextOffset === null);
  const SortIcon = request.sort === 'name-asc' ? ArrowDown : ArrowUp;
  const placeIcon = (kind: Listing['locations'][number]['kind']) => kind === 'home' ? Home : kind === 'project' ? FolderOpen : HardDrive;

  return <Dialog open onClose={close} hideHeader ariaLabel={title} trapFocus nested={nested}
    returnFocus={returnFocus} maxWidthClass="max-w-[820px]">
    <div className="@container flex h-[475px] min-h-0 max-h-[calc(100dvh-32px)] flex-col bg-[var(--bg-panel)] text-[var(--text-primary)]"
      onKeyDownCapture={pickerKeys}>
      <header className="flex shrink-0 items-center gap-3 px-4 pt-3 pb-2 @min-[620px]:px-5">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--accent-soft)] text-[var(--accent)]">
          <TitleIcon size={17} aria-hidden />
        </div>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight">{title}</h2>
        <PickerIcon label={t('common.close')} onClick={close}><X size={17} /></PickerIcon>
      </header>
      {sourceNotice && <div className="shrink-0 px-4 pb-2 @min-[620px]:px-5">{sourceNotice}</div>}

      <div className="flex shrink-0 items-center gap-1.5 px-3 pb-3 @min-[620px]:gap-2 @min-[620px]:px-5">
        <div className="flex shrink-0 items-center gap-0.5">
          <PickerIcon label={t('workspacePicker.back')} disabled={history.index <= 0 || busy || choosing} onClick={() => stepHistory(-1)}><ArrowLeft size={15} /></PickerIcon>
          <PickerIcon label={t('workspacePicker.forward')} disabled={history.index >= history.paths.length - 1 || busy || choosing} onClick={() => stepHistory(1)}><ArrowRight size={15} /></PickerIcon>
          <PickerIcon label={t('workspacePicker.up')} disabled={!listing?.parentPath || choosing}
            onClick={() => { if (listing?.parentPath) navigate(listing.parentPath, true); }}><ArrowUp size={15} /></PickerIcon>
        </div>
        {locationEditing ? <form className="flex h-9 min-w-0 flex-1 items-center rounded-lg border border-[var(--accent)] bg-[var(--bg-input)] px-0.5 focus-within:ring-1 focus-within:ring-[var(--accent-soft)]" onSubmit={go}>
          <input ref={addressInput} aria-label={t('workspacePicker.location')} spellCheck={false} autoComplete="off"
            maxLength={4096} value={address} disabled={choosing} placeholder={t('workspacePicker.pathPlaceholder')}
            onChange={event => {
              addressRevision.current += 1;
              setAddress(event.target.value);
              setHighlight(null);
              setMany([]);
              rangeAnchor.current = undefined;
              setChooseError(undefined);
            }}
            className="min-w-0 flex-1 bg-transparent px-2 font-mono text-[12px] outline-none placeholder:text-[var(--text-muted)]" />
          <Button type="submit" size="xs" variant="ghost" disabled={!address.trim() || choosing}>{t('workspacePicker.go')}</Button>
          <PickerIcon label={t('workspacePicker.dismissAddress')} onClick={discardLocation}><X size={13} /></PickerIcon>
        </form> : <div className="flex h-9 min-w-0 flex-1 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-1.5">
          <FolderOpen size={14} aria-hidden className="ml-0.5 shrink-0 text-[var(--accent)]" />
          <nav ref={crumbs} aria-label={t('workspacePicker.breadcrumbs')} className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap [scrollbar-width:none]">
            {listing?.breadcrumbs.map((crumb, index) => {
              const last = index === listing.breadcrumbs.length - 1;
              return <span key={crumb.path} className="flex shrink-0 items-center gap-0.5">
                {index > 0 && <ChevronRight size={11} aria-hidden className="text-[var(--text-muted)]" />}
                {last ? <button type="button" aria-current="location" title={crumb.path} onClick={editLocation} disabled={choosing}
                className="max-w-56 cursor-pointer truncate rounded bg-[var(--bg-active)] px-1.5 py-0.5 text-[12px] font-medium hover:bg-[var(--bg-hover)]">{crumb.name}</button>
                  : <button type="button" title={crumb.path} disabled={choosing} onClick={() => navigate(crumb.path, true)}
                    className="max-w-[110px] cursor-pointer truncate rounded px-1 py-0.5 text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
                    {crumb.name}
                  </button>}
              </span>;
            })}
            {!listing && <span className="min-w-0 flex-1 truncate px-1 text-[12px] text-[var(--text-muted)]">{request.path || t('workspacePicker.location')}</span>}
          </nav>
          <PickerIcon label={t('workspacePicker.editLocation')} onClick={editLocation} disabled={choosing}><Pencil size={13} /></PickerIcon>
        </div>}
        <PickerIcon label={t('workspacePicker.refresh')} disabled={choosing || busy}
          onClick={() => browseCurrent({ refresh: true })}><RefreshCw size={15} /></PickerIcon>
      </div>

      <div className="mx-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] @min-[620px]:mx-5 @min-[620px]:flex-row">
        {listing?.locations.length ? <nav aria-label={t('workspacePicker.places')}
          className="flex shrink-0 gap-1 overflow-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-1.5 @min-[620px]:w-[150px] @min-[620px]:flex-col @min-[620px]:border-r @min-[620px]:border-b-0 @min-[620px]:p-2.5">
          <span aria-hidden className="hidden px-2 pt-1 pb-1.5 text-[10.5px] font-semibold text-[var(--text-muted)] @min-[620px]:block">{t('workspacePicker.places')}</span>
          {listing.locations.map(location => {
            const Icon = placeIcon(location.kind);
            const selected = location.path === listing.path;
            return <button key={location.kind + ':' + location.path} type="button" title={location.path}
              onClick={() => navigate(location.path, true)} disabled={choosing} aria-current={selected ? 'location' : undefined}
              className={'flex h-8 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[12px] hover:bg-[var(--bg-hover)] ' +
                (selected ? 'bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
              <Icon size={14} aria-hidden className={'shrink-0 ' + (selected ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]')} />
              <span className="max-w-32 truncate">{location.name || t(locationKeys[location.kind])}</span>
            </button>;
          })}
        </nav> : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5">
            <div className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 focus-within:border-[var(--accent)]">
              {busy ? <LoaderCircle size={13} aria-hidden className="shrink-0 animate-spin text-[var(--accent)]" />
                : <Search size={13} aria-hidden className="shrink-0 text-[var(--text-muted)]" />}
              <input ref={filterInput} aria-label={t('workspacePicker.filter')} placeholder={t('workspacePicker.filter')} type="text"
                value={request.query} maxLength={256} onChange={event => browseCurrent({ query: event.target.value, delay: 160 })} disabled={!searchVisible || choosing}
                autoComplete="off" className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--text-muted)]" />
              {request.query && <button type="button" aria-label={t('workspacePicker.clearFilter')} disabled={choosing}
                onClick={() => browseCurrent({ query: '' })} className="cursor-pointer rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X size={12} /></button>}
            </div>
            <PickerIcon label={t('workspacePicker.hidden')} pressed={request.showHidden} disabled={choosing}
              onClick={() => browseCurrent({ showHidden: !request.showHidden })}>
              {request.showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
            </PickerIcon>
          </div>

          {notice && <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-rose-500/20 bg-rose-500/8 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-200">
            <span className="min-w-0 flex-1">{notice}</span>
            {error && !chooseError && !selectionError && <Button size="xs" variant="ghost" onClick={() => run({ ...request, delay: undefined, initial: false, refresh: false })}>
              {t('workspacePicker.tryAgain')}
            </Button>}
          </div>}

          <div ref={scroller} className="min-h-0 flex-1 overflow-auto overscroll-contain">
            <div data-picker-table-header className="sticky top-0 z-10 grid h-8 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--text-muted)] @min-[515px]:grid-cols-[minmax(0,1fr)_80px_14px]">
              <button type="button" onClick={() => browseCurrent({ sort: request.sort === 'name-asc' ? 'name-desc' : 'name-asc' })}
                disabled={choosing} title={t(request.sort === 'name-asc' ? 'workspacePicker.nameAsc' : 'workspacePicker.nameDesc')}
                className="flex min-w-0 items-center gap-1 text-left hover:text-[var(--text-primary)]">
                {t('workspacePicker.name')}<SortIcon size={11} aria-hidden />
                <span className="sr-only">{t(request.sort === 'name-asc' ? 'workspacePicker.nameAsc' : 'workspacePicker.nameDesc')}</span>
              </button>
              <span className="hidden @min-[515px]:block">{t('workspacePicker.kind')}</span>
              <span aria-hidden />
            </div>
            <div ref={list} role="listbox" tabIndex={0} data-dialog-initial-focus aria-busy={busy || choosing}
              aria-label={t(mode === 'directory' ? 'workspacePicker.folders' : 'workspacePicker.entries')}
              aria-multiselectable={multiple || undefined} aria-activedescendant={activeOptionId} onKeyDown={listKeys}
              className="group/list min-h-10 px-1.5 py-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-soft)]">
              {entries.map((entry, index) => {
                const active = entry.path === highlight;
                const selected = multiple ? selectedPaths.has(entry.path) : active;
                const eligible = entry.kind === mode;
                const { Icon, color, ext } = entryAppearance(entry);
                const kind = entry.kind === 'directory' ? t('workspacePicker.folder') :
                  ext ? t('workspacePicker.extension', { ext: ext.toUpperCase() }) : t('workspacePicker.file');
                return <div key={entry.path} id={id + '-entry-' + index} role="option" aria-selected={multiple && !eligible ? undefined : selected}
                  aria-description={kind} aria-disabled={busy || choosing || undefined} title={entry.path}
                  onClick={event => {
                    if (busy || choosing) return;
                    list.current?.focus({ preventScroll: true });
                    selectEntry(entry, event.shiftKey ? (event.ctrlKey || event.metaKey ? 'add-range' : 'range') :
                      event.ctrlKey || event.metaKey ? 'toggle' : 'replace');
                  }}
                  onDoubleClick={() => {
                    if (!multiple || entry.kind === 'directory') activate(entry);
                  }}
                  className={'relative grid min-h-[34px] min-w-0 cursor-pointer select-none grid-cols-[minmax(0,1fr)_14px] items-center gap-2 rounded-md px-1.5 text-[12.5px] @min-[515px]:grid-cols-[minmax(0,1fr)_80px_14px] ' +
                    (selected ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]' : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]') +
                    (active ? ' ring-1 ring-inset ring-transparent group-focus-visible/list:ring-[var(--accent)]' : '') +
                    (busy || choosing ? ' opacity-55' : '')}>
                  <span className="flex min-w-0 items-center gap-2">
                    {multiple && <span aria-hidden className={'grid size-4 shrink-0 place-items-center rounded border ' +
                      (eligible ? (selected ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]' :
                        'border-[var(--border-strong)] bg-[var(--bg-input)]') : 'invisible border-transparent')}
                      onClick={event => {
                        if (!eligible) return;
                        event.stopPropagation();
                        list.current?.focus({ preventScroll: true });
                        selectEntry(entry, event.shiftKey ? 'add-range' : 'toggle');
                      }}>{selected && <Check size={12} />}</span>}
                    <Icon size={16} aria-hidden className={'shrink-0 ' + color + (entry.hidden ? ' opacity-65' : '')} />
                    <span className={'min-w-0 truncate ' + (selected ? 'font-medium' : '')}>{entry.name}</span>
                  </span>
                  <span aria-hidden className="hidden min-w-0 truncate text-[11px] text-[var(--text-muted)] @min-[515px]:block">{kind}</span>
                  <span aria-hidden className="text-[var(--text-muted)]">{entry.kind === 'directory' && <ChevronRight size={13} />}</span>
                </div>;
              })}
            </div>
            {status && <div role="status" className="flex items-center gap-2 px-3 pb-4 text-[12px] text-[var(--text-muted)]">
              <LoaderCircle size={14} aria-hidden className="animate-spin text-[var(--accent)]" />{status}
            </div>}
            {empty && <div className="grid place-items-center gap-2 px-4 py-6 text-center text-[12px] text-[var(--text-muted)]" role="status">
              {request.query.trim() ? <Search size={21} aria-hidden /> : <FolderOpen size={21} aria-hidden />}
              {t(request.query.trim() ? 'workspacePicker.noMatches' : 'workspacePicker.empty')}
            </div>}
          </div>

          {listing && (listing.nextOffset !== null || partial) && (
            <div className="flex min-h-8 shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 text-[11px] text-[var(--text-muted)]">
              <span>{partial ? t('workspacePicker.partial') : ''}</span>
              {listing.nextOffset !== null && <Button size="xs" variant="ghost" disabled={choosing || busy}
                onClick={() => run({ path: listing.path, query: request.query, showHidden: request.showHidden, sort: request.sort, offset: listing.nextOffset! }, true)}>
                {busy && request.offset ? t('workspacePicker.loadingMore') : t('workspacePicker.loadMore')}
              </Button>}
            </div>
          )}
        </div>
      </div>

      <footer className="flex min-h-[60px] shrink-0 items-center justify-end gap-2 px-3 @min-[620px]:px-5">
        <div className="mr-auto flex min-w-0 items-center gap-2">
          {detail ? <span id={id + '-selection'} title={target} className="flex min-w-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-[11px]">
            {multiple ? <Check size={13} aria-hidden className="shrink-0 text-[var(--accent)]" /> :
              <TitleIcon size={13} aria-hidden className="shrink-0 text-[var(--accent)]" />}
            <span className="truncate">{detail}</span>
          </span> : <span className="truncate text-[11.5px] text-[var(--text-muted)]">
            {addressUnresolved ? t('workspacePicker.addressUnresolved') : t('workspacePicker.itemCount', { count: entries.length })}
          </span>}
          {multiple && many.length > 0 && <PickerIcon label={t('workspacePicker.clearSelection')} disabled={choosing} onClick={() => { setMany([]); rangeAnchor.current = undefined; setLimitExceeded(false); }}><X size={13} /></PickerIcon>}
        </div>
        <Button size="md" variant="ghost" onClick={close}>{t('common.cancel')}</Button>
        <Button size="md" variant="primary" aria-describedby={detail ? id + '-selection' : undefined} disabled={choosing || !paths.length}
          onClick={() => void choose(paths)}>
          {choosing && <LoaderCircle size={13} aria-hidden className="animate-spin" />}{title}
        </Button>
      </footer>
    </div>
  </Dialog>;
}

function PickerIcon({ label, children, onClick, disabled, pressed }: {
  label: string; children: ReactNode; onClick(): void; disabled?: boolean; pressed?: boolean;
}) {
  return <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled}
    aria-pressed={pressed} className={'inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] ' +
      'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:opacity-35 ' +
      (pressed ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : '')}>
    {children}
  </button>;
}
