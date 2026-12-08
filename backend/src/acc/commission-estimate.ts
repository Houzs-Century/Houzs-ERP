// ----------------------------------------------------------------------------
// acc/commission-estimate — the commission the P&L shows as an estimate (owner
// 2026-12-07: 「不能根据我的 event commission 的 amount放过来吗？」, then
// 「只显示估算」).
//
// The monthly release (acc/commission-release-plan.ts) is worked out as it
// stands now, with one addition: a month from the books' start whose commission
// bill is not on the books yet is given a stand-in bill, what the Event
// Commission pays its orders by SO date (as closing the month stores it, the
// closed months' adjustments it carries included), so its orders release as
// they sell like any billed month's. The estimate of a month is that release
// less what the release has posted in it: in the running month (posted the
// night it ends) all of it, in the month before the part the books do not hold
// yet, mostly the stand-in's.
//
// Display only, never posted. A bill once keyed replaces its stand-in, and the
// nightly release books the month again with the real bill. On orders (the
// Performance P&L, which shows each month's bills in place of the release) the
// stand-in is the month's bill itself (owner 2026-12-08: 「commission还是空的」).
// ----------------------------------------------------------------------------

import { billsByMonth } from './commission-bills';
import { monthsFromTo, planCommissionRelease, type PlanInput, type PrepaidLine, type Ym } from './commission-release-plan';
import type { Estimate } from './expense-estimates';

/** A month's orders and what the Event Commission pays each: the bill a month not billed yet stands in for. */
export type StandIn = { month: Ym; perOrder: ReadonlyArray<readonly [string, number]> };
/** The bill a stand-in makes: what the Event Commission pays the month's orders. */
export const standInBill = (s: StandIn): number => s.perOrder.reduce((t, [, sen]) => t + sen, 0);

/** What the estimate needs, read for a day: the commission account, the release worked out per month, the
    months standing in and the bill each stands in with, and the release posted per month. */
export type ReleaseRead = { code: string; worked: ReadonlyMap<Ym, number>; standIn: readonly Ym[]; standInSen: ReadonlyMap<Ym, number>; posted: ReadonlyMap<Ym, number> };
/** The read for `today` (Malaysia); `read` null where the company releases no commission. */
export type ReleaseSource = (today: string) => Promise<{ ok: true; read: ReleaseRead | null } | { ok: false; reason: string }>;

/** The months from `from` to `through` that no commission bill names (or whose bills add up to nothing). */
export function monthsWithoutBill(prepaid: ReadonlyArray<Pick<PrepaidLine, 'month' | 'amountSen'>>, from: Ym, through: Ym): Ym[] {
  const bills = billsByMonth(prepaid);
  return monthsFromTo(from, through).filter((m) => Math.round(bills.get(m) ?? 0) === 0);
}

/** The release of every month from the books' start to `input.through`, each stand-in billed at its orders' Event
    Commission and split by it. */
export function releaseWorked(input: PlanInput, standIns: readonly StandIn[]): Map<Ym, number> {
  const mine = new Set(standIns.map((s) => s.month));
  const plan = planCommissionRelease({
    ...input,
    prepaid: [
      ...input.prepaid,
      ...standIns.map((s) => ({ month: s.month, amountSen: standInBill(s), docNo: `event-commission:${s.month}` })),
    ],
    closes: [...input.closes.filter((k) => !mine.has(k.month)), ...standIns.map((s) => ({ month: s.month, perOrder: s.perOrder }))],
  });
  return new Map(plan.months.map((m) => [m.month, m.totalSen]));
}

/** The commission estimates on `months` (the month before, the running month): each month's release as worked out
    less what the release posted in it, on the commission account. `standIn`: the months standing in; an estimate
    names those up to its own month. */
export function releaseEstimates(input: {
  code: string;
  months: readonly Ym[];
  worked: ReadonlyMap<Ym, number>;
  posted: ReadonlyMap<Ym, number>;
  standIn: readonly Ym[];
}): Estimate[] {
  const out: Estimate[] = [];
  for (const ym of input.months) {
    const worked = input.worked.get(ym);
    if (worked === undefined) continue;
    const posted = input.posted.get(ym) ?? 0;
    const sen = Math.round(worked - posted);
    if (sen === 0) continue;
    out.push({ code: input.code, team: null, ym, sen, fromYm: ym, partly: Math.round(posted) !== 0, release: { standIn: input.standIn.filter((m) => m <= ym) } });
  }
  return out;
}
