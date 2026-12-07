import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import {
  dosWithConsignmentUnits, loadConsignmentSold, summarizeReceiveLines,
  type ConsignmentSoldRow,
} from '../lib/consignment-sold-trace';

type App = { Bindings: Env; Variables: Variables };
type Ctx = Context<App>;

const uuid = z.string().uuid();

/** List filters, applied after the trace (the trace itself is one company-wide read). */
export function filterSoldRows(
  rows: ConsignmentSoldRow[],
  f: { supplierId: string | null; status: string | null; from: string | null; to: string | null; q: string | null },
): ConsignmentSoldRow[] {
  const q = (f.q ?? '').trim().toLowerCase();
  const status = (f.status ?? '').trim().toUpperCase();
  return rows.filter((r) => {
    if (f.supplierId && r.supplierId !== f.supplierId) return false;
    if (status && status !== 'ALL' && r.status !== status) return false;
    if (!status && r.status === 'RETURNED') return false;
    if (f.from && (!r.shippedAt || r.shippedAt < f.from)) return false;
    if (f.to && (!r.shippedAt || r.shippedAt > f.to)) return false;
    if (q) {
      const hay = [r.itemCode, r.doNumber, r.soDocNo, r.customerName, r.receiveNumber, r.pcOrderNo, r.supplierName, r.supplierInvoiceNo]
        .map((x) => (x ?? '').toLowerCase()).join(' ');
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const dateParam = (v: string | undefined): string | null => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

export const consignmentSold = new Hono<App>();
consignmentSold.use('*', supabaseAuth);

consignmentSold.get('/', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const res = await loadConsignmentSold(c.get('supabase'), co.companyId);
  if (!res.ok) return c.json({ error: 'load_failed', message: `Could not read ${res.reason}. Nothing was changed; please reload.` }, 500);
  const all = res.rows;
  const rows = filterSoldRows(all, {
    supplierId: c.req.query('supplierId') ?? null,
    status: c.req.query('status') ?? null,
    from: dateParam(c.req.query('from')),
    to: dateParam(c.req.query('to')),
    q: c.req.query('q') ?? null,
  });
  const count = (s: string) => all.filter((r) => r.status === s).reduce((a, r) => a + r.qtySold, 0);
  const suppliers = [...new Map(all.filter((r) => r.supplierId).map((r) => [r.supplierId!, { id: r.supplierId!, name: r.supplierName ?? r.supplierCode ?? '' }])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  return c.json({ rows, totals: { toBill: count('TO_BILL'), invoiced: count('INVOICED') }, suppliers });
});


/** GET /purchase-consignment-receives/:id/sold — per-line sold / returned / still here, and who it was sold to. */
export const pcReceiveSold = new Hono<App>();
pcReceiveSold.use('*', supabaseAuth);
pcReceiveSold.get('/:id/sold', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = c.req.param('id');
  if (!uuid.safeParse(id).success) return c.json({ error: 'invalid_id' }, 400);
  const res = await loadConsignmentSold(c.get('supabase'), co.companyId);
  if (!res.ok) return c.json({ error: 'load_failed', message: `Could not read ${res.reason}.` }, 500);
  const rcv = res.receives.find((r) => r.id === id);
  if (!rcv) return c.json(NOT_THIS_COMPANY, 404);
  const rows = res.rows.filter((r) => r.receiveId === id);
  return c.json({ lines: summarizeReceiveLines([rcv], rows, res.returnedToSupplierByItem), soldTo: rows });
});

/** GET /purchase-consignment-orders/:id/sold — the same, rolled up to the PC Order lines. */
export const pcOrderSold = new Hono<App>();
pcOrderSold.use('*', supabaseAuth);
pcOrderSold.get('/:id/sold', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = c.req.param('id');
  if (!uuid.safeParse(id).success) return c.json({ error: 'invalid_id' }, 400);
  const sb = c.get('supabase');
  const { data: pco, error } = await scopeToCompanyId(sb.from('purchase_consignment_orders').select('id, pc_number').eq('id', id), co.companyId).maybeSingle();
  if (error) return c.json({ error: 'load_failed', message: error.message }, 500);
  if (!pco) return c.json(NOT_THIS_COMPANY, 404);
  const res = await loadConsignmentSold(sb, co.companyId);
  if (!res.ok) return c.json({ error: 'load_failed', message: `Could not read ${res.reason}.` }, 500);
  const pcNo = (pco as { pc_number: string | null }).pc_number;
  const receives = res.receives.filter((r) => r.pc_order_id === id || (pcNo && r.pc_order_no === pcNo));
  const rcvIds = new Set(receives.map((r) => r.id));
  const rows = res.rows.filter((r) => (r.receiveId && rcvIds.has(r.receiveId)) || (!r.receiveId && pcNo && r.pcOrderNo === pcNo));
  const lines = summarizeReceiveLines(receives.filter((r) => (r.status ?? '').toUpperCase() !== 'CANCELLED'), rows, res.returnedToSupplierByItem);
  const byOrderLine = new Map<string, { pcOrderItemId: string; itemCode: string; received: number; sold: number; returnedToSupplier: number; withUs: number }>();
  for (const l of lines) {
    const k = l.pcOrderItemId ?? `code:${l.itemCode}`;
    const cur = byOrderLine.get(k) ?? { pcOrderItemId: k, itemCode: l.itemCode, received: 0, sold: 0, returnedToSupplier: 0, withUs: 0 };
    cur.received += l.received; cur.sold += l.sold; cur.returnedToSupplier += l.returnedToSupplier; cur.withUs += l.withUs;
    byOrderLine.set(k, cur);
  }
  return c.json({ lines: [...byOrderLine.values()], soldTo: rows });
});

async function sourceForDos(c: Ctx, doIds: string[]) {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return { status: 409 as const, body: co.refusal };
  const sb = c.get('supabase');
  const hit = await dosWithConsignmentUnits(sb, co.companyId, doIds);
  if (typeof hit === 'string') return { status: 500 as const, body: { error: 'load_failed', message: `Could not read ${hit}.` } };
  if (hit.size === 0) return { status: 200 as const, body: { lines: [] } };
  const res = await loadConsignmentSold(sb, co.companyId);
  if (!res.ok) return { status: 500 as const, body: { error: 'load_failed', message: `Could not read ${res.reason}.` } };
  const lines = res.rows.filter((r) => hit.has(r.deliveryOrderId)).map((r) => ({
    deliveryOrderId: r.deliveryOrderId, doNumber: r.doNumber, itemCode: r.itemCode, variantKey: r.variantKey,
    qtyShipped: r.qtyShipped, qtyReturned: r.qtyReturned, qtySold: r.qtySold,
    supplierName: r.supplierName ?? r.supplierCode, receiveId: r.receiveId, receiveNumber: r.receiveNumber,
    pcOrderId: r.pcOrderId, pcOrderNo: r.pcOrderNo, status: r.status,
  }));
  return { status: 200 as const, body: { lines } };
}

/** GET /delivery-orders-mfg/:id/consignment-source — which lines of this DO shipped consignment stock. */
export const doConsignmentSource = new Hono<App>();
doConsignmentSource.use('*', supabaseAuth);
doConsignmentSource.get('/:id/consignment-source', async (c) => {
  const id = c.req.param('id');
  if (!uuid.safeParse(id).success) return c.json({ lines: [] });
  const out = await sourceForDos(c, [id]);
  return c.json(out.body, out.status);
});

/** GET /mfg-sales-orders/:docNo/consignment-source — the same for every DO of one Sales Order. */
export const soConsignmentSource = new Hono<App>();
soConsignmentSource.use('*', supabaseAuth);
soConsignmentSource.get('/:docNo/consignment-source', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const docNo = c.req.param('docNo');
  const { data, error } = await scopeToCompanyId(c.get('supabase').from('delivery_orders').select('id').eq('so_doc_no', docNo), co.companyId);
  if (error) return c.json({ error: 'load_failed', message: error.message }, 500);
  const out = await sourceForDos(c, ((data as Array<{ id: string }> | null) ?? []).map((d) => d.id));
  return c.json(out.body, out.status);
});
