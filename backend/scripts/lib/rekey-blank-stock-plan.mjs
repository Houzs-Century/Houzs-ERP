// ---------------------------------------------------------------------------
// The planner behind rekey-blank-stock.mjs. Pure: no database, no clock.
//
// A bucket is (warehouse, item, FULL variant key). Its old DO shipped the old
// order's own AutoCount unit, which sits in the BLANK-variant bucket of the same
// item + warehouse, but the DO's OUT was keyed to the full variant. The full
// bucket went negative, and a later PO receipt for ANOTHER order (same item +
// full variant) was swallowed: by fn_reconcile_uncosted_out in the lot ledger
// and by netting in the qty ledger. The blank bucket keeps a phantom surplus.
//
// Re-key = take N units out of blank (FIFO, as the trigger will) and put N into
// the full variant at the consumed lots' own cost. N is chosen so that, after
// the re-key, the full variant holds exactly the swallowed PO units whose open
// order has not shipped yet ("stolenOpen"), on top of the units it already
// holds for OTHER hard-bound order lines ("heldOther": open lots of another PO
// batch that a live sales line of that PO still owns — HC-SO-011561's unit in
// the SQUARE PILLOW ch141-05 bucket is not HC-SO-010070's to take):
//
//   qty ledger : fullBal + N                     = stolenOpen + heldOther
//   lot ledger : fullLots + N - uncostedDoUnits  = stolenOpen + heldOther
//
// (the uncosted DO units are what fn_reconcile_uncosted_out takes from the new
// lot straight away — the old DOs' own shipments, now costed at blank cost).
// N may never exceed the units DOs shipped from this full bucket for order
// lines whose own receipt is an AutoCount mirror GRN ("mirrorShipped"): those
// are the units the blank bucket still counts, so they bound what can move.
// The two equations give the same N only when the two ledgers already agree on
// the full bucket; when they do not, the bucket is refused: re-keying would fix
// one ledger and leave the other wrong, and which one is right is a person's
// call. Both equations reach 0 once applied, so a re-run plans nothing.
// ---------------------------------------------------------------------------

/** FIFO slices of `n` units over open lots, in the trigger's order
 *  (received_at, then id). null when the lots cannot cover n. */
export function fifoSlices(lots, n) {
  const ordered = [...lots]
    .filter((l) => Number(l.qtyRemaining) > 0)
    .sort((a, b) => (String(a.receivedAt) < String(b.receivedAt) ? -1 : String(a.receivedAt) > String(b.receivedAt) ? 1 : String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
  const out = [];
  let left = n;
  for (const l of ordered) {
    if (left <= 0) break;
    const take = Math.min(Number(l.qtyRemaining), left);
    out.push({ lotId: l.id, sourceDocNo: l.sourceDocNo ?? null, batchNo: l.batchNo ?? null, receivedAt: l.receivedAt, unitCostSen: l.unitCostSen, qty: take });
    left -= take;
  }
  return left > 0 ? null : out;
}

/**
 * Plan one bucket.
 * @param {object} b
 * @param {boolean} b.evidenceFound   a retro consumption by one of the bucket's evidence DOs exists
 * @param {boolean} b.foreignLots     a lot of another company sits in this warehouse + item (the trigger's FIFO has no company predicate)
 * @param {number}  b.stolenOpen      swallowed PO units whose bound order line is still open and undelivered
 * @param {number}  b.heldOther       full-variant open units of OTHER PO batches still owned by a live hard-bound line
 * @param {number}  b.mirrorShipped   full-bucket DO OUT units of order lines whose own receipt is a mirror GRN
 * @param {number}  b.fullBal         qty ledger, full variant
 * @param {number}  b.fullLots        open lots, full variant
 * @param {number}  b.uncosted        DO OUT units in the full bucket that fn_reconcile_uncosted_out would cost
 * @param {number}  b.priorRekeyQty   units already re-keyed into this full bucket by this tool
 * @param {number}  b.blankBal        qty ledger, blank variant, still available to this run
 * @param {Array}   b.blankLots       open blank lots (variant_key = ''), remaining after earlier buckets of this run
 */
export function planRekeyBucket(b) {
  for (const k of ["heldOther", "mirrorShipped"]) {
    if (typeof b[k] !== "number" || !Number.isFinite(b[k])) throw new Error(`planRekeyBucket: ${k} is required (got ${b[k]})`);
  }
  const owed = b.stolenOpen + b.heldOther;
  const nQty = owed - b.fullBal;
  const nLots = owed + b.uncosted - b.fullLots;
  const base = { nQty, nLots, n: 0, slices: [] };
  if (b.foreignLots) return { ...base, status: "SKIP", reasons: ["another company's lots share this warehouse + item"] };
  if (!b.evidenceFound) return { ...base, status: "SKIP", reasons: ["none of the evidence DOs' retro consumptions found on this bucket"] };
  const n = Math.max(0, nQty);
  if (b.priorRekeyQty > 0) {
    return n === 0
      ? { ...base, status: "NOTHING", reasons: [`already re-keyed ${b.priorRekeyQty} unit(s)`] }
      : { ...base, status: "SKIP", reasons: [`already re-keyed ${b.priorRekeyQty} unit(s) and still ${n} short: manual review`] };
  }
  if (n === 0) return { ...base, status: "NOTHING", reasons: [`full variant already holds ${b.fullBal} >= ${owed} owed${b.heldOther ? ` (${b.stolenOpen} swallowed + ${b.heldOther} held for other lines)` : ""}`] };
  if (nQty !== nLots) {
    return { ...base, status: "SKIP", reasons: [`full-variant ledgers disagree: qty ledger needs ${nQty}, lot ledger needs ${nLots} (full ledger ${b.fullBal} units, open lots ${b.fullLots}, uncosted DO units ${b.uncosted})`] };
  }
  const reasons = [];
  if (b.mirrorShipped < n) reasons.push(`only ${b.mirrorShipped} unit(s) shipped from this bucket for mirror-received order lines < ${n}`);
  if (b.blankBal < n) reasons.push(`blank ledger ${b.blankBal} < ${n}`);
  const lotQty = b.blankLots.reduce((s, l) => s + Number(l.qtyRemaining), 0);
  if (lotQty < n) reasons.push(`blank open lots ${lotQty} < ${n}`);
  if (reasons.length) return { ...base, status: "SKIP", reasons };
  return { ...base, status: "REKEY", n, slices: fifoSlices(b.blankLots, n), reasons: [] };
}

/** Plan buckets in order, drawing on a shared blank pool per (warehouse, item):
 *  two full variants of one item in one warehouse take from the same blank stock. */
export function planRekeyAll(buckets) {
  const pool = new Map();
  return buckets.map((b) => {
    const k = `${b.warehouseId}|${b.itemCode}`;
    if (!pool.has(k)) pool.set(k, { bal: b.blankBal, lots: b.blankLots.map((l) => ({ ...l })) });
    const p = pool.get(k);
    const plan = planRekeyBucket({ ...b, blankBal: p.bal, blankLots: p.lots });
    if (plan.status === "REKEY") {
      p.bal -= plan.n;
      for (const s of plan.slices) {
        const lot = p.lots.find((l) => l.id === s.lotId);
        lot.qtyRemaining = Number(lot.qtyRemaining) - s.qty;
      }
    }
    return { ...b, plan };
  });
}
