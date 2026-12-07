export type TransferBucketOption = { variantKey: string; qty: number };

/** The variant buckets a stock-transfer line may pick, one per key, most stock
 *  first. `own`: the bucket this saved line already moved, whose units are no
 *  longer at the source; they count as available again for the edit, as the
 *  server counts them. `picked`: the line's current pick, kept as an option even
 *  when the source holds none of it now, so the select never shows blank. */
export function transferBucketOptions(
  buckets: ReadonlyArray<{ variant_key: string | null; qty: number }>,
  own: TransferBucketOption | null,
  picked: string | undefined,
): TransferBucketOption[] {
  const m = new Map<string, number>();
  for (const b of buckets) m.set(b.variant_key ?? '', (m.get(b.variant_key ?? '') ?? 0) + Number(b.qty));
  if (own) m.set(own.variantKey, (m.get(own.variantKey) ?? 0) + own.qty);
  const out = [...m.entries()].map(([variantKey, qty]) => ({ variantKey, qty })).sort((a, b) => b.qty - a.qty);
  if (picked !== undefined && !m.has(picked)) out.push({ variantKey: picked, qty: 0 });
  return out;
}
