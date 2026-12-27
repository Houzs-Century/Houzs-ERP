import { ORDINARY_SOFA_TIER, type SofaPriceTier } from '../shared';
import type { RecomputedLine } from './mfg-pricing-recompute';
import { PRICE_LEVEL_NAME } from './sofa-fabric-tiers';

export type NotPricedRefusal = {
  error: 'not_priced';
  reason: string;
  itemCode: string;
  level: SofaPriceTier;
  modules?: string[];
};

type NotPriced = NonNullable<RecomputedLine['unpriced']> & {
  itemCode: string;
  pwp: boolean;
  wasSoldAtTier: boolean;
};

const listed = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;

function reasonOf({ itemCode, what, tier, modules, seatHeight, pwp, wasSoldAtTier }: NotPriced): string {
  if (what === 'sofa' && modules.length === 0) {
    return `The price of ${itemCode} could not be worked out, so it was not saved. Try again, or build the sofa again.`;
  }
  const lacks = `${modules.length > 0 ? listed(modules) : itemCode} ${modules.length > 1 ? 'have' : 'has'} no ${pwp ? 'PWP price' : 'price'}`;
  const level = PRICE_LEVEL_NAME[tier];
  const seat = seatHeight && /^\d/.test(seatHeight) ? ` at ${seatHeight}"` : '';
  if (wasSoldAtTier) {
    return `${lacks} at ${level}${seat} any more, the level this ${what} was sold at, so what a new fabric changes cannot be worked out. Set that price in SKU Master first.`;
  }
  if (tier === ORDINARY_SOFA_TIER) return `${lacks}${seat}, so this ${what} cannot be sold. Set the price in SKU Master.`;
  return `${lacks} in this fabric (${level.replace(/[()]/g, '')})${seat}, so this ${what} cannot be sold in it. Choose another fabric, or set the price in SKU Master.`;
}

/** What a 2990 sofa or bedframe with no price at its fabric's level is refused with: a
 *  blank price means not for sale (2990 owner 2026-12-27), never RM 0 and never another
 *  level's. */
export function notPriced(args: NotPriced): NotPricedRefusal {
  return {
    error: 'not_priced',
    reason: reasonOf(args),
    itemCode: args.itemCode,
    level: args.tier,
    ...(args.modules.length > 0 ? { modules: args.modules } : {}),
  };
}

/** The same for a line the re-price found no price for; null = it may be saved. */
export function lineNotPriced(line: Pick<RecomputedLine, 'itemCode' | 'unpriced'> | null | undefined): NotPricedRefusal | null {
  return line?.unpriced ? notPriced({ ...line.unpriced, itemCode: line.itemCode, pwp: false, wasSoldAtTier: false }) : null;
}
