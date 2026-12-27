import { useImperativeHandle, useRef, useState, type KeyboardEvent, type MouseEvent, type Ref } from 'react';
import { ChevronDown, ChevronRight, CircleAlert, Ellipsis, Folder, FolderOpen } from 'lucide-react';
import { ActionButton, ContextActionGroup, IconButton } from '../../components/ui/ActionButton';
import { isProtectedEditorKey } from '../../components/ui/editor-composition';
import { consumeRepeatedNativeActivation } from '../../components/ui/native-activation';
import { isContextMenuKey } from '../../components/ui/ContextMenu';
import { useI18n } from '../../subsystems/i18n';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { menuAnchor, type ShortcutMenuAnchor } from './KeybindingSettingsMenu';
import { ShortcutGesturePreview } from '../../components/ui/ShortcutGesturePreview';
import type { KeybindingTreeGroup, KeybindingTreeRow } from './keybinding-tree';

export type KeybindingTreeCommand = KeybindingTreeGroup<KeybindingTreeRow>['commands'][number];
export type TreeMenuTarget = { commandId: string } | { rowId: string };

export interface KeybindingTreeHandle {
  focusSelection(): void;
  expandAll(expanded: boolean): void;
}

const defaultExpanded = ['workbench', 'canvas'];
const categoryKey = (id: string) => 'group:' + id;
const commandKey = (id: string) => 'command:' + id;

/** The same binding wins Enter and contextual Edit even if the user searched for a secondary gesture. */
export function primaryCommandRow(command: KeybindingTreeCommand): KeybindingTreeRow | undefined {
  return command.rows.find(({ binding }) => binding.combo && binding.id === binding.commandId)
    ?? command.rows.find(({ binding }) => binding.combo) ?? command.rows[0];
}

/** Include disabled siblings that still have an override the user can reset. */
export function commandDetailTarget(command: KeybindingTreeCommand, overridden: (id: string) => boolean): TreeMenuTarget {
  const actionable = command.rows.filter(({ binding }) => Boolean(binding.combo) || overridden(binding.id));
  if (actionable.length === 1) return { rowId: actionable[0]!.binding.id };
  const primary = primaryCommandRow(command);
  return actionable.length > 1 || !primary ? { commandId: command.id } : { rowId: primary.binding.id };
}

type Props = {
  ref?: Ref<KeybindingTreeHandle>;
  groups: readonly KeybindingTreeGroup<KeybindingTreeRow>[];
  filterKey: string;
  emphasizeMatches?: boolean;
  openMenu?: TreeMenuTarget;
  menuId?: string;
  onMenu(target: TreeMenuTarget, anchor: ShortcutMenuAnchor): void;
  onEdit(row: KeybindingTreeRow): void;
};

