import { RUN_KEYMAP_MACRO_COMMAND_ID, type KeymapBinding } from '@orkeva/shared';
import { canonicalGestureExpression, gestureConflictKind } from '../../subsystems/keybindings/gesture-expression';
import { matchesSearch } from './keybinding-settings-model';

export interface KeybindingTreeRow {
  binding: KeymapBinding;
  title: string;
  category: string;
  source: string;
  registered: boolean;
  editable: boolean;
}

export interface KeybindingTreeOptions<TRow extends KeybindingTreeRow> {
  locale: string;
  query?: string;
  reverseGesture?: string;
  filter?: 'all' | 'modified' | 'unbound';
  platform?: 'mac' | 'other';
  isModified?(bindingId: string): boolean;
  resolveCategory?(commandId: string, category: string): string;
  categoryLabel?(categoryId: string): string;
  searchFields?(row: TRow): readonly (string | undefined)[];
}

export interface KeybindingTreeCommand<TRow extends KeybindingTreeRow> {
  id: string;
  title: string;
  rows: TRow[];
  matchedBindingIds: readonly string[];
}

export interface KeybindingTreeGroup<TRow extends KeybindingTreeRow> {
  id: string;
  label: string;
  commands: KeybindingTreeCommand<TRow>[];
}

const productGroups = {
  canvas: 'Canvas',
  workbench: 'Workbench',
  conversation: 'Conversation',
  project: 'Projects and tasks',
  'file-picker': 'File picker',
  macro: 'Macros',
  extension: 'Extensions',
} as const;
type ProductGroup = keyof typeof productGroups;

const builtinCategories = new Map<string, ProductGroup>([
  ['autoLayout', 'canvas'],
  ['undoCanvas', 'canvas'],
  ['redoCanvas', 'canvas'],
  ['deleteEdge', 'canvas'],
  ['closeOverlay', 'canvas'],
  ['searchEverywhere', 'workbench'],
  ['toggleSidebar', 'workbench'],
  ['openSettings', 'workbench'],
  ['shortcut.setMode', 'workbench'],
  ['toggleAssistant', 'conversation'],
  ['newTask', 'project'],
  ['newProject', 'project'],
  ['showChanges', 'project'],
  ['stopGraph', 'canvas'],
  ['shortcut.undoMacro', 'macro'],
  [RUN_KEYMAP_MACRO_COMMAND_ID, 'macro'],
]);
const modifiedSources = new Set(['legacy', 'user', 'profile', 'workspace', 'temporary']);

export function keybindingProductCategory(commandId: string, category: string): ProductGroup {
  const builtin = builtinCategories.get(commandId);
  if (builtin) return builtin;
  return Object.hasOwn(productGroups, category) ? category as ProductGroup : 'extension';
}

function commandIdentity(binding: KeymapBinding): string {
  if (binding.commandId !== RUN_KEYMAP_MACRO_COMMAND_ID) return binding.commandId;
  const { args } = binding;
  if (args && typeof args === 'object' && !Array.isArray(args) && typeof args.id === 'string') {
    return `${binding.commandId}:${args.id}`;
  }
  return binding.commandId;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasCombo(row: KeybindingTreeRow): boolean {
  return Boolean(canonicalGestureExpression(row.binding.combo));
}

/** Group by command first; a matching binding reveals all of its alternatives. */
export function buildKeybindingTree<TRow extends KeybindingTreeRow>(
  rows: readonly TRow[],
  options: KeybindingTreeOptions<TRow>,
): readonly KeybindingTreeGroup<TRow>[] {
  const { locale, filter = 'all', platform = 'other', reverseGesture } = options;
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
  const query = options.query?.trim() ?? '';
  const uniqueRows = new Map<string, TRow>();
  const boundRows = new Set<TRow>();
  for (const row of rows) {
    if (hasCombo(row)) boundRows.add(row);
    const existing = uniqueRows.get(row.binding.id);
    const currentBound = boundRows.has(row);
    const existingBound = existing ? boundRows.has(existing) : false;
    // A persisted/registered binding can replace a synthetic unbound catalog row.
    if (!existing || (!existingBound && currentBound) ||
      (existingBound === currentBound && !existing.registered && row.registered)) {
      uniqueRows.set(row.binding.id, row);
    }
  }
  const modified = options.isModified ?? ((id: string) => modifiedSources.has(uniqueRows.get(id)?.source ?? ''));

  const commands = new Map<string, TRow[]>();
  for (const row of uniqueRows.values()) {
    const id = commandIdentity(row.binding);
    const commandRows = commands.get(id);
    if (commandRows) commandRows.push(row);
    else commands.set(id, [row]);
  }

  const groups = new Map<string, KeybindingTreeGroup<TRow>>();
  for (const [commandId, commandRows] of commands) {
    if (filter === 'unbound' && commandRows.some((row) => boundRows.has(row))) continue;
    if (filter === 'modified' && !commandRows.some((row) => modified(row.binding.id))) continue;

    commandRows.sort((a, b) =>
      Number(b.binding.id === b.binding.commandId) - Number(a.binding.id === a.binding.commandId) ||
      Number(boundRows.has(b)) - Number(boundRows.has(a)) ||
      collator.compare(a.binding.combo, b.binding.combo) || compareId(a.binding.id, b.binding.id));
    const first = commandRows[0]!;
    const groupId = options.resolveCategory?.(first.binding.commandId, first.category) ||
      keybindingProductCategory(first.binding.commandId, first.category);
    const groupLabel = options.categoryLabel?.(groupId) ||
      (Object.hasOwn(productGroups, groupId) ? productGroups[groupId as ProductGroup] : groupId);

    const matchedBindingIds = commandRows.filter((row) => {
      // Reverse capture displays a human keycap label in the search field.
      // Match the captured gesture, not that display text, in this mode.
      if (reverseGesture) return gestureConflictKind(reverseGesture, row.binding.combo, platform) === 'exact';
      return matchesSearch(query, [
        row.title, row.binding.id, row.binding.commandId, commandId, row.category,
        groupId, groupLabel, row.source, row.binding.scope, row.binding.when,
        row.binding.combo, ...(options.searchFields?.(row) ?? []),
      ]);
    }).map((row) => row.binding.id);
    if (!matchedBindingIds.length) continue;

    let group = groups.get(groupId);
    if (!group) {
      group = { id: groupId, label: groupLabel, commands: [] };
      groups.set(groupId, group);
    }
    group.commands.push({ id: commandId, title: first.title, rows: commandRows, matchedBindingIds });
  }

  return [...groups.values()]
    .sort((a, b) => collator.compare(a.label, b.label) || compareId(a.id, b.id))
    .map((group) => ({
      ...group,
      commands: group.commands.sort((a, b) => collator.compare(a.title, b.title) || compareId(a.id, b.id)),
    }));
}
