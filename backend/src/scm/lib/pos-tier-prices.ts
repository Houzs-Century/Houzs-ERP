import { ORDINARY_SOFA_TIER, SOFA_PRICE_TIERS, type PosTierPrices, type SofaPriceTier } from '../shared';

const KEYS = [['sellingPriceSen', 'pos_tier_selling'], ['pwpPriceSen', 'pos_tier_pwp']] as const;

export type PosTierPriceChange = { field: string; oldValueSen: number | null; newValueSen: number | null };

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** `mfg_products.pos_tier_prices` after a save (2990 owner 2026-12-27): a bedframe's
 *  selling and PWP price at each level besides Price 2, whose prices are
 *  sell_price_sen and pwp_price_sen. Only what is named changes; null or 0 clears it.
 *  Null = the save is malformed. */
export function mergePosTierPrices(stored: PosTierPrices | null | undefined, sent: unknown): { prices: PosTierPrices; changes: PosTierPriceChange[] } | null {
  if (!isObject(sent)) return null;
  const prices: PosTierPrices = { ...(stored ?? {}) };
  const changes: PosTierPriceChange[] = [];
  for (const [level, at] of Object.entries(sent)) {
    const tier = SOFA_PRICE_TIERS.find((t) => t === level && t !== ORDINARY_SOFA_TIER);
    if (!tier || !isObject(at) || Object.keys(at).some((key) => !KEYS.some(([known]) => known === key))) return null;
    for (const [key, field] of KEYS) {
      if (!(key in at)) continue;
      const sen = at[key];
      if (sen !== null && !(Number.isInteger(sen) && (sen as number) >= 0)) return null;
      const next = (sen as number | null) || null;
      const now = prices[tier]?.[key] ?? null;
      if (next !== now) changes.push({ field: `${field}:${tier}`, oldValueSen: now, newValueSen: next });
      setPrice(prices, tier, key, next);
    }
  }
  return { prices, changes };
}

function setPrice(prices: PosTierPrices, tier: SofaPriceTier, key: 'sellingPriceSen' | 'pwpPriceSen', sen: number | null): void {
  const { [key]: _was, ...rest } = prices[tier] ?? {};
  const at = sen === null ? rest : { ...rest, [key]: sen };
  if (Object.keys(at).length > 0) prices[tier] = at;
  else delete prices[tier];
}
