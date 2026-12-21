/**
 * PURE. Plans one approved target of rekey-ac-own-po.mjs: blank AutoCount
 * opening units handed back to the order lines whose own PO was received in
 * AutoCount, under that PO's full variant and batch.
 *
 * `target`: { qty }. `lot`: the approved opening lot as read, or null.
 * `lines`: the order's lines of this item on this PO, in fill order, each
 *   { soItemId, lineNo, qty, live, delivered, ownLotQty, poVk, soVk, poStatus }.
 * `lotWanted`: units of this lot every approved target asks for together.
 * `found`: the unit is put back as found stock (owner 2026-12-17: an order whose
 *   own PO was received has its unit), so no opening lot is taken.
 * `target.relabel`: the lot already carries the PO variant and only lacks the
 *   PO batch; it must hold that exact variant and no batch.
 * Returns { status: 'REKEY' | 'NOTHING' | 'SKIP', reasons, slices: [{ soItemId, lineNo, vk, qty }] }.
 */
export function planOwnPoRekey({ target, lot, lines, lotWanted, found }) {
  const reasons = [];
  if (found) { if (!lines.length) reasons.push("no line of this order is on this PO"); }
  else if (!lot) return { status: "SKIP", reasons: ["approved lot not found"], slices: [] };
  if (!found && target.relabel) {
    if (lot.variantKey === "") reasons.push("relabel lot has no variant");
    if (lot.batchNo) reasons.push(`lot already has batch ${lot.batchNo}`);
    if (lot.qtyRemaining < lotWanted) reasons.push(`lot holds ${lot.qtyRemaining}, the approved targets ask ${lotWanted}`);
    if (!lines.length) reasons.push("no line of this order is on this PO");
  } else if (!found) {
    if (lot.sourceDocType !== "AC_CUTOVER") reasons.push(`lot is ${lot.sourceDocType}, not an AutoCount opening lot`);
    if (lot.variantKey !== "") reasons.push("lot already carries a variant");
    if (lot.batchNo) reasons.push(`lot already has batch ${lot.batchNo}`);
    if (lot.qtyRemaining < lotWanted) reasons.push(`lot holds ${lot.qtyRemaining}, the approved targets ask ${lotWanted}`);
    if (!lines.length) reasons.push("no line of this order is on this PO");
  }
  if (reasons.length) return { status: "SKIP", reasons, slices: [] };
  const mustVk = !found && target.relabel ? lot.variantKey : null;

  const slices = [];
  let left = target.qty;
  let alreadyKeyed = 0;
  for (const l of lines) {
    if (left <= 0) break;
    const why = [];
    if (!l.live) why.push("order line not live");
    if (l.delivered) why.push("already on a delivery order");
    if (l.poStatus !== "RECEIVED") why.push(`PO is ${l.poStatus}`);
    if (!l.poVk) why.push("PO line has no variant");
    if (l.poVk && l.soVk && l.poVk !== l.soVk) why.push("PO variant differs from the order line");
    if (mustVk !== null && l.poVk !== mustVk) why.push("PO variant differs from the relabel lot");
    if (why.length) { reasons.push(`line ${l.lineNo}: ${why.join(", ")}`); continue; }
    const room = Math.max(0, l.qty - l.ownLotQty);
    alreadyKeyed += Math.min(l.ownLotQty, l.qty);
    const take = Math.min(room, left);
    if (take > 0) { slices.push({ soItemId: l.soItemId, lineNo: l.lineNo, vk: l.poVk, qty: take }); left -= take; }
  }
  if (!slices.length && alreadyKeyed >= target.qty && !reasons.length) return { status: "NOTHING", reasons: ["every line already holds its own PO units"], slices: [] };
  if (left > 0) return { status: "SKIP", reasons: [...reasons, `${left} of ${target.qty} unit(s) have no line to go to`], slices: [] };
  return { status: "REKEY", reasons, slices };
}
