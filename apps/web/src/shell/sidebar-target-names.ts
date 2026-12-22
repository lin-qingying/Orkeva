import type { TranslationKey } from '../subsystems/i18n';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** Use rendered row order, never internal IDs or workspace paths, for ambiguous titles. */
export function sidebarTargetNames(titles: readonly string[], kind: 'task' | 'project', t: Translate): string[] {
  const names = titles.map(title => title.trim());
  const comparison = names.map(name => name.normalize().toLowerCase());
  const counts = new Map<string, number>();
  for (const key of comparison) counts.set(key, (counts.get(key) ?? 0) + 1);

  return names.map((name, index) => {
    const number = index + 1;
    if (!name) return t(kind === 'task' ? 'sidebar.untitledTaskTarget' : 'sidebar.unnamedProjectTarget', { number });
    if ((counts.get(comparison[index]!) ?? 0) > 1) {
      return t(kind === 'task' ? 'sidebar.numberedTaskTarget' : 'sidebar.numberedProjectTarget', { name, number });
    }
    return name;
  });
}
