import { useEffect, useId, useLayoutEffect, useRef, useState, type SyntheticEvent } from 'react';

/** IDREFs use item identity, never a transient row index or unescaped item text. */
export function comboboxOptionId(list: string, key: string): string {
  return list + '-option-' + Array.from(key, char => char.codePointAt(0)!.toString(16)).join('-');
}

/** Filled, non-tabbable listboxes with input focus and an active descendant. */
export function useComboboxResults<T>(items: readonly T[], open: boolean, keyOf: (item: T) => string, query?: string) {
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const [activeKey, setActiveKey] = useState<string>();
  const activeIndex = Math.max(0, items.findIndex(item => keyOf(item) === activeKey));
  const active = items[activeIndex];
  const optionId = (item: T) => comboboxOptionId(listId, keyOf(item));
  const activeOptionId = open && active !== undefined ? optionId(active) : undefined;

  useLayoutEffect(() => { setActiveKey(undefined); }, [open, query]);
  useEffect(() => {
    if (activeOptionId) listRef.current?.ownerDocument.getElementById(activeOptionId)?.scrollIntoView({
      block: 'nearest', inline: 'nearest',
    });
  }, [activeOptionId]);

  const move = (delta: number) => {
    if (!items.length) return false;
    setActiveKey(current => {
      const from = Math.max(0, items.findIndex(item => keyOf(item) === current));
      return keyOf(items[(from + delta + items.length) % items.length]!);
    });
    return true;
  };

  return {
    listId, listRef, active, activeOptionId, optionId, move,
    reset: () => setActiveKey(undefined),
    highlight: (item: T) => setActiveKey(keyOf(item)),
  };
}

/** Focused local controls may edit natively without bubbling keys to the workbench. */
export function stopPopupEvent(event: SyntheticEvent) {
  event.stopPropagation();
}
