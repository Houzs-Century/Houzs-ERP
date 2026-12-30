import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { isSmallGoods } from './delivery-invoice-flow';

type Flip = { companyId: number | null; itemGroup: string | null; itemCode: string; from: string; fromQty: number; to: string };

/** The columns that ask for the shortage bell, written in the same UPDATE as the line's new stock status. */
export type ShortMark = { postage_short_at: string | null; postage_short_from: number | null };

/**
 * PURE. What one allocation flip writes for the bell: a Houzs accessory line that leaves READY is marked, a line that is
 * READY again loses its mark, any other flip leaves it alone. Whether the SO was sent Postage Confirm is asked when the bell
 * rings (`postage-short-bell.ts`): the message can go out while the allocation runs.
 */
export function shortMarkOf(f: Flip, now: string): ShortMark | null {
  if (f.to === 'READY') return { postage_short_at: null, postage_short_from: null };
  if (f.from !== 'READY' || f.companyId !== HARD_BOUND_COMPANY_ID || !isSmallGoods(f)) return null;
  return { postage_short_at: now, postage_short_from: f.fromQty };
}
