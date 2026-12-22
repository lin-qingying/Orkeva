/** One accessible trigger presentation for effective commands and fixed editor gestures. */
export function describeShortcutTrigger(
  label: string,
  shortcutLabel?: string,
  ariaKeyshortcuts?: string,
  description?: string,
  { title, tooltip = true, shortcutCaption }: { title?: string; tooltip?: boolean; shortcutCaption?: string } = {},
) {
  const keyDescription = shortcutLabel && !ariaKeyshortcuts
    ? (shortcutCaption ? shortcutCaption + ': ' : '') + shortcutLabel : undefined;
  return {
    title: title ?? (tooltip ? (shortcutLabel ? label + ' (' + shortcutLabel + ')' : label) : undefined),
    'aria-keyshortcuts': ariaKeyshortcuts,
    'aria-description': [description, keyDescription].filter(Boolean).join('. ') || undefined,
  };
}
