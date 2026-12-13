import type { SupabaseClient } from '@supabase/supabase-js';
import { chunkIn } from './paginate-all';

type Sb = SupabaseClient<any, any, any>;

export type SiReturnCreditHold =
  | { ok: true; hold: null }
  | { ok: true; hold: { error: 'si_has_return_credit_note'; message: string; noteNumbers: string[] } }
  | { ok: false; reason: string };

/**
 * A Sales Invoice cannot be voided while a live credit note raised from a
 * Delivery Return is booked against it, on the note's header or as a knock-off.
 * The void drops the knock-off and reverses the invoice, so the note would stand
 * alone as a customer balance the customer was never owed. Deposit close-out
 * notes (no delivery_return_id) are released by the void itself and do not hold.
 */
export async function siReturnCreditHold(sb: Sb, companyId: number, siId: string): Promise<SiReturnCreditHold> {
  const { data: byHeader, error: hErr } = await sb.from('acc_credit_notes')
    .select('id').eq('company_id', companyId).eq('sales_invoice_id', siId);
  if (hErr) return { ok: false, reason: `acc_credit_notes: ${hErr.message}` };
  const { data: allocs, error: aErr } = await sb.from('acc_credit_note_allocations')
    .select('note_id').eq('company_id', companyId).eq('sales_invoice_id', siId);
  if (aErr) return { ok: false, reason: `acc_credit_note_allocations: ${aErr.message}` };
  const noteIds = [...new Set([
    ...((byHeader ?? []) as Array<{ id: string }>).map((r) => String(r.id)),
    ...((allocs ?? []) as Array<{ note_id: string | null }>).map((r) => r.note_id).filter((x): x is string => !!x).map(String),
  ])];
  const notes = await chunkIn<{ note_number: string | null; status: string | null; delivery_return_id: string | null }>(noteIds, (batch, from, to) =>
    sb.from('acc_credit_notes').select('note_number, status, delivery_return_id').eq('company_id', companyId).in('id', batch).range(from, to));
  if (notes.error) return { ok: false, reason: `acc_credit_notes: ${notes.error.message}` };
  const holding = notes.data
    .filter((n) => n.delivery_return_id && String(n.status ?? '').toUpperCase() !== 'CANCELLED')
    .map((n) => n.note_number ?? '(no number)')
    .sort();
  if (holding.length === 0) return { ok: true, hold: null };
  return {
    ok: true,
    hold: {
      error: 'si_has_return_credit_note',
      message: `This invoice has return credit note ${holding.join(', ')} booked against it. Cancel the credit note first, then cancel the invoice.`,
      noteNumbers: holding,
    },
  };
}
