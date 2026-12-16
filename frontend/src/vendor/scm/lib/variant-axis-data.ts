import { useMemo } from 'react';
import { useMaintenanceConfig, useSpecialAddons } from './mfg-products-queries';
import { useFabricTrackingsLite } from './fabric-queries';

/** The maintenance values, fabric master and Special Orders pools the variant axis inputs offer. */
export function useVariantAxisData() {
  const maintQ = useMaintenanceConfig('master');
  const maint = maintQ.data?.data ?? null;
  const fabricsQ = useFabricTrackingsLite();
  const fabrics = useMemo(() => fabricsQ.data ?? [], [fabricsQ.data]);
  const specialAddonsQ = useSpecialAddons();
  const specialsPools = useMemo(() => {
    const rows = (specialAddonsQ.data ?? [])
      .filter((r) => r.active)
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder || a.code.localeCompare(b.code));
    const pick = (cat: string) => rows.filter((r) => r.categories.includes(cat));
    return { bedframe: pick('BEDFRAME'), sofa: pick('SOFA') };
  }, [specialAddonsQ.data]);
  return { maint, fabrics, specialsPools };
}
