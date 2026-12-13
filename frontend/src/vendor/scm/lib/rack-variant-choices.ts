import { useMemo } from 'react';
import { useInventoryBuckets } from './stock-queries';
import { variantKeyLabel } from './variant-key-label';

/** Sentinel for "the variant is not one of the listed buckets" — sent as ''. */
export const VARIANT_NOT_LISTED = '__not_listed__';

/** PURE. The variant choices a manual rack stock-in offers for one item code:
 *  every variant bucket the warehouse holds of it. `required` when any of them
 *  is a real variant, so the rack row carries the variant a DO looks for
 *  (owner 2026-12-02). */
export function rackVariantChoices(buckets: ReadonlyArray<{ variant_key: string | null; qty: number }>): {
  choices: { value: string; label: string }[];
  required: boolean;
} {
  const qtyByKey = new Map<string, number>();
  for (const b of buckets) qtyByKey.set(b.variant_key ?? '', (qtyByKey.get(b.variant_key ?? '') ?? 0) + Number(b.qty || 0));
  const keys = [...qtyByKey.keys()].filter((k) => k !== '').sort();
  return {
    choices: keys.map((k) => ({ value: k, label: `${variantKeyLabel(k, '(unclassified)')} (${qtyByKey.get(k) ?? 0} in stock)` })),
    required: keys.length > 0,
  };
}

/** The variant a picked choice stores on the rack row. */
export const variantKeyOfChoice = (choice: string): string => (choice === VARIANT_NOT_LISTED ? '' : choice);

export function useRackVariantChoices(itemCode: string, warehouseId: string | null) {
  const code = itemCode.trim();
  const q = useInventoryBuckets(code || null, warehouseId);
  const out = useMemo(() => rackVariantChoices(q.data ?? []), [q.data]);
  return { ...out, isLoading: q.isLoading && Boolean(code && warehouseId) };
}
