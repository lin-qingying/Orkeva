import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { WorkspacePickerRequest, WorkspacePickerResponse } from '@orkeva/shared';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronRight, Code2, Eye, EyeOff, File, FileArchive,
  FileImage, FileText, Folder, FolderOpen, HardDrive, Home, LoaderCircle, RefreshCw, Search, X,
} from 'lucide-react';
import { installFilePickerShortcutSession, type FilePickerShortcut } from '../../subsystems/keybindings/file-picker-shortcuts';
import { FILE_PICKER_SCOPE } from '../../subsystems/keybindings/file-picker-shortcut-definitions';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { Button } from './Button';
import { Dialog, type DialogLayer } from './Dialog';
import { ShortcutAffordance } from './ShortcutHint';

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
  initial?: boolean; updateAddress?: boolean; historyIndex?: number; refresh?: boolean; restored?: boolean;
};
type BrowseState = { completed?: Browse; listing?: Listing; listedFrom?: Browse; error?: ErrorReason };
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
// Floating keycaps never take space from controls. Keep simultaneous history
// hints on different sides; the upper-folder hint sits inside the toolbar line.
const pickerHintClass = 'absolute z-30 max-w-[min(12rem,calc(100cqw-3rem))] overflow-hidden whitespace-nowrap';
const aboveStart = pickerHintClass + ' bottom-full left-0 mb-0.5';
const belowStart = pickerHintClass + ' left-0 top-full mt-0.5';
const aboveEnd = pickerHintClass + ' bottom-full right-0 mb-0.5';
const beforeControl = pickerHintClass + ' right-full top-1/2 mr-0.5 -translate-y-1/2';
const afterControl = pickerHintClass + ' left-full top-1/2 ml-0.5 -translate-y-1/2';
const fieldHintClass = 'absolute left-0 z-30 max-w-[min(12rem,calc(100cqw-8rem))] overflow-hidden whitespace-nowrap';
const rowHintClass = pickerHintClass + ' right-4 top-1/2 -translate-y-1/2';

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

export function workspacePickerLocationReady(directory: string | undefined, address: string, pending: boolean, failed: boolean) {
  return directory !== undefined && directory === address && !pending && !failed;
}

