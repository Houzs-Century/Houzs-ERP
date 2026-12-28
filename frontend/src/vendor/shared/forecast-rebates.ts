/** A sales rebate's tier: its rate once a month's base reaches `fromSen`. */
export type RebateTier = { fromSen: number; bp: number };

/** The kinds of line a supplier's rebates add: the sponsor rebate, the sales rebate, the display discount on the POs. */
export type RebateKind = 'sponsor' | 'sales' | 'display';

const REBATE_KEY = 'rebate:';
/** What a supplier's rebate line goes by where an account has its code: on the P&L's layout, and when its figure is opened. */
export const rebateKey = (supplierCode: string, kind: RebateKind): string => `${REBATE_KEY}${supplierCode}:${kind}`;
export const isRebateKey = (key: string): boolean => key.startsWith(REBATE_KEY);

/** A rate of an amount, to the sen. */
export const ofBp = (sen: number, bp: number): number => Math.round((sen * bp) / 10_000);

/** The tier a month's base reaches: the highest whose threshold it meets, else none. */
export function tierBp(tiers: readonly RebateTier[], baseSen: number): number {
  let bp = 0;
  for (const t of tiers) if (baseSen >= t.fromSen) bp = t.bp;
  return bp;
}

/** A supplier's rebates as a forecast month works them out (owner 2026-12-28: they follow the mattresses bought from it that
    month, not the sales): its own terms, and how much of the goods bought from it each rebate is given on, in basis points of
    them as over the 3 finished months. Its goods are its bills less the accessories: the products the sponsor rebate leaves
    out come off the first share, the display sets off the second, and the accessories the sales rebate counts are in it. */
export type RebateTerms = { supplierCode: string; label: string; sponsorBp: number; salesTiers: RebateTier[]; sponsorOnBp: number; salesOnBp: number };
/** One month's rebates on `goodsSen` of its goods: what each is given on, and the tier the sales rebate's base reaches. */
export type WorkedRebates = { goodsSen: number; sponsorBaseSen: number; sponsorSen: number; salesBaseSen: number; salesBp: number; salesSen: number };

/** A month's rebates on what is bought from the supplier in it; none on nothing. */
export function workRebates(t: RebateTerms, boughtSen: number): WorkedRebates {
  const goodsSen = Math.max(boughtSen, 0);
  const sponsorBaseSen = ofBp(goodsSen, t.sponsorOnBp);
  const salesBaseSen = ofBp(goodsSen, t.salesOnBp);
  const salesBp = tierBp(t.salesTiers, salesBaseSen);
  return { goodsSen, sponsorBaseSen, sponsorSen: ofBp(sponsorBaseSen, t.sponsorBp), salesBaseSen, salesBp, salesSen: ofBp(salesBaseSen, salesBp) };
}
