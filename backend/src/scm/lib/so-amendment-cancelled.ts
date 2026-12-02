/** A cancelled Sales Order is final, so an amendment still pending on it can no
 *  longer be approved: applying it would rewrite lines and money on an order
 *  that no longer exists. The approver rejects it instead. */
export const SO_CANCELLED_AMENDMENT_REFUSAL = {
  error: 'so_cancelled',
  message: 'This Sales Order has been cancelled, so the amendment cannot be approved. Reject it instead.',
} as const;

export function soAmendmentRefusedForCancelledSo(soStatus: string | null): boolean {
  return String(soStatus ?? '').trim().toUpperCase() === 'CANCELLED';
}
