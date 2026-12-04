// A both-dates SO amendment that cannot be applied one half at a time.
//
// Owner 2026-12-04, HC-SO-012127 A10 / A11: a request that sets BOTH the
// Processing Date and the Delivery Date is split into a Purchaser (LINES) half
// and a Logistic (DELIVERY) half. On an order with no dates yet, each half
// applied alone would leave the order with ONE date, so the approve-time pair
// re-check refused both and neither could ever be approved. 「应该是两个人都
// approve啊？不是顺着approve？」: both desks approve, in any order. The first
// approval is RECORDED on its row (pair_approved_by / pair_approved_at, still
// REQUESTED) and nothing is applied; the second applies both halves together.
//
// A split whose halves can each stand alone keeps its independent lifecycle:
// this module answers "must these two wait for each other" and nothing else.

import { soDatePairRefusal, soDateDay } from './so-processing-date';

export type DatePairCandidate = {
  id: string;
  so_doc_no: string;
  lane?: string | null;
  status: string;
  requested_by?: string | null;
  reason?: string | null;
  created_at?: string | null;
  header_changes?: Record<string, unknown> | null;
  pair_approved_at?: string | null;
};

const SAME_SUBMISSION_MS = 5000;
const has = (h: Record<string, unknown> | null | undefined, k: string): boolean =>
  !!h && Object.prototype.hasOwnProperty.call(h, k);

/** The other desk's date key this half needs beside it, or null when the half
 *  is not one side of a date pair. */
export function complementaryDateKey(
  lane: string | null | undefined,
  header: Record<string, unknown> | null | undefined,
): { siblingLane: 'LINES' | 'DELIVERY'; siblingKey: 'processingDate' | 'customerDeliveryDate' } | null {
  if (lane === 'LINES' && has(header, 'processingDate') && !has(header, 'customerDeliveryDate')) {
    return { siblingLane: 'DELIVERY', siblingKey: 'customerDeliveryDate' };
  }
  if (lane === 'DELIVERY' && has(header, 'customerDeliveryDate') && !has(header, 'processingDate')) {
    return { siblingLane: 'LINES', siblingKey: 'processingDate' };
  }
  return null;
}

/** Two halves of ONE submission: same order, requester and reason, written
 *  within 5 s — the same test the product-change record uses
 *  (amendmentSubmissionKey). An unknown requester never pairs. */
export function sameSubmission(a: DatePairCandidate, b: DatePairCandidate): boolean {
  if (a.id === b.id || a.so_doc_no !== b.so_doc_no) return false;
  if (!a.requested_by || a.requested_by !== b.requested_by) return false;
  if ((a.reason ?? '') !== (b.reason ?? '')) return false;
  const ta = new Date(a.created_at ?? '').getTime();
  const tb = new Date(b.created_at ?? '').getTime();
  return Number.isFinite(ta) && Number.isFinite(tb) && Math.abs(ta - tb) <= SAME_SUBMISSION_MS;
}

/** Would EITHER half, applied alone to the order's current dates, be refused by
 *  the approve-time pair check (one date left) or order check (Processing after
 *  Delivery)? When neither would, the halves stand alone. */
export function datePairNeedsBothDesks(
  procHeader: Record<string, unknown>,
  delivHeader: Record<string, unknown>,
  current: { processingDate: unknown; deliveryDate: unknown },
): boolean {
  if (!has(procHeader, 'processingDate') || !has(delivHeader, 'customerDeliveryDate')) return false;
  const curProc = soDateDay(current.processingDate);
  const curDeliv = soDateDay(current.deliveryDate);
  const refusedAlone = (nextProc: string, nextDeliv: string): boolean =>
    soDatePairRefusal({ nextProc, nextDeliv, origProc: curProc, origDeliv: curDeliv }) !== null
    || (nextProc !== '' && nextDeliv !== '' && nextProc > nextDeliv);
  return refusedAlone(soDateDay(procHeader['processingDate']), curDeliv)
    || refusedAlone(curProc, soDateDay(delivHeader['customerDeliveryDate']));
}

/** From the order's open amendments, the sibling half this one must wait for,
 *  or null. `current` is the order's stored dates. */
export function pickDatePairSibling<T extends DatePairCandidate>(
  self: DatePairCandidate,
  candidates: T[],
  current: { processingDate: unknown; deliveryDate: unknown },
): T | null {
  const want = complementaryDateKey(self.lane, self.header_changes);
  if (!want) return null;
  const sibling = candidates.find((s) => s.status === 'REQUESTED' && s.lane === want.siblingLane
    && complementaryDateKey(s.lane, s.header_changes)?.siblingLane === self.lane
    && sameSubmission(self, s));
  if (!sibling) return null;
  // Already recorded as waiting for this half: they finish together, whatever
  // has happened to the order's dates since.
  if (sibling.pair_approved_at) return sibling;
  const selfHeader = self.header_changes ?? {};
  const sibHeader = sibling.header_changes ?? {};
  const [procHeader, delivHeader] = self.lane === 'LINES' ? [selfHeader, sibHeader] : [sibHeader, selfHeader];
  return datePairNeedsBothDesks(procHeader, delivHeader, current) ? sibling : null;
}

export const DESK_OF_LANE: Record<'LINES' | 'DELIVERY', string> = { LINES: 'Purchaser', DELIVERY: 'Logistic' };
export const DATE_OF_LANE: Record<'LINES' | 'DELIVERY', string> = { LINES: 'Processing Date', DELIVERY: 'Delivery Date' };
