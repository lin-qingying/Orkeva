import { useCallback, useRef, useState, type SetStateAction } from 'react';

// A response can finish before React paints another input event. Advance the
// live draft in the event handler so completion reads the actual newest edit.
export function useTrackedState<T>(initial: T | (() => T)) {
  const [value, setValue] = useState(initial);
  const live = useRef(value);
  const set = useCallback((update: SetStateAction<T>) => {
    const next = typeof update === 'function' ? (update as (previous: T) => T)(live.current) : update;
    live.current = next;
    setValue(next);
  }, []);
  return [value, set, live] as const;
}
