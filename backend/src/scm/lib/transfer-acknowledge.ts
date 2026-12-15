import {
  hasPositionCapability,
  type PositionCapabilityCaller,
} from '../../services/positionCapabilities';
import { FRESH_READ } from './pgrest-sql';

export const TRANSFER_ACK_CAPABILITY = 'scm.transfer.acknowledge';

export const TRANSFER_ACK_REFUSAL = {
  error: 'capability_required',
  message: 'Acknowledging a stock transfer needs the Acknowledge transfers permission.',
} as const;

/** May this caller confirm that a transfer's goods arrived? Owner 2026-12-14: the Logistic Admin position. */
export function canAcknowledgeTransfer(caller: PositionCapabilityCaller | null | undefined): boolean {
  return hasPositionCapability(caller, TRANSFER_ACK_CAPABILITY);
}

/** A posted transfer created since the acknowledgement step exists, not yet acknowledged. */
export function isAwaitingAcknowledgement(t: {
  status: string | null; ack_required: boolean | null; acknowledged_at: string | null;
}): boolean {
  return t.status === 'POSTED' && t.ack_required === true && !t.acknowledged_at;
}

export const TRANSFER_AWAITING_ACK_SQL = `
SELECT count(*)::int AS n FROM scm.stock_transfers
 WHERE ${FRESH_READ} AND ($1::text IS NULL OR company_id = $1::text::bigint)
   AND ack_required AND acknowledged_at IS NULL AND status = 'POSTED'`;
