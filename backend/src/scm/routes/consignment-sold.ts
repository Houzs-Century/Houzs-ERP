import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { companyDocPrefix, requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { selfScopedSalesBlocked, salesRepDoBlocked } from '../lib/so-self-scope';
import { planConsignmentPi, type ReceiveItemPrice } from '../lib/consignment-pi-convert';
import { mintMonthlyDocNo, insertWithDocNoRetry } from '../lib/doc-no';
import { normalizeCurrency, normalizeExchangeRate, masterRateForCurrency } from '../lib/fx';
import { todayMyt } from '../lib/my-time';
import { rollbackPi } from '../lib/pi-create-refusals';
import { recordPiCreate } from '../lib/pi-audit-trail';
import { syncPcReceiveInvoicedForPi, enqueueConsignmentPiToAutoCount } from './pc-receive-billing';
import { yymmFor } from '../../services/documentRefs';
import { sharedLiveMrp } from '../lib/live-mrp-memo';
import { pcReceiveAssignedSos, type PcReceiveAssignment } from '../lib/source-po-trace';
import { canonicalVariantKey, computeVariantKey, type VariantAttrs } from '../shared';
import {
  dosWithConsignmentUnits, loadConsignmentSold, summarizeReceiveLines, SUPPLIER_BILLING_TABLE,
  type ConsignmentSoldRow,
} from '../lib/consignment-sold-trace';

type App = { Bindings: Env; Variables: Variables };
type Ctx = Context<App>;

const uuid = z.guid();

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
  const toBill = all.reduce((a, r) => a + (r.status === 'RETURNED' ? 0 : r.qtyToBill), 0);
  const invoiced = all.reduce((a, r) => a + (r.status === 'RETURNED' ? 0 : r.qtyBilled), 0);
  const suppliers = [...new Map(all.filter((r) => r.supplierId).map((r) => [r.supplierId!, { id: r.supplierId!, name: r.supplierName ?? r.supplierCode ?? '' }])).values()]
    .sort((a, b) => a.name.localeCompare(b.name));
  return c.json({ rows, totals: { toBill, invoiced }, suppliers });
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
  return c.json({ lines: summarizeReceiveLines([rcv], rows, res.returnedToSupplierByItem, res.billedByReceiveItem), soldTo: rows });
});

type ReceiveLineKey = { id: string; item_code: string; item_group: string | null; variants: VariantAttrs | null };

/** PURE. Put each assignment on the receive line of the same item and variant; a
 *  receive with one line of that item takes it whatever the variant spelling. */
export function assignmentsByReceiveLine(
  lines: readonly ReceiveLineKey[],
  assigned: readonly PcReceiveAssignment[],
): Array<{ receiveItemId: string; soDocNo: string; soItemId: string; qty: number }> {
  const out: Array<{ receiveItemId: string; soDocNo: string; soItemId: string; qty: number }> = [];
  for (const a of assigned) {
    const sameItem = lines.filter((l) => l.item_code === a.itemCode);
    const want = canonicalVariantKey(a.variantKey);
    const hit = sameItem.find((l) => canonicalVariantKey(computeVariantKey(l.item_group, l.variants)) === want)
      ?? (sameItem.length === 1 ? sameItem[0] : undefined);
    if (hit) out.push({ receiveItemId: hit.id, soDocNo: a.soDocNo, soItemId: a.soItemId, qty: a.qty });
  }
  return out;
}