export function KeybindingTree({ ref, groups, filterKey, emphasizeMatches, openMenu, menuId, onMenu, onEdit }: Props) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(() => new Set(defaultExpanded));
  const [filtered, setFiltered] = useState<{ key: string; collapsed: Set<string> }>({ key: '', collapsed: new Set() });
  const [active, setActive] = useState('');
  const refs = useRef(new Map<string, HTMLElement>());
  if (filtered.key !== filterKey) setFiltered({ key: filterKey, collapsed: new Set() });
  const isExpanded = (id: string) => filterKey ? filtered.key !== filterKey || !filtered.collapsed.has(id) : expanded.has(id);
  const setGroupExpanded = (id: string, isOpen: boolean) => {
    if (filterKey) {
      setFiltered(prev => {
        const collapsed = new Set(prev.key === filterKey ? prev.collapsed : []);
        if (isOpen) collapsed.delete(id); else collapsed.add(id);
        return { key: filterKey, collapsed };
      });
    } else setExpanded(prev => {
      const next = new Set(prev);
      if (isOpen) next.add(id); else next.delete(id);
      return next;
    });
  };
  const visible = groups.flatMap(group => [categoryKey(group.id),
    ...(isExpanded(group.id) ? group.commands.map(command => commandKey(command.id)) : [])]);
  const tabbable = visible.includes(active) ? active : visible[0];
  const focus = (key: string, preventScroll = false) => refs.current.get(key)?.focus({ preventScroll });
  const nodeRef = (key: string) => (node: HTMLElement | null) => {
    if (node) refs.current.set(key, node); else refs.current.delete(key);
  };
  useImperativeHandle(ref, () => ({
    focusSelection: () => {
      const item = filterKey && !active.startsWith('command:') ? visible.find(k => k.startsWith('command:')) ?? tabbable : tabbable;
      if (item) focus(item);
    },
    expandAll: isOpen => {
      if (filterKey) setFiltered({ key: filterKey, collapsed: new Set(isOpen ? [] : groups.map(group => group.id)) });
      else setExpanded(new Set(isOpen ? groups.map(group => group.id) : []));
    },
  }));

  const move = (event: KeyboardEvent, key: string) => {
    const index = visible.indexOf(key);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
      : event.key === 'ArrowUp' ? Math.max(0, index - 1) : event.key === 'ArrowDown' ? Math.min(visible.length - 1, index + 1) : -1;
    if (next < 0 || !visible[next]) return;
    event.preventDefault(); event.stopPropagation(); focus(visible[next]!);
  };
  const keyboardMenu = (event: KeyboardEvent<HTMLElement>, target: TreeMenuTarget) => {
    event.preventDefault(); event.stopPropagation();
    onMenu(target, menuAnchor(event.currentTarget, false, event.nativeEvent));
  };
  const pointerMenu = (event: MouseEvent<HTMLElement>, target: TreeMenuTarget) => {
    event.preventDefault(); event.stopPropagation();
    if (!event.clientX && !event.clientY) {
      onMenu(target, menuAnchor(event.currentTarget, false, event.nativeEvent));
    } else onMenu(target, { kind: 'pointer', x: event.clientX, y: event.clientY,
      focus: event.currentTarget, openingEvent: event.nativeEvent });
  };
  const focusClass = (key: string) => active === key ? ' bg-[var(--bg-active)]' : '';
  const menuCommand = openMenu && 'commandId' in openMenu ? openMenu.commandId : undefined;

  return <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
    <div role="tree" aria-label={t('kb.shortcutList')} className="min-w-0 py-0.5 text-ui-12px">
      {groups.map(group => {
        const key = categoryKey(group.id), isOpen = isExpanded(group.id);
        const Chevron = isOpen ? ChevronDown : ChevronRight;
        const FolderIcon = isOpen ? FolderOpen : Folder;
        return <div key={key} role="treeitem" aria-level={1} aria-label={group.label} aria-expanded={isOpen}
          data-keymap-category={group.id} tabIndex={tabbable === key ? 0 : -1} ref={nodeRef(key)}
          onFocus={e => { if (e.target === e.currentTarget) setActive(key); }}
          onKeyDown={e => {
            if (e.target !== e.currentTarget || e.defaultPrevented || isProtectedEditorKey(e.nativeEvent) ||
                consumeRepeatedNativeActivation(e)) return;
            if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Enter' || e.key === ' ') {
              e.preventDefault(); e.stopPropagation();
              if (e.key === 'Enter' || e.key === ' ') setGroupExpanded(group.id, !isOpen);
              else if (e.key === 'ArrowLeft') setGroupExpanded(group.id, false);
              else if (!isOpen) setGroupExpanded(group.id, true);
              else if (group.commands[0]) focus(commandKey(group.commands[0].id));
              return;
            }
            move(e, key);
          }}
          className="outline-none focus-visible:[&>div:first-child]:outline focus-visible:[&>div:first-child]:outline-offset-[-1px] focus-visible:[&>div:first-child]:outline-[var(--accent)]">
          <div className={'flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]' + focusClass(key)}
            onClick={() => { focus(key, true); setGroupExpanded(group.id, !isOpen); }}>
            <Chevron size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
            <FolderIcon size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
            <span className="min-w-0 truncate" title={group.label}>{group.label}</span>
          </div>
          {isOpen && <div role="group" className="relative before:pointer-events-none before:absolute before:inset-y-0 before:left-[12px] before:border-l before:border-[var(--border-subtle)]">
            {group.commands.map(command => {
              const childKey = commandKey(command.id), commandTarget = { commandId: command.id };
              const primary = primaryCommandRow(command);
              const bindings = command.rows.filter(row => row.binding.combo !== '');
              const selected = childKey === active;
              return <ContextActionGroup key={childKey} role="treeitem" aria-level={2} aria-label={command.title}
                aria-description={bindings.length === 0 ? t('settings.keybindings.unbound') : bindings.map(row => formatComboLabel(row.binding.combo, t)).join(' ' + t('kb.shortcutOr') + ' ')}
                aria-selected={selected} data-keymap-command={command.id}
                tabIndex={tabbable === childKey ? 0 : -1} ref={nodeRef(childKey)} onFocus={() => setActive(childKey)}
                onClick={e => { if (!(e.target instanceof Element) || !e.target.closest('button')) focus(childKey, true); }}
                onDoubleClick={e => { if (primary?.editable && (!(e.target instanceof Element) || !e.target.closest('button'))) onEdit(primary); }}
                onContextMenu={e => { setActive(childKey); pointerMenu(e, commandTarget); }}
                onKeyDown={e => {
                  if (e.target !== e.currentTarget || e.defaultPrevented || isProtectedEditorKey(e.nativeEvent) ||
                      consumeRepeatedNativeActivation(e)) return;
                  if (isContextMenuKey(e.nativeEvent)) { keyboardMenu(e, commandTarget); return; }
                  if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); focus(key); return; }
                  if (e.key === 'Enter' && primary?.editable) {
                    e.preventDefault(); e.stopPropagation(); onEdit(primary); return;
                  }
                  move(e, childKey);
                }}
                className={'group ml-4 grid min-h-7 grid-cols-[minmax(0,1fr)_minmax(0,2fr)_32px] items-center gap-1 rounded-md pl-2 text-[var(--text-primary)] outline-none hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-[var(--accent)] @min-[440px]:grid-cols-[minmax(0,3fr)_minmax(0,4fr)_32px] ' + focusClass(childKey)}>
                <span className="flex min-w-0 items-center gap-1.5">
                  {primary?.macroIdentity ? <span className="min-w-0 flex-1" title={command.title}>
                    <span className="block break-words">{primary.macroIdentity.name}</span>
                    <span className="block break-all text-ui-10px text-[var(--text-muted)]">{primary.macroIdentity.identity}</span>
                  </span> : <span className="min-w-0 truncate" title={command.title}>{command.title}</span>}
                  {!primary?.registered && <CircleAlert size={12} aria-label={t('kb.inactive')} className="shrink-0 text-amber-600 dark:text-amber-400" />}
                </span>
                <span className="flex min-w-0 flex-wrap items-center justify-end gap-x-1 gap-y-0.5 py-0.5">
                  {bindings.map((row, index) => {
                    const { id, combo } = row.binding;
                    const label = formatComboLabel(combo, t);
                    const specificTarget = { rowId: id };
                    const matching = Boolean(emphasizeMatches && command.matchedBindingIds.includes(id));
                    const capClasses = 'inline-flex min-w-0 max-w-full items-center overflow-hidden rounded px-0.5 ' +
                      (matching ? 'bg-[var(--accent-soft)]' : '');
                    return <span key={id} className="inline-flex min-w-0 max-w-full items-center gap-1">
                      {index > 0 && <span aria-hidden className="text-ui-10px text-[var(--text-muted)]">{t('kb.shortcutOr')}</span>}
                      {row.editable ? <ActionButton type="button" variant="plain" data-keymap-binding={id}
                        data-keymap-match={matching || undefined}
                        label={t('kb.editSpecific', { command: command.title, shortcut: label })}
                        aria-label={t('kb.editSpecific', { command: command.title, shortcut: label })}
                        tabIndex={tabbable === childKey ? 0 : -1} onClick={() => onEdit(row)}
                        onContextMenu={e => pointerMenu(e, specificTarget)}
                        onKeyDown={e => { if (isContextMenuKey(e.nativeEvent) && !e.nativeEvent.isComposing) keyboardMenu(e, specificTarget); }}
                        className={capClasses + ' cursor-pointer hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-[var(--accent)]'}>
                        <ShortcutGesturePreview value={combo} />
                      </ActionButton> : <span className={capClasses}><ShortcutGesturePreview value={combo} /></span>}
                    </span>;
                  })}
                </span>
                <IconButton size="xs" label={t('kb.actions') + ': ' + command.title} icon={<Ellipsis size={15} />}
                  visibility={selected ? 'always' : 'contextual'} touchTarget="comfortable"
                  tabIndex={tabbable === childKey ? 0 : -1} aria-haspopup="menu" aria-expanded={menuCommand === command.id}
                  aria-controls={menuCommand === command.id ? menuId : undefined}
                  onClick={e => onMenu(commandTarget, menuAnchor(e.currentTarget, true, e.nativeEvent))} />
              </ContextActionGroup>;
            })}
          </div>}
        </div>;
      })}
    </div>
    {!groups.length && <div role="status" className="grid min-h-20 place-items-center px-3 text-center text-ui-12px text-[var(--text-muted)]">
      {t('settings.keybindings.noMatches')}
    </div>}
  </div>;
}
