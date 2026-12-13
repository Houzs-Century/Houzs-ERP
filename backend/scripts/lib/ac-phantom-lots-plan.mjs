// The planner behind repair-ac-outflow-phantom-lots.mjs. Pure: no database.
//
// A bucket qualifies only when every gate holds, so the units closed are the
// ones the documents prove are not there:
//   1. the movement ledger at the AutoCount cutover (all variants of the item at
//      the warehouse) equals AutoCount's go-live opening balance;
//   2. today the blank bucket's open lots stand above its movement ledger by
//      exactly the units the AutoCount outflows failed to draw;
//   3. the same gap already stood at the cutover (it is AutoCount-side, not a
//      later document's);
//   4. the blank movement ledger is not negative;
//   5. the AutoCount opening lots can give the units from their FREE qty
//      (what no live hard-bound sales line holds).
// The draw is attached to the short outflow itself, oldest outflow first, from
// the oldest AutoCount opening lot first, so afterwards each outflow drew what it
// took and the planner finds nothing (re-run inert).

/**
 * @param {{ acOpening: number | null, ledgerAtCutAll: number, ledgerAtCutBlank: number, lotsAtCutBlank: number,
 *           blankLedger: number, blankLots: number,
 *           shorts: { movementId: string, docNo: string, createdAt: string, short: number }[],
 *           acLots: { lotId: string, receivedAt: string, free: number }[] }} b
 */
export function planAcPhantomBucket(b) {
  const shortTotal = b.shorts.reduce((s, x) => s + x.short, 0);
  if (shortTotal === 0) return { status: "NOTHING", why: "every AutoCount outflow already drew what it took", n: 0, slices: [] };
  const refuse = (why) => ({ status: "SKIP", why, n: 0, slices: [] });
  if (b.acOpening === null) return refuse("no AutoCount opening balance for this item and location");
  if (b.ledgerAtCutAll !== b.acOpening) return refuse(`ledger at the cutover ${b.ledgerAtCutAll} is not the AutoCount opening ${b.acOpening}`);
  if (b.blankLedger < 0) return refuse(`blank movement ledger is ${b.blankLedger}, negative`);
  const gapNow = b.blankLots - b.blankLedger;
  if (gapNow !== shortTotal) return refuse(`blank lots stand ${gapNow} above the ledger, the AutoCount outflows are short ${shortTotal}`);
  const gapAtCut = b.lotsAtCutBlank - b.ledgerAtCutBlank;
  if (gapAtCut !== shortTotal) return refuse(`at the cutover the blank gap was ${gapAtCut}, not ${shortTotal}`);

  const lots = [...b.acLots].sort((x, y) => (x.receivedAt < y.receivedAt ? -1 : x.receivedAt > y.receivedAt ? 1 : x.lotId < y.lotId ? -1 : 1))
    .map((l) => ({ ...l, left: Math.max(0, l.free) }));
  const free = lots.reduce((s, l) => s + l.left, 0);
  if (free < shortTotal) return refuse(`AutoCount opening lots give ${free} free unit(s), ${shortTotal} needed`);

  const shorts = [...b.shorts].sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : x.movementId < y.movementId ? -1 : 1));
  const slices = [];
  for (const s of shorts) {
    let need = s.short;
    for (const l of lots) {
      if (need <= 0) break;
      const take = Math.min(need, l.left);
      if (take <= 0) continue;
      slices.push({ movementId: s.movementId, docNo: s.docNo, lotId: l.lotId, qty: take });
      l.left -= take;
      need -= take;
    }
  }
  return { status: "CLOSE", why: null, n: shortTotal, slices };
}
