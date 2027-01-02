/** An order line's options for the 2990 POS. Its pencil ticks the Special Add-ons
 *  `specialIds` names, and sends the whole list back; the ERP ticks only `specials`,
 *  which is also what the price and the prints read. */
export function withPosTicks(variants: unknown): unknown {
  if (!variants || typeof variants !== 'object' || !('specials' in variants || 'specialIds' in variants)) return variants;
  const { specials } = variants as { specials?: unknown };
  return { ...variants, specialIds: Array.isArray(specials) ? specials : [] };
}
