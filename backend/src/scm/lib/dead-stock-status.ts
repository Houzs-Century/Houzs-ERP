export type DsStatus = 'FREE' | 'PARTLY_MATCHED' | 'MATCHED' | 'SHIPPED' | 'VOID';

/** PURE. A DS piece's status from its stock (owner 2026-12-15): its transfer
 *  cancelled = VOID; on hand and an order line stands on it or holds it by hand =
 *  MATCHED; on hand otherwise = FREE; gone, last taken out by a DO = SHIPPED;
 *  gone any other way (write-off, stock take short) = VOID. A DO return brings
 *  the piece back under its DS number, so it reads FREE again. */
export function dsStatusOf(x: { voided: boolean; onHand: number; matched: boolean; lastOutDocType: string | null }): { status: DsStatus } {
  if (x.voided) return { status: 'VOID' };
  if (x.onHand > 0) return { status: x.matched ? 'MATCHED' : 'FREE' };
  return { status: String(x.lastOutDocType ?? '').toUpperCase() === 'DO' ? 'SHIPPED' : 'VOID' };
}

/** PURE. A bulk DS number (owner 2026-12-16, option A: one number carrying a qty): orders take part of it.
 *  Some taken = PARTLY_MATCHED, all taken = MATCHED; `freeQty` is what stays dead stock. */
export function dsBulkStatusOf(x: { voided: boolean; onHand: number; matchedQty: number; lastOutDocType: string | null }): { status: DsStatus; freeQty: number } {
  const matched = Math.min(Math.max(0, x.matchedQty), Math.max(0, x.onHand));
  const freeQty = Math.max(0, x.onHand - matched);
  if (x.voided || x.onHand <= 0) return { status: dsStatusOf({ ...x, matched: false }).status, freeQty: 0 };
  return { status: matched === 0 ? 'FREE' : freeQty === 0 ? 'MATCHED' : 'PARTLY_MATCHED', freeQty };
}
