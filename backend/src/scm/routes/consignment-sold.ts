import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { assertAuditWritable, auditUnavailableBody, recordEntityAudit } from '../lib/entity-audit';
import {
  dosWithConsignmentUnits, loadConsignmentSold, summarizeReceiveLines, SUPPLIER_BILLING_TABLE,
  type ConsignmentSoldRow,
} from '../lib/consignment-sold-trace';

type App = { Bindings: Env; Variables: Variables };
type Ctx = Context<App>;

const uuid = z.string().uuid();
const keysSchema = z.array(z.string().min(3).max(400)).min(1).max(500);
const invoiceSchema = z.object({ keys: keysSchema, supplierInvoiceNo: z.string().trim().min(1).max(80) });
const clearSchema = z.object({ keys: keysSchema });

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

async function readBody(c: Ctx): Promise<unknown> {
  try { return await c.req.json(); } catch { return null; }
}

const actorOf = (c: Ctx) => c.get('houzsUser') ?? null;

export const consignmentSold = new Hono<App>();

consignmentSold.get('/', supabaseAuth, async (c) => {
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

async function writeMarks(c: Ctx, mode: 'invoice' | 'clear') {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const parsed = (mode === 'invoice' ? invoiceSchema : clearSchema).safeParse(await readBody(c));
  if (!parsed.success) {
    return c.json({ error: 'invalid_body', message: mode === 'invoice' ? 'Pick at least one row and type the supplier invoice number.' : 'Pick at least one row.' }, 400);
  }
  const keys = [...new Set(parsed.data.keys)];
  const sb = c.get('supabase');
  const res = await loadConsignmentSold(sb, co.companyId);
  if (!res.ok) return c.json({ error: 'load_failed', message: `Could not read ${res.reason}. Nothing was changed; please try again.` }, 500);
  const byKey = new Map(res.rows.map((r) => [r.key, r]));
  const want = mode === 'invoice' ? 'TO_BILL' : 'INVOICED';
  const picked: ConsignmentSoldRow[] = [];
  for (const k of keys) {
    const r = byKey.get(k);
    if (!r) return c.json({ ...NOT_THIS_COMPANY, message: 'A picked row is no longer a consignment sale in this company. Reload the list.' }, 404);
    if (r.status !== want) {
      return c.json({ error: 'status_changed', message: `${r.doNumber ?? 'A row'} / ${r.itemCode} is "${r.status === 'INVOICED' ? 'Supplier invoiced' : r.status === 'RETURNED' ? 'Returned' : 'To bill'}" now. Reload the list.` }, 409);
    }
    picked.push(r);
  }

  const pf = await assertAuditWritable(sb, { entityType: 'PC_RECEIVE', entityId: picked[0]!.receiveId ?? 'consignment-sold', action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  if (mode === 'invoice') {
    const user = c.get('user') as { id?: string } | undefined;
    const by = user?.id && uuid.safeParse(user.id).success ? user.id : null;
    const invoiceNo = (parsed.data as z.infer<typeof invoiceSchema>).supplierInvoiceNo;
    const { error } = await sb.from(SUPPLIER_BILLING_TABLE).insert(picked.map((r) => ({
      company_id: co.companyId, row_key: r.key, delivery_order_id: r.deliveryOrderId, item_code: r.itemCode,
      variant_key: r.variantKey, pc_receive_id: r.receiveId, qty: r.qtySold, supplier_invoice_no: invoiceNo, invoiced_by: by,
    })));
    if (error) {
      const dup = error.code === '23505';
      return c.json({ error: dup ? 'status_changed' : 'save_failed', message: dup ? 'Someone marked one of these rows a moment ago. Reload the list.' : `Could not save: ${error.message}` }, dup ? 409 : 500);
    }
  } else {
    const { error } = await scopeToCompanyId(sb.from(SUPPLIER_BILLING_TABLE).delete(), co.companyId).in('row_key', picked.map((r) => r.key));
    if (error) return c.json({ error: 'save_failed', message: `Could not clear: ${error.message}` }, 500);
  }

  const invoiceNo = mode === 'invoice' ? (parsed.data as z.infer<typeof invoiceSchema>).supplierInvoiceNo : null;
  const byReceive = new Map<string, ConsignmentSoldRow[]>();
  for (const r of picked) {
    const k = r.receiveId ?? '';
    byReceive.set(k, [...(byReceive.get(k) ?? []), r]);
  }
  for (const [receiveId, list] of byReceive) {
    if (!receiveId) continue;
    const what = list.map((r) => `${r.doNumber ?? r.deliveryOrderId} ${r.itemCode} x${r.qtySold}`).join('; ');
    await recordEntityAudit(sb, {
      entityType: 'PC_RECEIVE', entityId: receiveId, entityDocNo: list[0]!.receiveNumber, action: 'UPDATE',
      actor: actorOf(c), companyId: co.companyId, source: 'consignment-sold',
      note: invoiceNo ? `Supplier invoice ${invoiceNo} recorded for sold units: ${what}` : `Supplier invoice cleared for sold units: ${what}`,
      fieldChanges: [{ field: 'supplier_invoice_no', from: invoiceNo ? null : list[0]!.supplierInvoiceNo, to: invoiceNo }],
    });
  }
  return c.json({ ok: true, count: picked.length });
}

consignmentSold.post('/invoice', supabaseAuth, (c) => writeMarks(c, 'invoice'));
consignmentSold.post('/invoice/clear', supabaseAuth, (c) => writeMarks(c, 'clear'));

/** GET /purchase-consignment-receives/:id/sold — per-line sold / returned / still here, and who it was sold to. */
export const pcReceiveSold = new Hono<App>();
pcReceiveSold.get('/:id/sold', supabaseAuth, async (c) => {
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
pcOrderSold.get('/:id/sold', supabaseAuth, async (c) => {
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
doConsignmentSource.get('/:id/consignment-source', supabaseAuth, async (c) => {
  const id = c.req.param('id');
  if (!uuid.safeParse(id).success) return c.json({ lines: [] });
  const out = await sourceForDos(c, [id]);
  return c.json(out.body, out.status);
});

/** GET /mfg-sales-orders/:docNo/consignment-source — the same for every DO of one Sales Order. */
export const soConsignmentSource = new Hono<App>();
soConsignmentSource.get('/:docNo/consignment-source', supabaseAuth, async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const docNo = c.req.param('docNo');
  const { data, error } = await scopeToCompanyId(c.get('supabase').from('delivery_orders').select('id').eq('so_doc_no', docNo), co.companyId);
  if (error) return c.json({ error: 'load_failed', message: error.message }, 500);
  const out = await sourceForDos(c, ((data as Array<{ id: string }> | null) ?? []).map((d) => d.id));
  return c.json(out.body, out.status);
});
