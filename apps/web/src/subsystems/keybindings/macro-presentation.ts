import { RUN_KEYMAP_MACRO_COMMAND_ID, type KeymapBinding, type KeymapMacro } from '@orkeva/shared';
import type { TranslationKey } from '../i18n';
import type { CommandResult } from './commands';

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

const runResultLabels = {
  completed: 'kb.macroRun.completed',
  cancelled: 'kb.macroRun.cancelled',
  missing: 'kb.macroRun.missing',
  disabled: 'kb.macroRun.disabled',
  failed: 'kb.macroRun.failed',
} as const satisfies Record<CommandResult['status'], TranslationKey>;

function isCommandStatus(value: unknown): value is CommandResult['status'] {
  return typeof value === 'string' && Object.hasOwn(runResultLabels, value);
}

/** The command dispatcher wraps the macro's own outcome. A completed wrapper
 * does not mean every step completed. Never announce an internal enum or an
 * unrecognized return value as user-visible text. */
export function presentMacroRunResult(macro: KeymapMacro, result: CommandResult, t: Parameters<typeof presentCommandMacro>[1]) {
  const inner = result.status === 'completed' ? result.value : undefined;
  const status = result.status !== 'completed' ? result.status :
    inner && typeof inner === 'object' && 'status' in inner && isCommandStatus(inner.status) ? inner.status : 'failed';
  return presentCommandMacro(macro, t).label + ' · ' + t(runResultLabels[status]);
}
