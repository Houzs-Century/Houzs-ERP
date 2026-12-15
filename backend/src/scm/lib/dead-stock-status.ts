export type DsStatus = 'FREE' | 'MATCHED' | 'SHIPPED' | 'VOID';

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
