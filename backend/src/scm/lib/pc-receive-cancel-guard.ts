import { readCompanyLotConsumptions } from './company-lot-consumptions';
import { scopeToCompanyId } from './companyScope';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- supabase query builder chained loosely; rows are cast where read
type Sb = { from: (t: string) => any };

export type PcReceiveCancelRefusal = { error: string; message: string };

/** The reason a PC Receive cancel must carry; null when blank. Same body key as the PC Order cancel. */
export function pcReceiveCancelReason(body: { cancel_reason?: unknown; reason?: unknown } | null): string | null {
  const r = String(body?.cancel_reason ?? body?.reason ?? '').trim();
  return r ? r : null;
}

const checkFailed = (what: string, reason: string): PcReceiveCancelRefusal => ({
  error: 'cancel_check_failed',
  message: `Could not check ${what}, so the PC Receive was not cancelled. Try again. (${reason})`,
});

/**
 * Refuse cancelling a PC Receive once any of its units were billed on a live
 * Purchase Invoice or sold on a live Delivery Order: cancelling would reverse
 * stock a customer already has and leave a supplier invoice with no receipt.
 * A failed read refuses too.
 */
export async function pcReceiveCancelBlocker(sb: Sb, receiveId: string, companyId: number): Promise<PcReceiveCancelRefusal | null> {
  const marks = await scopeToCompanyId(sb.from('consignment_supplier_billings')
    .select('purchase_invoice_id, supplier_invoice_no, qty'), companyId).eq('pc_receive_id', receiveId);
  if (marks.error) return checkFailed('whether its units were billed', marks.error.message);
  const markRows = (marks.data ?? []) as Array<{ purchase_invoice_id: string | null; supplier_invoice_no: string | null; qty: number | null }>;
  if (markRows.length > 0) {
    const piIds = [...new Set(markRows.map((m) => m.purchase_invoice_id).filter((x): x is string => !!x))];
    const piNo = new Map<string, string>();
    const cancelledPi = new Set<string>();
    if (piIds.length > 0) {
      const pis = await scopeToCompanyId(sb.from('purchase_invoices').select('id, invoice_number, status'), companyId).in('id', piIds);
      if (pis.error) return checkFailed('the purchase invoices of its units', pis.error.message);
      for (const p of (pis.data ?? []) as Array<{ id: string; invoice_number: string | null; status: string | null }>) {
        piNo.set(p.id, p.invoice_number ?? p.id);
        if (String(p.status ?? '').toUpperCase() === 'CANCELLED') cancelledPi.add(p.id);
      }
    }
    const live = markRows.filter((m) => !m.purchase_invoice_id || !cancelledPi.has(m.purchase_invoice_id));
    if (live.length > 0) {
      const names = [...new Set(live.map((m) => (m.purchase_invoice_id ? piNo.get(m.purchase_invoice_id) : null) ?? m.supplier_invoice_no ?? 'a purchase invoice'))].sort();
      const qty = live.reduce((s, m) => s + Number(m.qty ?? 0), 0);
      return {
        error: 'pc_receive_billed',
        message: `${qty} unit(s) of this PC Receive are billed on ${names.join(', ')}. Cancel that purchase invoice first.`,
      };
    }
  }

  const lots = await scopeToCompanyId(sb.from('inventory_lots').select('id'), companyId).eq('source_doc_id', receiveId);
  if (lots.error) return checkFailed('whether its units were sold', lots.error.message);
  const lotIds = ((lots.data ?? []) as Array<{ id: string }>).map((l) => l.id);
  if (lotIds.length === 0) return null;
  let drawn: Array<{ lot_id: string; source_doc_id: string | null; qty_consumed: number | null }>;
  try {
    drawn = await readCompanyLotConsumptions(sb, companyId, 'lot_id, source_doc_id, qty_consumed', 'lot_id', lotIds,
      (q) => q.eq('source_doc_type', 'DO'));
  } catch (e) {
    return checkFailed('whether its units were sold', e instanceof Error ? e.message : String(e));
  }
  const consRows = drawn.filter((r) => r.source_doc_id && Number(r.qty_consumed ?? 0) > 0);
  if (consRows.length === 0) return null;
  const doIds = [...new Set(consRows.map((r) => r.source_doc_id as string))];
  const dos = await scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status'), companyId).in('id', doIds);
  if (dos.error) return checkFailed('the delivery orders of its units', dos.error.message);
  const liveDo = new Map<string, string>();
  for (const d of (dos.data ?? []) as Array<{ id: string; do_number: string | null; status: string | null }>) {
    if (String(d.status ?? '').toUpperCase() !== 'CANCELLED') liveDo.set(d.id, d.do_number ?? d.id);
  }
  const sold = consRows.filter((r) => liveDo.has(r.source_doc_id as string));
  if (sold.length === 0) return null;
  const qty = sold.reduce((s, r) => s + Number(r.qty_consumed ?? 0), 0);
  const names = [...new Set(sold.map((r) => liveDo.get(r.source_doc_id as string)!))].sort();
  return {
    error: 'pc_receive_sold',
    message: `${qty} unit(s) of this PC Receive were sold on ${names.join(', ')}. A sold receipt cannot be cancelled.`,
  };
}
