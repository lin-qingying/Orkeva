import { disambiguateActionTargets } from '../components/ui/action-target-names';
import type { TranslationKey } from '../subsystems/i18n';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

export function sidebarTargetNames(titles: readonly string[], kind: 'task' | 'project', t: Translate): string[] {
  return disambiguateActionTargets(titles, {
    unnamed: number => t(kind === 'task' ? 'sidebar.untitledTaskTarget' : 'sidebar.unnamedProjectTarget', { number }),
    duplicate: (name, number) => t(kind === 'task' ? 'sidebar.numberedTaskTarget' : 'sidebar.numberedProjectTarget', { name, number }),
  });
}
