import { contactedForPendingSchedule } from '../../src/scm/lib/contacted-orders.ts';

/** Split the SO that carry a Pending Schedule stamp into the ones to release
 *  (HC-0295: stamped by the board although the customer was never contacted)
 *  and the ones to keep: contacted, or put there by a person on the board.
 *  `lastManualByDoc` maps an SO to the `to` of its newest board-made
 *  deliveryState change (null when that change was "Back to Pending Delivery").
 *  `postageOn`: whether postage by SPX is on (`readPostageOn`). */
export function pickReleasable(stamped, lastManualByDoc, postageOn) {
  const release = [];
  const keepContacted = [];
  const keepManual = [];
  for (const so of stamped) {
    if (contactedForPendingSchedule(so.delivery_message_status ?? null, so.amended_delivery_date ?? null, postageOn)) keepContacted.push(so);
    else if (lastManualByDoc.get(so.doc_no) === 'PENDING_SCHEDULE') keepManual.push(so);
    else release.push(so);
  }
  return { release, keepContacted, keepManual };
}

/** The newest board-made deliveryState change per SO, from audit rows sorted
 *  newest first: { so_doc_no, field_changes }. */
export function lastManualMoves(auditRowsNewestFirst) {
  const out = new Map();
  for (const row of auditRowsNewestFirst) {
    if (out.has(row.so_doc_no)) continue;
    const changes = Array.isArray(row.field_changes) ? row.field_changes : [];
    const move = changes.find((f) => f && f.field === 'deliveryState');
    if (move) out.set(row.so_doc_no, move.to ?? null);
  }
  return out;
}