pcReceiveSold.get('/:id/assigned', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = c.req.param('id');
  if (!uuid.safeParse(id).success) return c.json({ error: 'invalid_id' }, 400);
  const sb = c.get('supabase');
  const { data: rcv, error } = await scopeToCompanyId(sb.from('purchase_consignment_receives').select('id, receive_number').eq('id', id), co.companyId).maybeSingle();
  if (error) return c.json({ error: 'load_failed', message: error.message }, 500);
  if (!rcv) return c.json(NOT_THIS_COMPANY, 404);
  const { data: items, error: itemsError } = await scopeToCompanyId(
    sb.from('purchase_consignment_receive_items').select('id, item_code, item_group, variants').eq('pc_receive_id', id), co.companyId);
  if (itemsError) return c.json({ error: 'load_failed', message: itemsError.message }, 500);
  const lines = (items ?? []) as ReceiveLineKey[];
  const receiveNumber = (rcv as { receive_number: string | null }).receive_number;
  if (!receiveNumber || lines.length === 0) return c.json({ assigned: [] });
  let mrp: Awaited<ReturnType<typeof sharedLiveMrp>['result']>;
  try {
    mrp = await sharedLiveMrp(sb, c.env.DB, co.companyId).result;
  } catch (e) {
    return c.json({ error: 'load_failed', message: `Could not work out stock assignment: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
  const assigned = await pcReceiveAssignedSos(sb, co.companyId, mrp, { receiveNumber, itemCodes: [...new Set(lines.map((l) => l.item_code))] });
  return c.json({ assigned: assignmentsByReceiveLine(lines, assigned) });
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
  const lines = summarizeReceiveLines(receives.filter((r) => (r.status ?? '').toUpperCase() !== 'CANCELLED'), rows, res.returnedToSupplierByItem, res.billedByReceiveItem);
  const byOrderLine = new Map<string, { pcOrderItemId: string; itemCode: string; received: number; sold: number; returnedToSupplier: number; withUs: number; billed: number; toBill: number; billable: number }>();
  for (const l of lines) {
    const k = l.pcOrderItemId ?? `code:${l.itemCode}`;
    const cur = byOrderLine.get(k) ?? { pcOrderItemId: k, itemCode: l.itemCode, received: 0, sold: 0, returnedToSupplier: 0, withUs: 0, billed: 0, toBill: 0, billable: 0 };
    cur.received += l.received; cur.sold += l.sold; cur.returnedToSupplier += l.returnedToSupplier; cur.withUs += l.withUs;
    cur.billed += l.billed; cur.toBill += l.toBill; cur.billable += l.billable;
    byOrderLine.set(k, cur);
  }
  return c.json({ lines: [...byOrderLine.values()], soldTo: rows });
});

pcOrderSold.get('/:id/assigned', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const id = c.req.param('id');
  if (!uuid.safeParse(id).success) return c.json({ error: 'invalid_id' }, 400);
  const sb = c.get('supabase');
  const { data: pco, error } = await scopeToCompanyId(sb.from('purchase_consignment_orders').select('id').eq('id', id), co.companyId).maybeSingle();
  if (error) return c.json({ error: 'load_failed', message: error.message }, 500);
  if (!pco) return c.json(NOT_THIS_COMPANY, 404);
  const { data: rcvs, error: rcvError } = await scopeToCompanyId(
    sb.from('purchase_consignment_receives').select('id, receive_number, status').eq('purchase_consignment_order_id', id), co.companyId);
  if (rcvError) return c.json({ error: 'load_failed', message: rcvError.message }, 500);
  const live = ((rcvs ?? []) as Array<{ id: string; receive_number: string | null; status: string | null }>)
    .filter((r) => r.receive_number && (r.status ?? '').toUpperCase() !== 'CANCELLED');
  if (live.length === 0) return c.json({ assigned: [] });
  const { data: items, error: itemsError } = await scopeToCompanyId(
    sb.from('purchase_consignment_receive_items').select('id, pc_receive_id, pc_order_item_id, item_code, item_group, variants')
      .in('pc_receive_id', live.map((r) => r.id)), co.companyId);
  if (itemsError) return c.json({ error: 'load_failed', message: itemsError.message }, 500);
  const allLines = (items ?? []) as Array<ReceiveLineKey & { pc_receive_id: string; pc_order_item_id: string | null }>;
  let mrp: Awaited<ReturnType<typeof sharedLiveMrp>['result']>;
  try {
    mrp = await sharedLiveMrp(sb, c.env.DB, co.companyId).result;
  } catch (e) {
    return c.json({ error: 'load_failed', message: `Could not work out stock assignment: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
  const orderLineOf = new Map(allLines.map((l) => [l.id, l.pc_order_item_id]));
  const out: Array<{ pcOrderItemId: string; soDocNo: string; soItemId: string; qty: number }> = [];
  for (const r of live) {
    const lines = allLines.filter((l) => l.pc_receive_id === r.id);
    if (lines.length === 0) continue;
    const assigned = await pcReceiveAssignedSos(sb, co.companyId, mrp, { receiveNumber: r.receive_number as string, itemCodes: [...new Set(lines.map((l) => l.item_code))] });
    for (const a of assignmentsByReceiveLine(lines, assigned)) {
      const pcOrderItemId = orderLineOf.get(a.receiveItemId);
      if (pcOrderItemId) out.push({ pcOrderItemId, soDocNo: a.soDocNo, soItemId: a.soItemId, qty: a.qty });
    }
  }
  return c.json({ assigned: out });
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
  if (await salesRepDoBlocked(c, id)) return c.json({ error: 'not_found' }, 404);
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
  if (await selfScopedSalesBlocked(c, docNo)) return c.json({ error: 'not_found' }, 404);
  const { data, error } = await scopeToCompanyId(c.get('supabase').from('delivery_orders').select('id').eq('so_doc_no', docNo), co.companyId);
  if (error) return c.json({ error: 'load_failed', message: error.message }, 500);
  const out = await sourceForDos(c, ((data as Array<{ id: string }> | null) ?? []).map((d) => d.id));
  return c.json(out.body, out.status);
});

/** Drop the billing marks of `rowKeys` whose Purchase Invoice was cancelled (or is gone), so the units can be billed again. Returns an error text or null. */
export async function clearCancelledMarks(sb: Sb, companyId: number, rowKeys: string[]): Promise<string | null> {
  if (rowKeys.length === 0) return null;
  const { data, error } = await scopeToCompanyId(sb.from(SUPPLIER_BILLING_TABLE).select('id, purchase_invoice_id'), companyId).in('row_key', rowKeys);
  if (error) return error.message;
  const marks = (data ?? []) as Array<{ id: string; purchase_invoice_id: string | null }>;
  const piIds = [...new Set(marks.map((m) => m.purchase_invoice_id).filter((x): x is string => !!x))];
  const live = new Set<string>();
  if (piIds.length > 0) {
    const { data: pis, error: pErr } = await scopeToCompanyId(sb.from('purchase_invoices').select('id, status'), companyId).in('id', piIds);
    if (pErr) return pErr.message;
    for (const p of (pis ?? []) as Array<{ id: string; status: string | null }>) if ((p.status ?? '').toUpperCase() !== 'CANCELLED') live.add(p.id);
  }
  const dead = marks.filter((m) => m.purchase_invoice_id && !live.has(m.purchase_invoice_id)).map((m) => m.id);
  if (dead.length === 0) return null;
  const { error: dErr } = await scopeToCompanyId(sb.from(SUPPLIER_BILLING_TABLE).delete(), companyId).in('id', dead);
  return dErr ? dErr.message : null;
}

type Sb = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm route takes

const convertSchema = z.object({
  keys: z.array(z.string().min(3).max(400)).min(1).max(500),
  supplierInvoiceRef: z.string().trim().max(80).nullish(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});

/**
 * POST /purchase-invoices/from-consignment-sold — owner 2026-12-07: sold supplier
 * consignment converts straight into a Purchase Invoice, like GRN -> PI. Creates a
 * DRAFT for the picked "To bill" rows of ONE supplier (one line per PC Receive line
 * at its received price, qty = sold net of returns) and records each row against
 * the invoice, so it reads "Supplier invoiced" and cannot be billed twice. The
 * buyer checks prices and posts the draft on the Purchase Invoice page.
 */
export async function createPiFromConsignmentSoldHandler(c: Ctx) {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let raw: unknown = null;
  try { raw = await c.req.json(); } catch { raw = null; }
  const parsed = convertSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'invalid_body', message: 'Pick at least one sold row to bill.' }, 400);
  const sb = c.get('supabase');
  const res = await loadConsignmentSold(sb, co.companyId);
  if (!res.ok) return c.json({ error: 'load_failed', message: `Could not read ${res.reason}.` }, 500);
  const picked = res.rows.filter((r) => parsed.data.keys.includes(r.key));
  const riIds = [...new Set(picked.map((r) => r.receiveItemId).filter((x): x is string => !!x))];
  const priceByReceiveItem = new Map<string, ReceiveItemPrice>();
  if (riIds.length > 0) {
    const { data, error } = await scopeToCompanyId(sb.from('purchase_consignment_receive_items')
      .select('id, item_code, material_name, unit_price_sen, item_group, variants'), co.companyId).in('id', riIds);
    if (error) return c.json({ error: 'load_failed', message: `Could not read the PC Receive lines: ${error.message}` }, 500);
    for (const r of (data ?? []) as ReceiveItemPrice[]) priceByReceiveItem.set(r.id, r);
  }
  const plan = planConsignmentPi(res.rows, parsed.data.keys, priceByReceiveItem);
  if (!plan.ok) return c.json(plan.body, plan.status);

  const stale = await clearCancelledMarks(sb, co.companyId, plan.rows.map((r) => r.key));
  if (stale) return c.json({ error: 'write_failed', message: `Could not clear the cancelled invoice links: ${stale}` }, 500);

  const currency = normalizeCurrency(null);
  const rate = normalizeExchangeRate(await masterRateForCurrency(sb, currency), currency);
  const subtotal = plan.lines.reduce((a, l) => a + l.qty * l.unitPriceSen, 0);
  const user = c.get('user');
  const prefix = `${companyDocPrefix(c)}PI-${yymmFor()}`;
  const { data: header, error: hErr } = await insertWithDocNoRetry<{ id: string; invoice_number: string }>(
    () => mintMonthlyDocNo(sb, 'purchase_invoices', 'invoice_number', prefix),
    (invoiceNumber) => sb.from('purchase_invoices').insert({
      company_id: co.companyId,
      invoice_number: invoiceNumber,
      supplier_invoice_ref: parsed.data.supplierInvoiceRef ?? null,
      supplier_id: plan.supplierId,
      invoice_date: parsed.data.invoiceDate ?? todayMyt(),
      currency, exchange_rate: rate,
      subtotal_sen: subtotal, total_sen: subtotal,
      notes: `Supplier consignment sold: ${[...new Set(plan.rows.map((r) => r.receiveNumber).filter(Boolean))].join(', ')}`,
      status: 'DRAFT', posted_at: null,
      created_by: user.id,
    }).select('id, invoice_number').single(),
  );
  if (hErr || !header) return c.json({ error: 'insert_failed', message: `Could not create the purchase invoice: ${hErr?.message ?? 'no row'}` }, 500);
  const h = header as { id: string; invoice_number: string };

  const items = plan.lines.map((l) => ({
    company_id: co.companyId, purchase_invoice_id: h.id,
    material_kind: null, item_code: l.itemCode, material_name: l.materialName,
    qty: l.qty, unit_price_sen: l.unitPriceSen, discount_sen: 0, line_total_sen: l.qty * l.unitPriceSen,
    grn_item_id: null, notes: l.notes, item_group: l.itemGroup, variants: l.variants,
  }));
  const { error: iErr } = await sb.from('purchase_invoice_items').insert(items);
  if (iErr) {
    await rollbackPi(sb, h.id, h.invoice_number);
    return c.json({ error: 'insert_failed', message: `Could not write the invoice lines: ${iErr.message}` }, 500);
  }
  const by = c.get('houzsUser')?.id ?? null;
  const { error: mErr } = await sb.from(SUPPLIER_BILLING_TABLE).insert(plan.rows.map((r) => ({
    company_id: co.companyId, row_key: r.key, delivery_order_id: r.deliveryOrderId, item_code: r.itemCode,
    variant_key: r.variantKey, pc_receive_id: r.receiveId, pc_receive_item_id: r.receiveItemId, qty: r.qtyToBill, supplier_invoice_no: h.invoice_number,
    invoiced_by: by, purchase_invoice_id: h.id,
  })));
  if (mErr) {
    await sb.from('purchase_invoice_items').delete().eq('purchase_invoice_id', h.id);
    await rollbackPi(sb, h.id, h.invoice_number);
    return c.json({ error: 'already_billed', message: 'Another purchase invoice was just created for some of these rows. Reload the list.' }, 409);
  }
  await recordPiCreate(sb, c.get('houzsUser'), co.companyId, h.id, items.length);
  await enqueueConsignmentPiToAutoCount(sb, { companyId: co.companyId, docNo: h.invoice_number, docId: h.id, createdBy: by });
  await syncPcReceiveInvoicedForPi(sb, co.companyId, h.id);
  return c.json({ id: h.id, invoiceNumber: h.invoice_number, rows: plan.rows.length }, 201);
}
