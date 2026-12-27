import type { ProviderConfig } from '@orkeva/shared';

const key = (name: string) => name.trim().normalize().toLowerCase();

/** A provider ID is the stable public configuration identifier (also used in
 * model references). Never derive an action name from its endpoint, key
 * account, credential, or list position. Unique names need no extra suffix. */
export function providerTargetNames(providers: readonly Pick<ProviderConfig, 'id' | 'name'>[], isZh: boolean): ReadonlyMap<string, string> {
  const counts = new Map<string, number>();
  for (const provider of providers) counts.set(key(provider.name), (counts.get(key(provider.name)) ?? 0) + 1);
  const result = new Map<string, string>();
  const reserved = new Set<string>();
  for (const provider of providers) {
    const name = provider.name.trim();
    if (name && counts.get(key(name)) === 1) {
      result.set(provider.id, name);
      reserved.add(key(name));
    }
  }
  // Stable order is only for resolving collisions with user-chosen names;
  // identities never depend on ordering, filtering or the account's secrets.
  for (const provider of [...providers].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    if (result.has(provider.id)) continue;
    const name = provider.name.trim() || (isZh ? '供应商' : 'Provider');
    const suffix = isZh ? `（供应商 ID：${provider.id}）` : ` (provider ID: ${provider.id})`;
    let label = name + suffix;
    // A user may literally choose a name equal to another account's generated
    // label. Append the same public identity instead of assigning a row number.
    while (reserved.has(key(label))) label += suffix;
    result.set(provider.id, label);
    reserved.add(key(label));
  }
  return result;
}