/** The visible directory is confirmed, not whichever child has keyboard focus. */
export function workspacePickerTarget(mode: Mode, directory: string | undefined, address: string, selected?: ListingEntry) {
  if (!workspacePickerLocationReady(directory, address, false, false)) return undefined;
  return mode === 'directory' ? directory : selected?.kind === 'file' ? selected.path : undefined;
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
  const [highlight, setHighlight] = useState<string | null>(null);
  const [listHasFocus, setListHasFocus] = useState(false);
  const [many, setMany] = useState<ListingEntry[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [limitExceeded, setLimitExceeded] = useState(false);
  const [chooseError, setChooseError] = useState<ErrorReason>();
  const pickerRoot = useRef<HTMLDivElement>(null);
  const dialogLayer = useRef<DialogLayer>(null);
  const shortcutHandlers = useRef<{
    isEnabled(action: FilePickerShortcut): boolean;
    execute(action: FilePickerShortcut): void;
  } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const addressComposing = useRef(false);
  const composingEnter = useRef(false);
  const modifiedAddressEnter = useRef(false);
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
  const navigationLoading = busy && (request.initial || request.updateAddress);
  const addressUnresolved = Boolean(listing && address !== listing.path);
  const locationReady = workspacePickerLocationReady(listing?.path, address, busy, Boolean(view.error));
  const previousListing = Boolean(listing && !navigationLoading && (addressUnresolved || view.error));
  const escapeRestoresAddress = Boolean(listing && !choosing && (addressUnresolved || navigationLoading || view.error));
  const searchAvailable = Boolean(listing && !navigationLoading && !addressUnresolved && !view.error);
  const canConfirm = locationReady && !choosing;
  const entries = navigationLoading ? [] : listing?.entries ?? [];
  const activeIndex = entries.findIndex(entry => entry.path === highlight);
  const activeEntry = activeIndex >= 0 ? entries[activeIndex] : undefined;
  const activeOptionId = entries.length ? id + '-entry-' + Math.max(0, activeIndex) : undefined;
  const target = locationReady && !multiple ? workspacePickerTarget(mode, listing?.path, address, activeEntry) : undefined;
  const paths = multiple && locationReady && onSelectMany ? many.map(entry => entry.path) : target ? [target] : [];
  if (multiple && locationReady && mode === 'directory' && onSelectMany && !paths.length && listing) paths.push(listing.path);
  const selectedPaths = new Set(many.map(entry => entry.path));
  const detail = multiple && locationReady && many.length ? t('workspacePicker.selectedCount', { count: many.length })
    : paths.length === 1 ? basename(paths[0]!) : '';

  useLayoutEffect(() => {
    mounted.current = true;
    const node = pickerRoot.current;
    const uninstall = node && installFilePickerShortcutSession(
      node,
      action => shortcutHandlers.current?.isEnabled(action) === true,
      action => { shortcutHandlers.current?.execute(action); },
      () => dialogLayer.current?.isTopmost() === true,
    );
    return () => {
      mounted.current = false;
      selectionSerial.current += 1;
      selectingRequest.current?.abort();
      if (uninstall) uninstall();
    };
  }, []);

  useEffect(() => {
    if (request.restored) return;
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
        }
        if (request.initial || request.updateAddress) {
          setHistory(previous => workspacePickerHistory(previous, next.path, request.historyIndex));
        }
        setView(prev => ({ completed: request, listedFrom: request,
          listing: request.offset && prev.listing ? mergeWorkspacePickerPage(prev.listing, next) : next,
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
    if (!path.trim() || selecting.current || busy && request.updateAddress && request.path === path) return;
    addressRevision.current += 1;
    setAddress(path);
    run({ path, query: '', showHidden: request.showHidden, sort: request.sort, offset: 0, updateAddress: true, historyIndex }, focusResult);
  };
  const stepHistory = (direction: -1 | 1) => {
    const next = history.index + direction;
    const path = history.paths[next];
    if (path) navigate(path, true, next);
  };
  const browseCurrent = (patch: Pick<Partial<Browse>, 'query' | 'showHidden' | 'sort' | 'delay' | 'refresh'>) => {
    if (!searchAvailable) return;
    run({ path: listing?.path, query: request.query, showHidden: request.showHidden, sort: request.sort, offset: 0, ...patch });
  };

  const go = (event: FormEvent) => {
    event.preventDefault();
    if (!addressComposing.current && !composingEnter.current && !modifiedAddressEnter.current) navigate(address);
  };

  const focusAddress = () => {
    if (choosing) return;
    addressInput.current?.focus({ preventScroll: true });
    addressInput.current?.select();
  };

  const restoreAddress = () => {
    if (!listing || selecting.current) return false;
    const restored: Browse = {
      path: listing.path, query: view.listedFrom?.query ?? '', showHidden: view.listedFrom?.showHidden ?? false,
      sort: view.listedFrom?.sort ?? 'name-asc', offset: 0, restored: true,
    };
    addressRevision.current += 1;
    browseSerial.current += 1;
    resultFocus.current = undefined;
    setAddress(listing.path);
    setRequest(restored);
    setView({ completed: restored, listing, listedFrom: restored });
    setChooseError(undefined);
    focusAddress();
    return true;
  };

  const escape = () => {
    if (addressComposing.current || composingEnter.current) return;
    if ((addressUnresolved || navigationLoading || view.error) && restoreAddress()) return;
    close();
  };

  const choose = async (targets: readonly string[]) => {
    if (!targets.length || !canConfirm || selecting.current) return;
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
    if (!canConfirm) return;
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
    if (!entry || !canConfirm) return;
    if (entry.kind === 'directory') navigate(entry.path, true);
    else if (mode === 'file') {
      if (multiple) selectEntry(entry, 'toggle');
      else void choose([entry.path]);
    }
  };

  const listFocused = () => list.current !== null && list.current.ownerDocument.activeElement === list.current;
  const moveFocus = (key: 'ArrowUp' | 'ArrowDown' | 'Home' | 'End', extend: boolean) => {
    const next = entries[workspacePickerMove(activeIndex, entries.length, key)];
    if (!next) return;
    if (multiple && !extend) {
      setHighlight(next.path);
      return;
    }
    if (multiple && !rangeAnchor.current) rangeAnchor.current = (activeEntry ?? entries[0])?.path;
    selectEntry(next, multiple ? 'range' : 'replace');
  };
  const listEntry = () => activeEntry ?? entries[0];
  shortcutHandlers.current = {
    isEnabled(action) {
      if (addressComposing.current || composingEnter.current) return false;
      switch (action) {
        case 'filePicker.cancel': return true;
        case 'filePicker.confirm': return canConfirm && paths.length > 0;
        case 'filePicker.focusLocation': return !choosing && addressInput.current !== null;
        case 'filePicker.focusFilter': return listFocused() && searchAvailable && !choosing && filterInput.current !== null;
        case 'filePicker.back': return !choosing && history.index > 0;
        case 'filePicker.forward': return !choosing && history.index < history.paths.length - 1;
        case 'filePicker.up': return !choosing && Boolean(listing?.parentPath);
        case 'filePicker.upFromList': return canConfirm && listFocused() && Boolean(listing?.parentPath);
        case 'filePicker.refresh': return searchAvailable && !busy && !choosing;
        case 'filePicker.toggleSelection': return (Boolean(multiple) || mode === 'file') && canConfirm && listFocused() && listEntry()?.kind === mode;
        case 'filePicker.extendSelection': return Boolean(multiple) && canConfirm && listFocused() && listEntry()?.kind === mode;
        case 'filePicker.activate':
        case 'filePicker.moveUp':
        case 'filePicker.moveDown':
        case 'filePicker.moveFirst':
        case 'filePicker.moveLast':
        case 'filePicker.extendUp':
        case 'filePicker.extendDown':
        case 'filePicker.extendFirst':
        case 'filePicker.extendLast': return canConfirm && listFocused() && entries.length > 0;
        default: return false;
      }
    },
    execute(action) {
      switch (action) {
        case 'filePicker.cancel': escape(); break;
        case 'filePicker.confirm': void choose(paths); break;
        case 'filePicker.focusLocation': focusAddress(); break;
        case 'filePicker.focusFilter': filterInput.current?.focus(); break;
        case 'filePicker.back': stepHistory(-1); break;
        case 'filePicker.forward': stepHistory(1); break;
        case 'filePicker.up':
        case 'filePicker.upFromList': if (listing?.parentPath) navigate(listing.parentPath, true); break;
        case 'filePicker.refresh': browseCurrent({ refresh: true }); break;
        case 'filePicker.activate': activate(listEntry()); break;
        case 'filePicker.toggleSelection':
        case 'filePicker.extendSelection': {
          const entry = listEntry();
          if (entry) selectEntry(entry, action === 'filePicker.extendSelection' ? 'range' : 'toggle');
          break;
        }
        case 'filePicker.moveUp':
        case 'filePicker.extendUp': moveFocus('ArrowUp', action === 'filePicker.extendUp'); break;
        case 'filePicker.moveDown':
        case 'filePicker.extendDown': moveFocus('ArrowDown', action === 'filePicker.extendDown'); break;
        case 'filePicker.moveFirst':
        case 'filePicker.extendFirst': moveFocus('Home', action === 'filePicker.extendFirst'); break;
        case 'filePicker.moveLast':
        case 'filePicker.extendLast': moveFocus('End', action === 'filePicker.extendLast'); break;
      }
    },
  };

  const addressError = !busy && (!request.updateAddress || request.path === address) ? view.error : undefined;
  const error = chooseError ?? addressError;
  const status = navigationLoading
    ? request.path ? t('workspacePicker.opening', { name: basename(request.path) }) : t('workspacePicker.loading')
    : busy && !request.offset ? t('workspacePicker.loading') : undefined;
  const notice = selectionError ?? (limitExceeded ? t('workspacePicker.tooMany', { count: maxSelections })
    : error ? t(errorKeys[error] ?? 'workspacePicker.unavailable') : undefined);
  const empty = locationReady && !notice && !entries.length;
  const partial = Boolean(listing?.truncated && listing.nextOffset === null);
  const SortIcon = request.sort === 'name-asc' ? ArrowDown : ArrowUp;
  const placeIcon = (kind: Listing['locations'][number]['kind']) => kind === 'home' ? Home : kind === 'project' ? FolderOpen : HardDrive;
  const cancelLabel = t('common.cancel');
  const goLabel = t('workspacePicker.go');
  const locationLabel = t('workspacePicker.location');
  const filterLabel = t('workspacePicker.filter');
  const activateLabel = t('keybinding.filePicker.activate');

  return <Dialog open onClose={close} delegateEscape layerRef={dialogLayer} hideHeader ariaLabel={title} trapFocus nested={nested}
    returnFocus={returnFocus} maxWidthClass="max-w-[820px]">
    <div ref={pickerRoot} className="@container flex h-[475px] min-h-0 max-h-[calc(100dvh-32px)] flex-col bg-[var(--bg-panel)] text-[var(--text-primary)]">
      <header className="flex shrink-0 items-center gap-3 px-4 pt-3 pb-2 @min-[620px]:px-5">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--accent-soft)] text-[var(--accent)]">
          <TitleIcon size={17} aria-hidden />
        </div>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold tracking-tight">{title}</h2>
        <PickerIcon commandId="filePicker.cancel" shortcutDisabled={escapeRestoresAddress} hintClassName={beforeControl}
          label={t('common.close')} onClick={close}><X size={17} /></PickerIcon>
      </header>
      {sourceNotice && <div className="shrink-0 px-4 pb-2 @min-[620px]:px-5">{sourceNotice}</div>}

      <div className="flex shrink-0 items-center gap-1.5 px-3 pb-3 @min-[620px]:gap-2 @min-[620px]:px-5">
        <div className="flex shrink-0 items-center gap-0.5">
          <PickerIcon commandId="filePicker.back" hintClassName={aboveStart} label={t('workspacePicker.back')} disabled={history.index <= 0 || choosing} onClick={() => stepHistory(-1)}><ArrowLeft size={15} /></PickerIcon>
          <PickerIcon commandId="filePicker.forward" hintClassName={belowStart} label={t('workspacePicker.forward')} disabled={history.index >= history.paths.length - 1 || choosing} onClick={() => stepHistory(1)}><ArrowRight size={15} /></PickerIcon>
          <PickerIcon commandId="filePicker.up" hintClassName={afterControl} label={t('workspacePicker.up')} disabled={!listing?.parentPath || choosing}
            onClick={() => { if (listing?.parentPath) navigate(listing.parentPath, true); }}><ArrowUp size={15} /></PickerIcon>
        </div>
        <form className="flex h-9 min-w-0 flex-1 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-1.5 focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-[var(--accent-soft)]" onSubmit={go}>
          <FolderOpen size={14} aria-hidden className="ml-0.5 shrink-0 text-[var(--accent)]" />
          <div className="relative min-w-0 flex-1">
            <ShortcutAffordance commandId="filePicker.focusLocation" scope={FILE_PICKER_SCOPE} label={locationLabel}
              disabled={choosing} className={fieldHintClass + ' bottom-full mb-0.5'} variant="compact">
              {({ triggerProps, hint }) => <>
                <input ref={addressInput} aria-label={locationLabel} data-dialog-initial-focus
                  {...triggerProps} spellCheck={false} autoComplete="off"
                  maxLength={4096} value={address} disabled={choosing} placeholder={t('workspacePicker.pathPlaceholder')}
                  aria-invalid={(Boolean(addressError) && request.path === address) || undefined}
                  aria-describedby={addressError ? id + '-location-error' : undefined}
                  onCompositionStart={() => { addressComposing.current = true; }}
                  onCompositionEnd={() => { addressComposing.current = false; }}
                  onKeyDown={event => {
                    if (event.key !== 'Enter' && event.nativeEvent.keyCode !== 229) return;
                    if (addressComposing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
                      composingEnter.current = true;
                      event.stopPropagation();
                      window.setTimeout(() => { composingEnter.current = false; }, 0);
                    } else {
                      // Modified Enter belongs to configurable picker commands, not native form submit.
                      composingEnter.current = false;
                      modifiedAddressEnter.current = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
                      if (modifiedAddressEnter.current) window.setTimeout(() => { modifiedAddressEnter.current = false; }, 0);
                    }
                  }}
                  onChange={event => {
                    addressRevision.current += 1;
                    setAddress(event.target.value);
                    setHighlight(null);
                    setChooseError(undefined);
                  }}
                  className="w-full bg-transparent px-1.5 font-mono text-[12px] outline-none placeholder:text-[var(--text-muted)]" />
                {hint}
              </>}
            </ShortcutAffordance>
          </div>
          <Button type="submit" size="xs" variant="ghost" disabled={!address.trim() || choosing || busy && request.path === address}>
            {goLabel}
          </Button>
        </form>
        <PickerIcon commandId="filePicker.refresh" hintClassName={aboveEnd} label={t('workspacePicker.refresh')} disabled={choosing || busy || !searchAvailable}
          onClick={() => browseCurrent({ refresh: true })}><RefreshCw size={15} /></PickerIcon>
      </div>

      <div className="mx-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] @min-[620px]:mx-5 @min-[620px]:flex-row">
        {listing?.locations.length ? <nav aria-label={t('workspacePicker.places')}
          className="flex shrink-0 gap-1 overflow-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-1.5 @min-[620px]:w-[150px] @min-[620px]:flex-col @min-[620px]:border-r @min-[620px]:border-b-0 @min-[620px]:p-2.5">
          <span aria-hidden className="hidden px-2 pt-1 pb-1.5 text-[10.5px] font-semibold text-[var(--text-muted)] @min-[620px]:block">{t('workspacePicker.places')}</span>
          {listing.locations.map(location => {
            const Icon = placeIcon(location.kind);
            const selected = !navigationLoading && location.path === listing.path;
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
              <div className="relative min-w-0 flex-1">
                <ShortcutAffordance commandId="filePicker.focusFilter" scope={FILE_PICKER_SCOPE} label={filterLabel}
                  disabled={!listHasFocus || !searchAvailable || choosing} className={fieldHintClass + ' top-full mt-0.5'} variant="compact">
                  {({ triggerProps, hint }) => <>
                    <input ref={filterInput} aria-label={filterLabel} {...triggerProps} placeholder={filterLabel} type="text"
                      value={request.query} maxLength={256} onChange={event => browseCurrent({ query: event.target.value, delay: 160 })}
                      disabled={!searchAvailable || choosing} autoComplete="off"
                      className="w-full bg-transparent text-[12px] outline-none placeholder:text-[var(--text-muted)]" />
                    {hint}
                  </>}
                </ShortcutAffordance>
              </div>
              {request.query && <button type="button" aria-label={t('workspacePicker.clearFilter')} disabled={!searchAvailable || choosing}
                onClick={() => browseCurrent({ query: '' })} className="cursor-pointer rounded text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X size={12} /></button>}
            </div>
            <PickerIcon label={t('workspacePicker.hidden')} pressed={request.showHidden} disabled={!searchAvailable || choosing}
              onClick={() => browseCurrent({ showHidden: !request.showHidden })}>
              {request.showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
            </PickerIcon>
          </div>

          {notice && <div id={id + '-location-error'} role="alert" className="flex shrink-0 items-center gap-2 border-b border-rose-500/20 bg-rose-500/8 px-3 py-2 text-[12px] text-rose-600 dark:text-rose-200">
            <span className="min-w-0 flex-1">{notice}</span>
            {error && !chooseError && !selectionError && <Button size="xs" variant="ghost" onClick={() => run({ ...request, delay: undefined, initial: false, refresh: false, restored: false })}>
              {t('workspacePicker.tryAgain')}
            </Button>}
          </div>}

          {previousListing && listing && <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--text-muted)]" title={listing.path}>
              {t('workspacePicker.previousFolder', { name: basename(listing.path) })}
            </span>
            <ShortcutAffordance commandId="filePicker.cancel" scope={FILE_PICKER_SCOPE} label={t('workspacePicker.returnToFolder')}
              disabled={!escapeRestoresAddress} className={aboveEnd} variant="compact">
              {({ triggerProps, hint }) => <Button size="xs" variant="ghost" className="relative" {...triggerProps} onClick={restoreAddress}>
                {t('workspacePicker.returnToFolder')}{hint}
              </Button>}
            </ShortcutAffordance>
          </div>}
          <div ref={scroller} className="min-h-0 flex-1 overflow-auto overscroll-contain">
            <div data-picker-table-header className="sticky top-0 z-10 grid h-8 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[11px] font-medium text-[var(--text-muted)] @min-[515px]:grid-cols-[minmax(0,1fr)_80px_14px]">
              <button type="button" onClick={() => browseCurrent({ sort: request.sort === 'name-asc' ? 'name-desc' : 'name-asc' })}
                disabled={!searchAvailable || choosing} title={t(request.sort === 'name-asc' ? 'workspacePicker.nameAsc' : 'workspacePicker.nameDesc')}
                className="flex min-w-0 items-center gap-1 text-left hover:text-[var(--text-primary)]">
                {t('workspacePicker.name')}<SortIcon size={11} aria-hidden />
                <span className="sr-only">{t(request.sort === 'name-asc' ? 'workspacePicker.nameAsc' : 'workspacePicker.nameDesc')}</span>
              </button>
              <span className="hidden @min-[515px]:block">{t('workspacePicker.kind')}</span>
              <span aria-hidden />
            </div>
            <ShortcutAffordance commandId="filePicker.activate" scope={FILE_PICKER_SCOPE} label={activateLabel}
              disabled={!listHasFocus || !canConfirm || !entries.length} className={rowHintClass} variant="compact" tooltip={false}>
              {({ triggerProps, hint }) => <div ref={list} role="listbox" tabIndex={0} aria-busy={busy || choosing} {...triggerProps}
                aria-label={t(mode === 'directory' ? 'workspacePicker.folders' : 'workspacePicker.entries')}
                aria-multiselectable={multiple || undefined} aria-activedescendant={activeOptionId}
                onFocus={event => { if (event.target === event.currentTarget) setListHasFocus(true); }}
                onBlur={event => { if (event.target === event.currentTarget) setListHasFocus(false); }}
                className="group/list min-h-10 px-1.5 py-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-soft)]">
                {entries.map((entry, index) => {
                  const active = entry.path === highlight;
                  const selected = multiple ? selectedPaths.has(entry.path) : active && entry.kind === 'file';
                  const eligible = entry.kind === mode;
                  const { Icon, color, ext } = entryAppearance(entry);
                  const kind = entry.kind === 'directory' ? t('workspacePicker.folder') :
                    ext ? t('workspacePicker.extension', { ext: ext.toUpperCase() }) : t('workspacePicker.file');
                  return <div key={entry.path} id={id + '-entry-' + index} role="option" aria-selected={multiple && !eligible ? undefined : selected}
                    aria-description={kind} aria-disabled={!canConfirm || undefined} title={entry.path}
                    onClick={event => {
                      if (!canConfirm) return;
                      list.current?.focus({ preventScroll: true });
                      const modified = event.ctrlKey || event.metaKey || event.shiftKey;
                      if (entry.kind === 'directory' && !(multiple && eligible && modified)) {
                        if (event.detail < 2) activate(entry);
                        return;
                      }
                      selectEntry(entry, event.shiftKey ? (event.ctrlKey || event.metaKey ? 'add-range' : 'range') :
                        event.ctrlKey || event.metaKey ? 'toggle' : 'replace');
                    }}
                    onDoubleClick={() => {
                      if (!multiple && entry.kind === 'file') activate(entry);
                    }}
                    className={'relative grid min-h-[34px] min-w-0 cursor-pointer select-none grid-cols-[minmax(0,1fr)_14px] items-center gap-2 rounded-md px-1.5 text-[12.5px] @min-[515px]:grid-cols-[minmax(0,1fr)_80px_14px] ' +
                      (selected ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]' : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]') +
                      (active ? ' ring-1 ring-inset ring-transparent group-focus-visible/list:ring-[var(--accent)]' : '') +
                      (!canConfirm ? ' cursor-default opacity-55' : '')}>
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
                    <span aria-hidden className="text-[var(--text-muted)]">
                      {entry.kind === 'directory' && <ChevronRight size={13} />}
                    </span>
                    {/* Activate targets the active list row, not every hovered path. */}
                    {index === Math.max(0, activeIndex) && hint}
                  </div>;
                })}
              </div>}
            </ShortcutAffordance>
            {status && <div role="status" aria-live="polite" title={navigationLoading ? request.path : undefined}
              className={'flex items-center gap-2 px-3 text-[12px] text-[var(--text-muted)] ' +
                (navigationLoading ? 'min-h-24 justify-center' : 'pb-4')}>
              <LoaderCircle size={14} aria-hidden className="shrink-0 animate-spin text-[var(--accent)]" /><span className="truncate">{status}</span>
            </div>}
            {empty && <div className="grid place-items-center gap-2 px-4 py-6 text-center text-[12px] text-[var(--text-muted)]" role="status">
              {request.query.trim() ? <Search size={21} aria-hidden /> : <FolderOpen size={21} aria-hidden />}
              {t(request.query.trim() ? 'workspacePicker.noMatches' : 'workspacePicker.empty')}
            </div>}
          </div>

          {listing && !navigationLoading && !previousListing && (listing.nextOffset !== null || partial) && (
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
            {navigationLoading ? '' : addressUnresolved || view.error ? t('workspacePicker.addressUnresolved') : t('workspacePicker.itemCount', { count: entries.length })}
          </span>}
          {multiple && many.length > 0 && <PickerIcon label={t('workspacePicker.clearSelection')} disabled={choosing} onClick={() => { setMany([]); rangeAnchor.current = undefined; setLimitExceeded(false); }}><X size={13} /></PickerIcon>}
        </div>
        <ShortcutAffordance commandId="filePicker.cancel" scope={FILE_PICKER_SCOPE} label={cancelLabel}
          disabled={escapeRestoresAddress} className={beforeControl} variant="compact">
          {({ triggerProps, hint }) => <Button size="md" variant="ghost" className="relative" aria-label={cancelLabel} {...triggerProps} onClick={close}>
            {cancelLabel}{hint}
          </Button>}
        </ShortcutAffordance>
        <ShortcutAffordance commandId="filePicker.confirm" scope={FILE_PICKER_SCOPE} label={title}
          disabled={choosing || !paths.length} className={aboveEnd} variant="compact">
          {({ triggerProps, hint }) => <Button size="md" variant="primary" className="relative" aria-label={title} {...triggerProps}
            aria-describedby={detail ? id + '-selection' : undefined} disabled={choosing || !paths.length} onClick={() => void choose(paths)}>
            {choosing && <LoaderCircle size={13} aria-hidden className="animate-spin" />}{title}{hint}
          </Button>}
        </ShortcutAffordance>
      </footer>
    </div>
  </Dialog>;
}

function PickerIcon({ label, children, onClick, disabled, pressed, commandId, hintClassName, shortcutDisabled }: {
  label: string; children: ReactNode; onClick(): void; disabled?: boolean; pressed?: boolean;
  commandId?: FilePickerShortcut; hintClassName?: string; shortcutDisabled?: boolean;
}) {
  const button = (triggerProps: { title?: string; 'aria-description'?: string; 'aria-keyshortcuts'?: string }, hint?: ReactNode) =>
    <button type="button" aria-label={label} title={label} {...triggerProps} onClick={onClick} disabled={disabled}
      aria-pressed={pressed} className={'relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-[var(--text-secondary)] ' +
        'hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:outline focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:opacity-35 ' +
        (pressed ? 'bg-[var(--accent-soft)] text-[var(--accent)]' : '')}>
      {children}{hint}
    </button>;
  return commandId ? <ShortcutAffordance commandId={commandId} scope={FILE_PICKER_SCOPE} label={label}
    disabled={disabled || shortcutDisabled} className={hintClassName} variant="compact">
    {({ triggerProps, hint }) => button(triggerProps, hint)}
  </ShortcutAffordance> : button({});
}
