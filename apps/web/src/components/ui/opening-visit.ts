/** A dialog opening is an identity, not its kind, title, or mounted parent.
 * An asynchronous receipt may update persistent authority after dismissal,
 * but only its exact live opening may dismiss or change another UI surface. */
export type OpeningVisit<T> = Readonly<{ value: T; id: number }>;
export function createOpeningOwner<T>() {
  let sequence = 0;
  let current: OpeningVisit<T> | null = null;
  const owns = (visit: OpeningVisit<T> | null | undefined) => Boolean(visit && current === visit);
  return {
    open(value: T): OpeningVisit<T> { return current = { value, id: ++sequence }; },
    owns,
    retire(visit: OpeningVisit<T> | null | undefined) {
      if (!owns(visit)) return false;
      current = null;
      return true;
    },
    clear() { current = null; },
  };
}
