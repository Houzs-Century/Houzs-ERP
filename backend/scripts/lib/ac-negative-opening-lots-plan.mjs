// The planner behind repair-ac-negative-opening-lots.mjs. Pure: no database.
//
// The case PR #6320 (ac-phantom-lots-plan.mjs) deliberately skipped: AutoCount
// went live NEGATIVE (or a negative AutoCount adjustment found no lot), the FIFO
// trigger discarded the shortfall, and a later receipt or count then filled the
// lot ledger above the movement ledger. The documents decide which ledger is
// right, so a bucket qualifies only when every gate holds:
//   1. the movement ledger at the AutoCount cutover (all variants) equals
//      AutoCount's go-live opening;
//   2. no movement since stands on a missing document, and every cancelled
//      document nets to zero in the bucket (its stock-out and its add-back);
//   3. when a stock take was posted since, the blank ledger today equals what
//      was counted plus every movement after that post (the count agrees);
//   4. every other variant of the item at the warehouse agrees (lots = ledger),
//      so the surplus is not a mis-keyed variant;
//   5. the blank bucket's open lots stand above max(ledger, 0) by a surplus no
//      larger than what the AutoCount outflows failed to draw;
//   6. the open lots can give the surplus from their FREE qty (what no live
//      hard-bound sales line holds, scm.fn_hard_bound_lot_free_qty).
// The surplus is drawn from the oldest open lot first and attached to the short
// AutoCount outflows, oldest first, so afterwards lots = max(ledger, 0) and the
// planner finds nothing (re-run inert). Lots never go below zero: a bucket whose
// ledger stays negative ends with no open lot.

/**
 * @param {{ acOpening: number | null, ledgerAtCutAll: number, docProblems: string[],
 *           count: { takeNo: string, counted: number, after: number } | null,
 *           otherVariantsDisagree: number, blankLedger: number, blankLots: number,
 *           shorts: { movementId: string, docNo: string, createdAt: string, short: number }[],
 *           lots: { lotId: string, receivedAt: string, free: number }[] }} b
 */
export function planAcNegativeOpeningBucket(b) {
  const target = Math.max(b.blankLedger, 0);
  const surplus = b.blankLots - target;
  if (surplus <= 0) return { status: "NOTHING", why: `blank lots ${b.blankLots} do not stand above max(ledger ${b.blankLedger}, 0)`, n: 0, slices: [] };
  const refuse = (why) => ({ status: "SKIP", why, n: 0, slices: [] });
  if (b.acOpening === null) return refuse("no AutoCount opening balance for this item and location");
  if (b.ledgerAtCutAll !== b.acOpening) return refuse(`ledger at the cutover ${b.ledgerAtCutAll} is not the AutoCount opening ${b.acOpening}`);
  if (b.docProblems.length) return refuse(`documents do not support the ledger: ${b.docProblems.join("; ")}`);
  if (b.count && b.count.counted + b.count.after !== b.blankLedger) {
    return refuse(`${b.count.takeNo} counted ${b.count.counted}, plus ${b.count.after} since = ${b.count.counted + b.count.after}, not the ledger ${b.blankLedger}`);
  }
  if (b.otherVariantsDisagree > 0) return refuse(`${b.otherVariantsDisagree} other variant(s) disagree; settle those first`);
  const shortTotal = b.shorts.reduce((s, x) => s + x.short, 0);
  if (surplus > shortTotal) return refuse(`lots stand ${surplus} above max(ledger, 0), the AutoCount outflows are short only ${shortTotal}`);

  const lots = [...b.lots].sort((x, y) => (x.receivedAt < y.receivedAt ? -1 : x.receivedAt > y.receivedAt ? 1 : x.lotId < y.lotId ? -1 : 1))
    .map((l) => ({ ...l, left: Math.max(0, l.free) }));
  const free = lots.reduce((s, l) => s + l.left, 0);
  if (free < surplus) return refuse(`open lots give ${free} free unit(s) (the rest is held by hard-bound lines), ${surplus} needed`);

  const shorts = [...b.shorts].sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : x.movementId < y.movementId ? -1 : 1));
  const slices = [];
  let remaining = surplus;
  for (const s of shorts) {
    let need = Math.min(s.short, remaining);
    for (const l of lots) {
      if (need <= 0) break;
      const take = Math.min(need, l.left);
      if (take <= 0) continue;
      slices.push({ movementId: s.movementId, docNo: s.docNo, lotId: l.lotId, qty: take });
      l.left -= take;
      need -= take;
      remaining -= take;
    }
    if (remaining <= 0) break;
  }
  return { status: "CLOSE", why: null, n: surplus, slices };
}
