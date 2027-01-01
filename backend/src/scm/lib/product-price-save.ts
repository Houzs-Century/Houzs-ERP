import { ORDINARY_SOFA_TIER, SOFA_PRICE_TIERS, fmtSen, type PosTierPrices, type SofaPriceTier } from '../shared';
import type { PosTierPriceChange } from './pos-tier-prices';

type Sb = { from: (t: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- the supabase client here is untyped, as in every SCM helper

export type SeatSlot = { height: string; priceSen?: number | null; tier?: SofaPriceTier; sellingPriceSen?: number | null };
type SeatPart = 'priceSen' | 'sellingPriceSen';

const FLAT = {
  basePriceSen: { column: 'base_price_sen', name: 'Price 2', cost: true },
  price1Sen: { column: 'price1_sen', name: 'Price 1', cost: true },
  costPriceSen: { column: 'cost_price_sen', name: 'The cost price', cost: true },
  costPctBp: { column: 'cost_pct_bp', name: 'Cost %', cost: true },
  sellPriceSen: { column: 'sell_price_sen', name: 'The selling price', cost: false },
  pwpPriceSen: { column: 'pwp_price_sen', name: 'The PWP price', cost: false },
} as const;
type FlatField = keyof typeof FLAT;

/** The prices the person had on screen when they started typing: only a price that differs from these was changed by them. */
export type PricesSeen = Partial<Record<FlatField, number | null>> & { seatHeightPrices?: SeatSlot[] | null; posTierPrices?: PosTierPrices | null };

export type PriceClash = {
  field: FlatField | 'seatHeightPrices' | 'posTierPrices';
  name: string;
  cost: boolean;
  current: number | null;
  height?: string;
  tier?: string;
  part?: string;
};

const sellingLevel = (tier: SofaPriceTier) => `Price ${SOFA_PRICE_TIERS.indexOf(tier) + 1}`;
const costLevel = (tier: SofaPriceTier) => tier.replace('PRICE_', 'Price ');

export const seatKeyOf = (s: SeatSlot): string => `${s.height}|${s.tier ?? ORDINARY_SOFA_TIER}`;

const byKey = (slots: readonly SeatSlot[]): Map<string, SeatSlot> => {
  const map = new Map<string, SeatSlot>();
  for (const s of slots) if (!map.has(seatKeyOf(s))) map.set(seatKeyOf(s), s);
  return map;
};

/** The stored seat prices with only what changed between `seen` and `sent` laid on them. */
export function mergeSeatChanges(stored: readonly SeatSlot[], seen: readonly SeatSlot[], sent: readonly SeatSlot[]): { slots: SeatSlot[]; clashes: PriceClash[] } {
  const [before, after, now] = [byKey(seen), byKey(sent), byKey(stored)];
  const clashes: PriceClash[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(key);
    const typed = after.get(key);
    const { height, tier = ORDINARY_SOFA_TIER } = (typed ?? was)!;
    const change = (part: SeatPart, next: number | null) => {
      const slot = now.get(key);
      const current = slot?.[part] ?? null;
      if (next === (was?.[part] ?? null) || next === current) return;
      if (current !== (was?.[part] ?? null)) {
        const cost = part === 'priceSen';
        clashes.push({ field: 'seatHeightPrices', name: cost ? `The cost for seat ${height} at ${costLevel(tier)}` : `The selling price for seat ${height} at ${sellingLevel(tier)}`, cost, current, height, tier, part });
        return;
      }
      const { [part]: _replaced, ...rest } = slot ?? { height, tier };
      now.set(key, part === 'priceSen' && next === null ? rest : { ...rest, [part]: next });
    };
    if (!typed) change('priceSen', null);
    else {
      if ('priceSen' in typed) change('priceSen', typed.priceSen ?? null);
      if ('sellingPriceSen' in typed) change('sellingPriceSen', typed.sellingPriceSen ?? null);
    }
  }
  return { slots: [...now.values()].filter((s) => s.priceSen != null || 'sellingPriceSen' in s), clashes };
}

/** Prices that are not by seat and were changed by someone else to another amount than the one being saved. */
export function flatPriceClashes(seen: PricesSeen, sent: Partial<Record<FlatField, number | null>>, current: Record<string, unknown>): PriceClash[] {
  return (Object.keys(FLAT) as FlatField[]).flatMap((field) => {
    const next = sent[field];
    const was = seen[field];
    const now = (current[FLAT[field].column] ?? null) as number | null;
    if (next === undefined || was === undefined || next === was || now === was || now === next) return [];
    return [{ field, name: FLAT[field].name, cost: FLAT[field].cost, current: now }];
  });
}

export function levelPriceClashes(seen: PosTierPrices | null, changes: readonly PosTierPriceChange[]): PriceClash[] {
  return changes.flatMap(({ field, oldValueSen }) => {
    const [kind, tier] = field.split(':') as [string, SofaPriceTier];
    const part = kind === 'pos_tier_pwp' ? 'pwpPriceSen' : 'sellingPriceSen';
    if ((seen?.[tier]?.[part] ?? null) === oldValueSen) return [];
    return [{ field: 'posTierPrices' as const, name: `The ${part === 'pwpPriceSen' ? 'PWP' : 'selling'} price at ${sellingLevel(tier)}`, cost: false, current: oldValueSen, tier, part }];
  });
}

export function priceChangedBody(clashes: readonly PriceClash[], mayViewCost: boolean) {
  const shown = (c: PriceClash) => {
    if (c.cost && !mayViewCost) return `${c.name} was changed.`;
    if (c.current === null) return `${c.name} is now blank.`;
    return `${c.name} is now ${c.field === 'costPctBp' ? `${c.current / 100}%` : fmtSen(c.current)}.`;
  };
  return {
    error: 'price_changed',
    reason: `Someone else changed this product while you were editing. ${clashes.map(shown).join(' ')} Nothing was saved for this product.`,
    clashes: clashes.map(({ name: _name, cost, current, ...at }) => ({ ...at, ...(cost && !mayViewCost ? {} : { current }) })),
  };
}

export const MAX_SAVE_TRIES = 10;
export const PRODUCT_BUSY = { error: 'product_busy', reason: 'This product is being saved by someone else right now. Nothing was saved. Try again in a moment.' };

/** Later than the time the row was read with, so a second save that read the same row finds it changed. */
export function nextUpdatedAt(readAt: unknown): string {
  const before = Date.parse(String(readAt));
  return new Date(Math.max(Date.now(), Number.isNaN(before) ? 0 : before + 1)).toISOString();
}

/** Writes onto the seat prices as they are at that moment; when someone saved in between, it reads them again. */
export async function updateOntoLatestSeats(
  sb: Sb,
  scope: <Q>(query: Q) => Q,
  patchOf: (storedSeats: unknown) => Record<string, unknown>,
): Promise<{ error: { message: string } | null }> {
  for (let attempt = 0; attempt < MAX_SAVE_TRIES; attempt += 1) {
    const { data: row, error: readError } = await scope(sb.from('mfg_products').select('seat_height_prices, updated_at')).maybeSingle();
    if (readError) return { error: readError };
    if (!row) return { error: { message: 'This product is no longer in the list.' } };
    const { data: saved, error } = await scope(
      sb.from('mfg_products').update({ ...patchOf(row.seat_height_prices), updated_at: nextUpdatedAt(row.updated_at) }).eq('updated_at', row.updated_at),
    ).select('id');
    if (error) return { error };
    if (saved.length > 0) return { error: null };
  }
  return { error: { message: PRODUCT_BUSY.reason } };
}
