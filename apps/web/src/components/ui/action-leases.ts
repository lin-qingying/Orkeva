/** Deduplicate pending actions by actual target without storing any authored input. */
export function createActionLeases() {
  const inFlight = new Map<string, symbol>();
  const listeners = new Set<() => void>();
  const publish = () => { for (const listener of [...listeners]) listener(); };
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    busy(key: string) {
      return inFlight.has(key);
    },
    begin(key: string): (() => void) | null {
      if (inFlight.has(key)) return null;
      const token = Symbol();
      inFlight.set(key, token);
      publish();
      return () => {
        if (inFlight.get(key) !== token) return;
        inFlight.delete(key);
        publish();
      };
    },
  };
}
