// The database half of shared/amendment-date-pair.ts: find the sibling half a
// both-dates amendment must wait for, and void a recorded approval whose
// sibling closed without being approved.

import type { Context } from 'hono';
import { scopeToCompany } from './companyScope';
import { canonicaliseSoHeaderChanges } from '../shared/so-processing-date';
import {
  complementaryDateKey, pickDatePairSibling, sameSubmission, DATE_OF_LANE, DESK_OF_LANE, type DatePairCandidate,
} from '../shared/amendment-date-pair';

type PairRow = DatePairCandidate & {
  amendment_no?: string | null;
  version: number;
  pair_approved_by?: string | null;
  pair_approved_at?: string | null;
};

const canonical = <T extends DatePairCandidate>(r: T): T => ({
  ...r, header_changes: canonicaliseSoHeaderChanges(r.header_changes ?? null) ?? {},
});

/** The open sibling `self` must be approved together with, null when it stands
 *  alone, or 'unreadable' when a read failed (the caller refuses rather than
 *  applying one half on a guess). The returned row's header_changes are
 *  canonical. */
export async function loadDatePairSibling<T extends PairRow>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM client is untyped across the amendment routes.
  sb: any, c: Context<any>, self: PairRow, cols: string,
): Promise<T | null | 'unreadable'> {
  const want = complementaryDateKey(self.lane, canonicaliseSoHeaderChanges(self.header_changes ?? null));
  if (!want) return null;
  const { data: rows, error } = await scopeToCompany(
    sb.from('so_amendments').select(cols)
      .eq('so_doc_no', self.so_doc_no).eq('lane', want.siblingLane).eq('status', 'REQUESTED'),
    c,
  );
  if (error) return 'unreadable';
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const { data: so, error: soErr } = await scopeToCompany(
    sb.from('mfg_sales_orders').select('processing_date, customer_delivery_date').eq('doc_no', self.so_doc_no),
    c,
  ).maybeSingle();
  if (soErr) return 'unreadable';
  const cur = (so ?? {}) as { processing_date?: unknown; customer_delivery_date?: unknown };
  return pickDatePairSibling(canonical(self), (rows as T[]).map(canonical), {
    processingDate: cur.processing_date ?? null, deliveryDate: cur.customer_delivery_date ?? null,
  });
}

/** What the UI says about a half waiting on its sibling. */
export function waitingForText(siblingLane: 'LINES' | 'DELIVERY'): string {
  return `Approved - waiting for ${DESK_OF_LANE[siblingLane]} to approve the ${DATE_OF_LANE[siblingLane]}`;
}

/** `closed` (just rejected or withdrawn) was the sibling of a half whose
 *  approval is recorded but not applied. Applying that half alone would leave
 *  the order with one date, so its approval is voided: the row closes as
 *  REJECTED with a reason telling the requester to re-request both dates.
 *  Returns the voided row, or null when there was none. */
export async function voidHeldDatePairSibling(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM client is untyped across the amendment routes.
  sb: any, c: Context<any>, closed: PairRow, how: 'rejected' | 'withdrawn', actorStaffId: string,
): Promise<{ id: string; amendment_no: string | null; reason: string } | null> {
  const want = complementaryDateKey(closed.lane, canonicaliseSoHeaderChanges(closed.header_changes ?? null));
  if (!want) return null;
  const { data: rows, error } = await scopeToCompany(
    sb.from('so_amendments')
      .select('id, so_doc_no, amendment_no, lane, status, version, requested_by, reason, created_at, header_changes, pair_approved_by, pair_approved_at')
      .eq('so_doc_no', closed.so_doc_no).eq('lane', want.siblingLane).eq('status', 'REQUESTED')
      .not('pair_approved_at', 'is', null),
    c,
  );
  if (error) throw new Error(`date-pair sibling read failed: ${error.message}`);
  const held = (rows as PairRow[] | null ?? []).map(canonical).find((r) =>
    complementaryDateKey(r.lane, r.header_changes)?.siblingLane === closed.lane
    && sameSubmission(r, closed));
  if (!held) return null;
  const closedDate = DATE_OF_LANE[closed.lane as 'LINES' | 'DELIVERY'];
  const reason = `Voided: ${closed.amendment_no ?? 'the other half'} (the ${closedDate}) was ${how}, and this half `
    + 'alone would leave the order with only one date. Nothing was applied. Re-request both dates together.';
  const now = new Date().toISOString();
  const { data: voided, error: updErr } = await sb.from('so_amendments').update({
    status: 'REJECTED',
    version: held.version + 1,
    resolution: 'REJECTED',
    rejection_reason: reason,
    rejected_by: actorStaffId,
    rejected_at: now,
    updated_at: now,
  }).eq('id', held.id).eq('status', 'REQUESTED').eq('version', held.version)
    .select('id, amendment_no').maybeSingle();
  if (updErr) throw new Error(`date-pair void failed: ${updErr.message}`);
  if (!voided) throw new Error('date-pair void lost a race: the waiting half changed; reload and try again.');
  return { id: held.id, amendment_no: held.amendment_no ?? null, reason };
}
