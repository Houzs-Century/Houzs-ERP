import { resyncPiAccounting } from '../routes/accounting';
import { resyncLedgerGap, type PiLedgerGap } from './pi-ledger-outcome';

/** Brings a live invoice's ledger entry in line after a change to it. Never throws: the change itself stands. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function ledgerFollowsPi(sb: any, invoiceNumber: string | null | undefined): Promise<PiLedgerGap | undefined> {
  if (!invoiceNumber) return undefined;
  try {
    const r = await resyncPiAccounting(sb, invoiceNumber);
    // eslint-disable-next-line no-console -- the change stands; the answer tells the user
    if (!r.ok) console.error('[pi-accounting] ledger does not follow the change:', invoiceNumber, r.status, r.reason);
    return resyncLedgerGap(r);
  } catch (e) {
    // eslint-disable-next-line no-console -- the change stands; the answer tells the user
    console.error('[pi-accounting] resync failed:', invoiceNumber, e);
    return { posted: false, status: 'resync_failed', reason: e instanceof Error ? e.message : null, stale: true };
  }
}
