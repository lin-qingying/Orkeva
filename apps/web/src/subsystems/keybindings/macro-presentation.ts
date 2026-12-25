import { RUN_KEYMAP_MACRO_COMMAND_ID, type KeymapBinding, type KeymapMacro } from '@orkeva/shared';
import type { TranslationKey } from '../i18n';

export interface MacroPresentation {
  /** Human-editable name, not the execution identity. */
  name: string;
  id: string;
  identity: string;
  /** Unique label for native options, tooltips, and accessible command names. */
  label: string;
}

/** A macro is one command with an explicit immutable argument; a display name
 * is never sufficient to choose or resolve it. */
export function macroBindingId(binding: Pick<KeymapBinding, 'commandId' | 'args'>): string | undefined {
  const { args } = binding;
  return binding.commandId === RUN_KEYMAP_MACRO_COMMAND_ID && args && typeof args === 'object' &&
    !Array.isArray(args) && typeof args.id === 'string' ? args.id : undefined;
}

export function presentCommandMacro(macro: KeymapMacro, t: (key: TranslationKey, vars?: Record<string, string | number>) => string): MacroPresentation {
  const identity = t('kb.macroId', { id: macro.id });
  return { name: macro.name, id: macro.id, identity, label: macro.name + ' · ' + identity };
}
