type ActionTargetLabels = {
  unnamed: (row: number) => string;
  duplicate: (title: string, row: number) => string;
};

const nameKey = (name: string) => name.normalize().toLowerCase();

/** Disambiguate only visible display labels, never hidden IDs or filesystem paths. */
export function disambiguateActionTargets(titles: readonly string[], labels: ActionTargetLabels): string[] {
  const names = titles.map(title => title.trim());
  const keys = names.map(nameKey);
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);

  // Keep explicit unique titles, even when one happens to look like an ordinal.
  const reserved = new Set(keys.filter(key => key && counts.get(key) === 1));
  return names.map((name, index) => {
    const row = index + 1;
    if (name && counts.get(keys[index]!) === 1) return name;
    let candidate = name ? labels.duplicate(name, row) : labels.unnamed(row);
    for (let attempt = 0; reserved.has(nameKey(candidate)) && attempt < names.length; attempt++) {
      const next = labels.duplicate(candidate, row);
      if (nameKey(next) === nameKey(candidate)) break;
      candidate = next;
    }
    // A formatter that ignores its input must not loop or return duplicate targets.
    for (let attempt = 0; reserved.has(nameKey(candidate)) && attempt < names.length; attempt++) {
      candidate += ` · ${row}`;
    }
    reserved.add(nameKey(candidate));
    return candidate;
  });
}
