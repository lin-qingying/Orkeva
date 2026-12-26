import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { WorkspacePickerRequest, WorkspacePickerResponse } from '@orkeva/shared';
import {
  ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronRight, Code2, CornerDownLeft, Eye, EyeOff, File, FileArchive,
  FileImage, FileText, Folder, FolderOpen, HardDrive, Home, LoaderCircle, RefreshCw, Search, X,
} from 'lucide-react';
import { installFilePickerShortcutSession, type FilePickerShortcut } from '../../subsystems/keybindings/file-picker-shortcuts';
import { FILE_PICKER_SCOPE } from '../../subsystems/keybindings/file-picker-shortcut-definitions';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { ActionButton, IconButton } from './ActionButton';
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
type ResultFocus = { source: Element | null; addressRevision: number };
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

/** One focused row for navigation, activation, visual highlight and aria-activedescendant.
 * The first available row has keyboard focus, not an implicit selection. */
export function workspacePickerActiveIndex(entries: readonly { path: string }[], highlightedPath: string | null): number {
  return entries.length ? Math.max(0, entries.findIndex(entry => entry.path === highlightedPath)) : -1;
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

export function workspacePickerMayFocusResults(
  pending: ResultFocus, active: Element | null, body: HTMLElement,
  addressRevision: number, failed: boolean, documentFocused: boolean,
) {
  return documentFocused && !failed && pending.addressRevision === addressRevision &&
    (!active || active === body || active === pending.source);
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
  const [singleSelection, setSingleSelection] = useState<string | null>(null);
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
  const resultFocus = useRef<ResultFocus | undefined>(undefined);
  const lastRevealedHighlight = useRef<string | null>(null);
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
  const activeIndex = workspacePickerActiveIndex(entries, highlight);
  const activeEntry = entries[activeIndex];
  const activeOptionId = activeEntry ? id + '-entry-' + activeIndex : undefined;
  const selectedEntry = entries.find(entry => entry.path === singleSelection);
  const target = locationReady && !multiple ? workspacePickerTarget(mode, listing?.path, address, selectedEntry) : undefined;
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
    const pending = resultFocus.current;
    resultFocus.current = undefined;
    if (pending && list.current) {
      const owner = list.current.ownerDocument;
      if (workspacePickerMayFocusResults(pending, owner.activeElement, owner.body, addressRevision.current,
        Boolean(view.error), owner.hasFocus())) list.current.focus({ preventScroll: true });
    }
    if (lastRevealedHighlight.current === highlight) return;
    lastRevealedHighlight.current = highlight;
    const box = scroller.current;
    const row = activeOptionId && box?.ownerDocument.getElementById(activeOptionId);
    if (!box || !row || !highlight || activeEntry?.path !== highlight) return;
    const bounds = box.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    const bodyTop = bounds.top + (box.querySelector('[data-picker-table-header]')?.getBoundingClientRect().height ?? 0);
    if (rowBounds.top < bodyTop) box.scrollTop += rowBounds.top - bodyTop;
    else if (rowBounds.bottom > bounds.bottom) box.scrollTop += rowBounds.bottom - bounds.bottom;
  }, [activeEntry?.path, activeOptionId, busy, view.error, highlight]);

  const close = () => {
    selectionSerial.current += 1;
    selectingRequest.current?.abort();
    onClose();
  };

  const run = (next: Browse, focusResult = false) => {
    if (selecting.current) return;
    browseSerial.current += 1;
    resultFocus.current = focusResult
      ? { source: list.current?.ownerDocument.activeElement ?? null, addressRevision: addressRevision.current }
      : undefined;
    if (!next.offset) {
      setHighlight(null);
      setSingleSelection(null);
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
    if (!addressComposing.current && !composingEnter.current && !modifiedAddressEnter.current) navigate(address, true);
  };

  const focusAddress = () => {
    if (choosing) return;
    resultFocus.current = undefined;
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
    list.current?.focus({ preventScroll: true });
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
    if (!multiple) {
      // Highlight survives a toggle-off; it is keyboard focus, not selection.
      setSingleSelection(previous => entry.kind === 'file' && mode === 'file' && (action !== 'toggle' || previous !== entry.path)
        ? entry.path : null);
    } else if (entry.kind === mode) {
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
    if (multiple && !rangeAnchor.current) rangeAnchor.current = activeEntry?.path;
    selectEntry(next, multiple ? 'range' : 'replace');
  };
  const listEntry = () => activeEntry;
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

  return <Dialog open onClose={close} delegateEscape layerRef={dialogLayer} panelFocusTarget={list} hideHeader ariaLabel={title} nested={nested}
    returnFocus={returnFocus} returnFocusAfterCommit maxWidthClass="max-w-[820px]">
    <div ref={pickerRoot} className="@container flex h-[475px] min-h-0 max-h-[calc(100dvh-32px)] flex-col bg-[var(--bg-panel)] text-[var(--text-primary)]">
      <header className="flex shrink-0 items-center gap-3 px-4 pt-3 pb-2 @min-[620px]:px-5">
        <div className="grid size-8 shrink-0 place-items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--accent-soft)] text-[var(--accent)]">
          <TitleIcon size={17} aria-hidden />
        </div>
        <h2 className="min-w-0 flex-1 truncate text-ui-15px font-semibold tracking-tight">{title}</h2>
        <IconButton commandId="filePicker.cancel" scope={FILE_PICKER_SCOPE} shortcutDisabled={escapeRestoresAddress}
          hintPlacement="before" hintConstraint="picker" hintVariant="compact" label={t('common.close')} icon={<X size={17} />} onClick={close} />
      </header>
      {sourceNotice && <div className="shrink-0 px-4 pb-2 @min-[620px]:px-5">{sourceNotice}</div>}

      <div className="flex shrink-0 items-center gap-1.5 px-3 pb-3 @min-[620px]:gap-2 @min-[620px]:px-5">
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton commandId="filePicker.back" scope={FILE_PICKER_SCOPE} hintPlacement="above-start" hintConstraint="picker" hintVariant="compact"
            label={t('workspacePicker.back')} icon={<ArrowLeft size={15} />} disabled={history.index <= 0 || choosing} onClick={() => stepHistory(-1)} />
          <IconButton commandId="filePicker.forward" scope={FILE_PICKER_SCOPE} hintPlacement="below-start" hintConstraint="picker" hintVariant="compact"
            label={t('workspacePicker.forward')} icon={<ArrowRight size={15} />} disabled={history.index >= history.paths.length - 1 || choosing}
            onClick={() => stepHistory(1)} />
          <IconButton commandId="filePicker.up" scope={FILE_PICKER_SCOPE} hintPlacement="after" hintConstraint="picker" hintVariant="compact"
            label={t('workspacePicker.up')} icon={<ArrowUp size={15} />} disabled={!listing?.parentPath || choosing}
            onClick={() => { if (listing?.parentPath) navigate(listing.parentPath, true); }} />
        </div>
        <form className="flex h-9 min-w-0 flex-1 items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-1.5 focus-within:border-[var(--accent)] focus-within:ring-1 focus-within:ring-[var(--accent-soft)]" onSubmit={go}>
          <FolderOpen size={14} aria-hidden className="ml-0.5 shrink-0 text-[var(--accent)]" />
          <div className="relative min-w-0 flex-1">
            <ShortcutAffordance commandId="filePicker.focusLocation" scope={FILE_PICKER_SCOPE} label={locationLabel}
              disabled={choosing} placement="above-start" constraint="field" variant="compact">
              {({ triggerProps, hint }) => <>
                <input ref={addressInput} aria-label={locationLabel}
                  {...triggerProps} spellCheck={false} autoComplete="off"
                  maxLength={4096} value={address} disabled={choosing} placeholder={t('workspacePicker.pathPlaceholder')}
                  aria-invalid={(Boolean(addressError) && request.path === address) || undefined}
                  aria-describedby={addressError ? id + '-location-error' : undefined}
                  onFocus={() => { resultFocus.current = undefined; }}
                  onPointerDown={() => { resultFocus.current = undefined; }}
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
                    setSingleSelection(null);
                    setChooseError(undefined);
                  }}
                  className="w-full bg-transparent px-1.5 font-mono text-ui-12px outline-none placeholder:text-[var(--text-muted)]" />
                {hint}
              </>}
            </ShortcutAffordance>
          </div>
          <IconButton type="submit" label={goLabel} icon={<CornerDownLeft size={15} />}
            disabled={!address.trim() || choosing || busy && request.path === address} />
        </form>
        <IconButton commandId="filePicker.refresh" scope={FILE_PICKER_SCOPE} hintPlacement="above-end" hintConstraint="picker" hintVariant="compact"
          label={t('workspacePicker.refresh')} icon={<RefreshCw size={15} />} disabled={choosing || busy || !searchAvailable}
          onClick={() => browseCurrent({ refresh: true })} />
      </div>

      <div className="mx-3 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] @min-[620px]:mx-5 @min-[620px]:flex-row">
        {listing?.locations.length ? <nav aria-label={t('workspacePicker.places')}
          className="flex shrink-0 gap-1 overflow-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-1.5 @min-[620px]:w-[150px] @min-[620px]:flex-col @min-[620px]:border-r @min-[620px]:border-b-0 @min-[620px]:p-2.5">
          <span aria-hidden className="hidden px-2 pt-1 pb-1.5 text-ui-10-5px font-semibold text-[var(--text-muted)] @min-[620px]:block">{t('workspacePicker.places')}</span>
          {listing.locations.map(location => {
            const Icon = placeIcon(location.kind);
            const selected = !navigationLoading && location.path === listing.path;
            const label = location.name || t(locationKeys[location.kind]);
            return <ActionButton key={location.kind + ':' + location.path} type="button" variant="plain" label={label}
              tooltipDetail={location.path} icon={<Icon size={14} className={'shrink-0 ' + (selected ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]')} />}
              touchTarget="comfortable" onClick={() => navigate(location.path, true)} disabled={choosing} aria-current={selected ? 'location' : undefined}
              className={'flex h-8 min-w-0 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-ui-12px enabled:hover:bg-[var(--bg-hover)] disabled:cursor-default disabled:opacity-40 ' +
                (selected ? 'bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]')}>
              <span className="max-w-32 truncate">{label}</span>
            </ActionButton>;
          })}
        </nav> : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2.5">
            <div className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 focus-within:border-[var(--accent)]">
              {busy ? <LoaderCircle size={13} aria-hidden className="shrink-0 animate-spin text-[var(--accent)]" />
                : <Search size={13} aria-hidden className="shrink-0 text-[var(--text-muted)]" />}
              <div className="relative min-w-0 flex-1">
                <ShortcutAffordance commandId="filePicker.focusFilter" scope={FILE_PICKER_SCOPE} label={filterLabel}
                  disabled={!listHasFocus || !searchAvailable || choosing} placement="below-start" constraint="field" variant="compact">
                  {({ triggerProps, hint }) => <>
                    <input ref={filterInput} aria-label={filterLabel} {...triggerProps} placeholder={filterLabel} type="text"
                      value={request.query} maxLength={256} onChange={event => browseCurrent({ query: event.target.value, delay: 160 })}
                      disabled={!searchAvailable || choosing} autoComplete="off"
                      className="w-full bg-transparent text-ui-12px outline-none placeholder:text-[var(--text-muted)]" />
                    {hint}
                  </>}
                </ShortcutAffordance>
              </div>
              {request.query && <IconButton label={t('workspacePicker.clearFilter')} icon={<X size={12} />} disabled={!searchAvailable || choosing}
                onClick={() => browseCurrent({ query: '' })} />}
            </div>
            <IconButton label={t('workspacePicker.hidden')} icon={request.showHidden ? <Eye size={15} /> : <EyeOff size={15} />}
              aria-pressed={request.showHidden} disabled={!searchAvailable || choosing}
              onClick={() => browseCurrent({ showHidden: !request.showHidden })} />
          </div>

          {notice && <div id={id + '-location-error'} role="alert" className="flex shrink-0 items-center gap-2 border-b border-rose-500/20 bg-rose-500/8 px-3 py-2 text-ui-12px text-rose-600 dark:text-rose-200">
            <span className="min-w-0 flex-1">{notice}</span>
            {error && !chooseError && !selectionError && <Button size="xs" variant="ghost" onClick={() => run({ ...request, delay: undefined, refresh: false, restored: false }, Boolean(request.initial || request.updateAddress || request.offset))}>
              {t('workspacePicker.tryAgain')}
            </Button>}
          </div>}

          {previousListing && listing && <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-ui-11-5px text-[var(--text-muted)]" title={listing.path}>
              {t('workspacePicker.previousFolder', { name: basename(listing.path) })}
            </span>
            <ActionButton size="xs" variant="ghost" className="relative" commandId="filePicker.cancel" scope={FILE_PICKER_SCOPE} label={t('workspacePicker.returnToFolder')}
              shortcutDisabled={!escapeRestoresAddress} hintPlacement="above-end" hintConstraint="picker" hintVariant="compact" onClick={restoreAddress}>
              {t('workspacePicker.returnToFolder')}
            </ActionButton>
          </div>}
          <div ref={scroller} className="min-h-0 flex-1 overflow-auto overscroll-contain">
            <div data-picker-table-header className="sticky top-0 z-10 grid h-8 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-ui-11px font-medium text-[var(--text-muted)] @min-[515px]:grid-cols-[minmax(0,1fr)_80px_14px]">
              <ActionButton type="button" variant="plain" label={t(request.sort === 'name-asc' ? 'workspacePicker.nameAsc' : 'workspacePicker.nameDesc')}
                onClick={() => browseCurrent({ sort: request.sort === 'name-asc' ? 'name-desc' : 'name-asc' })}
                disabled={!searchAvailable || choosing} icon={<SortIcon size={11} />} iconPosition="after"
                className="flex min-w-0 items-center gap-1 text-left hover:text-[var(--text-primary)]">
                {t('workspacePicker.name')}
                <span className="sr-only">{t(request.sort === 'name-asc' ? 'workspacePicker.nameAsc' : 'workspacePicker.nameDesc')}</span>
              </ActionButton>
              <span className="hidden @min-[515px]:block">{t('workspacePicker.kind')}</span>
              <span aria-hidden />
            </div>
            <ShortcutAffordance commandId="filePicker.activate" scope={FILE_PICKER_SCOPE} label={activateLabel}
              disabled={!listHasFocus || !canConfirm || !entries.length} placement="row-end" constraint="picker" variant="compact" tooltip={false}>
              {({ triggerProps, hint }) => <div ref={list} role="listbox" tabIndex={0} data-dialog-initial-focus aria-busy={busy || choosing} {...triggerProps}
                aria-label={t(mode === 'directory' ? 'workspacePicker.folders' : 'workspacePicker.entries')}
                aria-multiselectable={multiple || undefined} aria-activedescendant={activeOptionId}
                onFocus={event => { if (event.target === event.currentTarget) setListHasFocus(true); }}
                onBlur={event => { if (event.target === event.currentTarget) setListHasFocus(false); }}
                className="group/list min-h-10 px-1.5 py-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-soft)]">
                {entries.map((entry, index) => {
                  const selected = multiple ? selectedPaths.has(entry.path) : entry.path === singleSelection && mode === 'file' && entry.kind === 'file';
                  const eligible = entry.kind === mode;
                  const keyboardActive = index === activeIndex;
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
                    className={'relative grid min-h-[34px] min-w-0 cursor-pointer select-none grid-cols-[minmax(0,1fr)_14px] items-center gap-2 rounded-md px-1.5 text-ui-12-5px @min-[515px]:grid-cols-[minmax(0,1fr)_80px_14px] ' +
                      (selected ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]' : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]') +
                      (keyboardActive ? ' ring-1 ring-inset ring-transparent group-focus-visible/list:ring-[var(--accent)]' : '') +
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
                    <span aria-hidden className="hidden min-w-0 truncate text-ui-11px text-[var(--text-muted)] @min-[515px]:block">{kind}</span>
                    <span aria-hidden className="text-[var(--text-muted)]">
                      {entry.kind === 'directory' && <ChevronRight size={13} />}
                    </span>
                    {/* Activate targets the active list row, not every hovered path. */}
                    {keyboardActive && hint}
                  </div>;
                })}
              </div>}
            </ShortcutAffordance>
            {status && <div role="status" aria-live="polite" title={navigationLoading ? request.path : undefined}
              className={'flex items-center gap-2 px-3 text-ui-12px text-[var(--text-muted)] ' +
                (navigationLoading ? 'min-h-24 justify-center' : 'pb-4')}>
              <LoaderCircle size={14} aria-hidden className="shrink-0 animate-spin text-[var(--accent)]" /><span className="truncate">{status}</span>
            </div>}
            {empty && <div className="grid place-items-center gap-2 px-4 py-6 text-center text-ui-12px text-[var(--text-muted)]" role="status">
              {request.query.trim() ? <Search size={21} aria-hidden /> : <FolderOpen size={21} aria-hidden />}
              {t(request.query.trim() ? 'workspacePicker.noMatches' : 'workspacePicker.empty')}
            </div>}
          </div>

          {listing && !navigationLoading && !previousListing && (listing.nextOffset !== null || partial) && (
            <div className="flex min-h-8 shrink-0 items-center justify-between gap-2 border-t border-[var(--border-subtle)] px-3 text-ui-11px text-[var(--text-muted)]">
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
          {detail ? <span id={id + '-selection'} title={target} className="flex min-w-0 items-center gap-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-2 py-1 text-ui-11px">
            {multiple ? <Check size={13} aria-hidden className="shrink-0 text-[var(--accent)]" /> :
              <TitleIcon size={13} aria-hidden className="shrink-0 text-[var(--accent)]" />}
            <span className="truncate">{detail}</span>
          </span> : <span className="truncate text-ui-11-5px text-[var(--text-muted)]">
            {navigationLoading ? '' : addressUnresolved || view.error ? t('workspacePicker.addressUnresolved') : t('workspacePicker.itemCount', { count: entries.length })}
          </span>}
          {multiple && many.length > 0 && <IconButton label={t('workspacePicker.clearSelection')} icon={<X size={13} />}
            disabled={choosing} onClick={() => { setMany([]); rangeAnchor.current = undefined; setLimitExceeded(false); }} />}
        </div>
        <ActionButton size="md" variant="ghost" className="relative" commandId="filePicker.cancel" scope={FILE_PICKER_SCOPE} label={cancelLabel} aria-label={cancelLabel}
          shortcutDisabled={escapeRestoresAddress} hintPlacement="before" hintConstraint="picker" hintVariant="compact" onClick={close}>{cancelLabel}</ActionButton>
        <ActionButton size="md" variant="primary" className="relative" commandId="filePicker.confirm" scope={FILE_PICKER_SCOPE} label={title} aria-label={title}
          hintPlacement="above-end" hintConstraint="picker" hintVariant="compact" aria-describedby={detail ? id + '-selection' : undefined}
          disabled={choosing || !paths.length} onClick={() => void choose(paths)}>
          {choosing && <LoaderCircle size={13} aria-hidden className="animate-spin" />}{title}
        </ActionButton>
      </footer>
    </div>
  </Dialog>;
}
