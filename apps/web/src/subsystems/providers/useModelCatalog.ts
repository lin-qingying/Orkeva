import { useMemo } from 'react';
import { useProviderStore } from '../../stores/providerStore';

export interface CatalogModelOption {
  value: string;
  label: string;
  providerId: string;
  providerName: string;
  maker?: string;
  contextWindow?: number;
}

/**
 * Exposes ONLY user-picked models from currently enabled providers in providers.json.
 * Strictly zero hardcoded fallback models.
 */
export function useModelCatalog() {
  const providers = useProviderStore((s) => s.providers);

  return useMemo(() => {
    const options: CatalogModelOption[] = [];
    const seen = new Set<string>();

    for (const p of providers) {
      if (!p.enabled) continue;
      for (const m of p.models) {
        if (!m.picked) continue;
        const value = `${p.id}/${m.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        options.push({
          value,
          label: m.displayName || m.id,
          providerId: p.id,
          providerName: p.name,
          maker: m.maker,
          contextWindow: m.limit.context,
        });
      }
    }

    return { providers, options };
  }, [providers]);
}
