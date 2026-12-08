import { stockBucketKeyResolver } from './stock-bucket-key';
import { toMyrSen } from './fx';
import { repriceLotsAndRestamp, type RepriceLot } from './lot-reprice';

export type PcReceiveCostLine = {
  item_code: string;
  item_group: string | null;
  variants: Record<string, unknown> | null;
  unit_price_sen: number | null;
  qty_accepted: number | null;
};

export type ConsignmentPiCostLine = {
  purchase_invoice_id: string;
  item_code: string;
  item_group: string | null;
  variants: Record<string, unknown> | null;
  qty: number | null;
  unit_price_sen: number | null;
  notes: string | null;
};

export type ConsignmentPiHead = { id: string; status: string | null; exchange_rate: string | number | null };

/**
 * PURE. The unit cost (MYR sen) each PC Receive bucket (`item::variant`)
 * carries: the average price of the posted Purchase Invoices its sold units
 * were converted into, else the received price (owner 2026-12-07: "cost from
 * the PC Receive, then the PI price"). A Draft or Cancelled invoice does not
 * count. An invoice that bills several PC Receives only prices this one on
 * lines whose note names it. `null` = leave the lot as it is.
 */
export function consignmentLotCosts(
  receiveNumber: string,
  receiveLines: readonly PcReceiveCostLine[],
  piHeads: readonly ConsignmentPiHead[],
  piLines: readonly ConsignmentPiCostLine[],
  receivesBilledByPi: ReadonlyMap<string, number>,
  keyOf: (line: { item_code: string; item_group: string | null; variants: Record<string, unknown> | null }) => string,
): Map<string, number | null> {
  const rateByPi = new Map<string, string | number | null>();
  for (const h of piHeads) {
    const st = (h.status ?? '').toUpperCase();
    if (st === 'DRAFT' || st === 'CANCELLED') continue;
    rateByPi.set(h.id, h.exchange_rate ?? 1);
  }
  const pi = new Map<string, { qty: number; amt: number }>();
  for (const l of piLines) {
    if (!rateByPi.has(l.purchase_invoice_id)) continue;
    if ((receivesBilledByPi.get(l.purchase_invoice_id) ?? 0) > 1 && !(l.notes ?? '').includes(receiveNumber)) continue;
    const q = Number(l.qty ?? 0);
    if (q <= 0) continue;
    const k = `${l.item_code}::${keyOf(l)}`;
    const a = pi.get(k) ?? { qty: 0, amt: 0 };
    a.qty += q;
    a.amt += q * toMyrSen(Number(l.unit_price_sen ?? 0), rateByPi.get(l.purchase_invoice_id) ?? 1);
    pi.set(k, a);
  }
  const rcv = new Map<string, { qty: number; amt: number }>();
  for (const l of receiveLines) {
    const price = Number(l.unit_price_sen ?? 0);
    if (price <= 0) continue;
    const q = Math.max(1, Number(l.qty_accepted ?? 0));
    const k = `${l.item_code}::${keyOf(l)}`;
    const a = rcv.get(k) ?? { qty: 0, amt: 0 };
    a.qty += q;
    a.amt += q * price;
    rcv.set(k, a);
  }
  const out = new Map<string, number | null>();
  for (const k of new Set([...pi.keys(), ...rcv.keys()])) {
    const p = pi.get(k);
    const r = rcv.get(k);
    if (p && p.qty > 0 && p.amt > 0) out.set(k, Math.round(p.amt / p.qty));
    else if (r && r.qty > 0) out.set(k, Math.round(r.amt / r.qty));
    else out.set(k, null);
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase client without generated types; project-wide pattern
type RestampSi = (sb: any, doId: string) => Promise<void>;

export type PcReceiveRecostPlan = { lots: RepriceLot[]; costOf: (lot: RepriceLot) => number | null };

/**
 * Reads what `recostFromPcReceive` would set: the lots one PC Receive opened
 * and the unit cost each should carry. `null` when a read failed (logged) or
 * the receive has no lots. Writes nothing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase client without generated types; project-wide pattern
export async function planPcReceiveRecost(sb: any, pcReceiveId: string): Promise<PcReceiveRecostPlan | null> {
  const { data: head, error: hErr } = await sb.from('purchase_consignment_receives')
    .select('id, receive_number, company_id, warehouse_id').eq('id', pcReceiveId).maybeSingle();
  if (hErr || !head) return null;
  const { data: lines, error: lErr } = await sb.from('purchase_consignment_receive_items')
    .select('item_code, item_group, variants, unit_price_sen, qty_accepted').eq('pc_receive_id', pcReceiveId);
  if (lErr) {
    // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
    console.error('[planPcReceiveRecost] receive lines read failed — lot costs left unchanged:', pcReceiveId, lErr.message);
    return null;
  }
  const { data: bills, error: bErr } = await sb.from('consignment_supplier_billings')
    .select('purchase_invoice_id').eq('pc_receive_id', pcReceiveId).not('purchase_invoice_id', 'is', null);
  if (bErr) {
    // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
    console.error('[planPcReceiveRecost] billing read failed — lot costs left unchanged:', pcReceiveId, bErr.message);
    return null;
  }
  const piIds = [...new Set(((bills ?? []) as Array<{ purchase_invoice_id: string }>).map((b) => b.purchase_invoice_id))];
  let piHeads: ConsignmentPiHead[] = [];
  let piLines: ConsignmentPiCostLine[] = [];
  const receivesBilledByPi = new Map<string, number>();
  if (piIds.length > 0) {
    const [hRes, iRes, rRes] = await Promise.all([
      sb.from('purchase_invoices').select('id, status, exchange_rate').in('id', piIds),
      sb.from('purchase_invoice_items').select('purchase_invoice_id, item_code, item_group, variants, qty, unit_price_sen, notes').in('purchase_invoice_id', piIds),
      sb.from('consignment_supplier_billings').select('purchase_invoice_id, pc_receive_id').in('purchase_invoice_id', piIds),
    ]);
    const err = hRes.error ?? iRes.error ?? rRes.error;
    if (err) {
      // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
      console.error('[planPcReceiveRecost] invoice read failed — lot costs left unchanged:', pcReceiveId, err.message);
      return null;
    }
    piHeads = (hRes.data ?? []) as ConsignmentPiHead[];
    piLines = (iRes.data ?? []) as ConsignmentPiCostLine[];
    const seen = new Map<string, Set<string>>();
    for (const r of (rRes.data ?? []) as Array<{ purchase_invoice_id: string; pc_receive_id: string | null }>) {
      const s = seen.get(r.purchase_invoice_id) ?? new Set<string>();
      s.add(r.pc_receive_id ?? '');
      seen.set(r.purchase_invoice_id, s);
    }
    for (const [k, s] of seen) receivesBilledByPi.set(k, s.size);
  }
  const h = head as { receive_number: string; company_id: number | null; warehouse_id: string | null };
  const rLines = (lines ?? []) as PcReceiveCostLine[];
  const resolveKey = await stockBucketKeyResolver(sb, h.company_id ?? null,
    [...rLines, ...piLines].map((l) => ({ item_code: l.item_code, item_group: l.item_group, variants: l.variants, warehouse_id: h.warehouse_id })));
  const costs = consignmentLotCosts(h.receive_number, rLines, piHeads, piLines, receivesBilledByPi,
    (l) => resolveKey({ item_code: l.item_code, item_group: l.item_group, variants: l.variants, warehouse_id: h.warehouse_id }));

  const { data: lots, error: lotErr } = await sb.from('inventory_lots')
    .select('id, item_code, variant_key, batch_no, qty_received, movement_id, unit_cost_sen')
    .eq('source_doc_type', 'PC_RECEIVE').eq('source_doc_id', pcReceiveId);
  if (lotErr || !lots || lots.length === 0) return null;
  const byItem = new Map<string, number | null>();
  for (const [k, v] of costs) {
    const code = k.split('::')[0]!;
    byItem.set(code, byItem.has(code) ? null : v);
  }
  return {
    lots: lots as RepriceLot[],
    costOf: (lot) => {
      const exact = costs.get(`${lot.item_code}::${lot.variant_key ?? ''}`);
      return exact !== undefined ? exact : (byItem.get(lot.item_code) ?? null);
    },
  };
}

/**
 * Re-prices the lots one PC Receive opened (and the lots a Stock Transfer
 * moved them into) from its posted consignment Purchase Invoices, then
 * restamps every shipped Delivery Order and Sales Invoice that consumed them.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase client without generated types; project-wide pattern
export async function recostFromPcReceive(sb: any, pcReceiveId: string, restampSi: RestampSi): Promise<void> {
  try {
    const plan = await planPcReceiveRecost(sb, pcReceiveId);
    if (!plan) return;
    await repriceLotsAndRestamp(sb, plan.lots, plan.costOf, 'recostFromPcReceive', true, restampSi);
  } catch (e) {
    // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
    console.error('[recostFromPcReceive] failed:', pcReceiveId, e);
  }
}

/** Every PC Receive a Purchase Invoice bills (supplier consignment sold), re-priced. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Supabase client without generated types; project-wide pattern
export async function recostConsignmentForPi(sb: any, piId: string, restampSi: RestampSi): Promise<void> {
  const { data, error } = await sb.from('consignment_supplier_billings')
    .select('pc_receive_id').eq('purchase_invoice_id', piId);
  if (error) {
    // eslint-disable-next-line no-console -- server log: the cost rewrite stopped here
    console.error('[recostConsignmentForPi] billing read failed — consignment lot costs left unchanged:', piId, error.message);
    return;
  }
  const ids = [...new Set(((data ?? []) as Array<{ pc_receive_id: string | null }>).map((r) => r.pc_receive_id).filter((x): x is string => !!x))];
  for (const id of ids) await recostFromPcReceive(sb, id, restampSi);
}
