/* ----------------------------------------------------------------------------
   amendment-date-pair — what the screens say about a both-dates SO amendment
   (owner 2026-12-04, HC-SO-012127: 「应该是两个人都approve啊？不是顺着approve？」).

   A request setting BOTH the Processing Date and the Delivery Date splits into
   a Purchaser half and a Logistic half. When either half alone would leave the
   order with one date, both desks approve, in any order: the first approval is
   recorded (pair_approved_at, still REQUESTED) and nothing changes on the
   order; the second applies both dates together. The rule lives in the backend
   (shared/amendment-date-pair.ts); this module only words it, once, for the
   desktop job card, the phone, and the queue.
   ---------------------------------------------------------------------------- */

type PairLane = 'LINES' | 'DELIVERY';

const DESK: Record<PairLane, string> = { LINES: 'Purchaser', DELIVERY: 'Logistic' };
const DATE: Record<PairLane, string> = { LINES: 'Processing Date', DELIVERY: 'Delivery Date' };

const otherLane = (lane: string | null | undefined): PairLane | null =>
  lane === 'LINES' ? 'DELIVERY' : lane === 'DELIVERY' ? 'LINES' : null;

/** The status of a half whose approval is recorded and waits on the other desk. */
export function pairWaitingText(heldLane: string | null | undefined): string {
  const other = otherLane(heldLane);
  return other
    ? `Approved - waiting for ${DESK[other]} to approve the ${DATE[other]}`
    : 'Approved - waiting for the other desk';
}

/** True when this row is a recorded half still waiting (not applied yet). */
export const isPairHeld = (a: { status?: string | null; pair_approved_at?: string | null } | null | undefined): boolean =>
  !!a && a.status === 'REQUESTED' && !!a.pair_approved_at;

export type DatePairInfo = {
  siblingId: string;
  siblingAmendmentNo: string | null;
  siblingLane: string;
  siblingApprovedAt: string | null;
  waitingText: string | null;
};

/** The job card's explanation, or null when the amendment is not one half of
 *  a pair that must wait. */
export function datePairPanelText(
  self: { status?: string | null; lane?: string | null; pair_approved_at?: string | null },
  pair: DatePairInfo | null | undefined,
): string | null {
  if (self.status !== 'REQUESTED' || !pair) return null;
  const sibLane = pair.siblingLane === 'LINES' || pair.siblingLane === 'DELIVERY' ? pair.siblingLane : null;
  if (!sibLane) return null;
  const sib = `${pair.siblingAmendmentNo ?? 'the other half'} (${DATE[sibLane]}, ${DESK[sibLane]})`;
  if (self.pair_approved_at) {
    return `${pairWaitingText(self.lane)}. Nothing changes on the order until ${sib} is approved; then both dates apply together.`;
  }
  if (pair.siblingApprovedAt) {
    return `${DESK[sibLane]} has approved ${sib}. Approving this applies both dates to the order together.`;
  }
  return `This is one half of a two-date change. ${sib} must be approved too - in any order. `
    + 'The dates apply to the order only when both are approved.';
}

/** The approve route's answer, as a notice: a recorded half, both halves
 *  applied together, or the ordinary apply. */
export function approveResultNotice(res: unknown, laneRow: boolean): { title: string; body?: string } {
  const r = (res ?? {}) as {
    waitingFor?: { message?: string; amendmentNo?: string | null } | null;
    appliedWith?: { amendmentNo?: string | null } | null;
    poFollowUps?: Array<{ amendmentNo?: string; poNumber?: string }>;
    warnings?: string[];
  };
  if (r.waitingFor) {
    return {
      title: r.waitingFor.message ?? 'Approved - waiting for the other desk',
      body: 'Nothing has changed on the Sales Order yet. Both dates apply together when '
        + `${r.waitingFor.amendmentNo ?? 'the other half'} is approved.`,
    };
  }
  const followUps = r.poFollowUps ?? [];
  const body = [
    r.appliedWith ? `Both dates applied together with ${r.appliedWith.amendmentNo ?? 'the other half'}.` : '',
    followUps.length
      ? `Follow-up PO amendment${followUps.length === 1 ? '' : 's'} raised: ${followUps.map((f) => `${f.amendmentNo ?? ''} (${f.poNumber ?? ''})`).join('; ')} - confirm ${followUps.length === 1 ? 'it' : 'them'} in PO Amendments.`
      : '',
    ...(r.warnings ?? []),
  ].filter(Boolean).join(' ');
  return { title: laneRow ? 'Amendment applied' : 'SO revision approved', ...(body ? { body } : {}) };
}
