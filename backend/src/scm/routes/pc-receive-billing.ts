import type { Context } from 'hono';
import { z } from 'zod';
import type { Env, Variables } from '../env';
import { companyDocPrefix, requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { loadConsignmentSold, summarizeReceiveLines, SUPPLIER_BILLING_TABLE } from '../lib/consignment-sold-trace';
import {
  outstandingPcReceiveItems, planPcReceivePi, receiveLineMarkKey,
  type OutstandingPcReceiveItem, type ReceiveHeadExtra, type ReceiveItemDetail,
} from '../lib/pc-receive-pi-convert';
import { chunkIn } from '../lib/paginate-all';
import { mintMonthlyDocNo, insertWithDocNoRetry } from '../lib/doc-no';
import { normalizeCurrency, normalizeExchangeRate, masterRateForCurrency } from '../lib/fx';
import { todayMyt } from '../lib/my-time';
import { rollbackPi } from '../lib/pi-create-refusals';
import { recordPiCreate } from '../lib/pi-audit-trail';
import { recordParentlessCreate } from '../lib/autocount-outbox';
import { yymmFor } from '../../services/documentRefs';

type App = { Bindings: Env; Variables: Variables };
type Ctx = Context<App>;
type Sb = any; // eslint-disable-line @typescript-eslint/no-explicit-any -- the PostgREST client every scm route takes

type Outstanding = { ok: true; items: OutstandingPcReceiveItem[] } | { ok: false; reason: string };

/** Every PC Receive line of this company with units still to bill, with sold / billed counts and who it was sold to. */
export async function loadOutstandingPcReceiveItems(sb: Sb, companyId: number): Promise<Outstanding> {
  const res = await loadConsignmentSold(sb, companyId);
  if (!res.ok) return { ok: false, reason: res.reason };
  const live = res.receives.filter((r) => (r.status ?? '').toUpperCase() !== 'CANCELLED');
  const lines = summarizeReceiveLines(live, res.rows, res.returnedToSupplierByItem, res.billedByReceiveItem);
  const itemIds = lines.filter((l) => l.billable > 0).map((l) => l.receiveItemId);
  const det = await chunkIn<ReceiveItemDetail>(itemIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_consignment_receive_items')
      .select('id, material_name, description, unit_price_sen, item_group, variants'), companyId)
      .in('id', batch).order('id').range(from, to));
  if (det.error) return { ok: false, reason: `the PC Receive lines: ${det.error.message}` };
  const heads = await chunkIn<{ id: string; currency: string | null }>(live.map((r) => r.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_consignment_receives').select('id, currency'), companyId)
      .in('id', batch).order('id').range(from, to));
  if (heads.error) return { ok: false, reason: `the PC Receives: ${heads.error.message}` };
  const items = outstandingPcReceiveItems(
    live, lines, res.rows,
    new Map(res.suppliers.map((s) => [s.id, { code: s.code, name: s.name }])),
    new Map(det.data.map((d) => [d.id, d])),
    new Map<string, ReceiveHeadExtra>(heads.data.map((h) => [h.id, { currency: h.currency }])),
  );
  return { ok: true, items };
}

/** GET /purchase-invoices/outstanding-pc-receive-items — the "Bill a Consignment Receive" picker's lines. */
export async function outstandingPcReceiveItemsHandler(c: Ctx) {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const out = await loadOutstandingPcReceiveItems(c.get('supabase'), co.companyId);
  if (!out.ok) return c.json({ error: 'load_failed', message: `Could not read ${out.reason}. Nothing was changed; please reload.` }, 500);
  return c.json({ items: out.items });
}

const fromPcrSchema = z.object({
  picks: z.array(z.object({ receiveItemId: z.string().uuid(), qty: z.number() })).min(1).max(500),
  supplierInvoiceRef: z.string().trim().max(80).nullish(),
  invoiceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
});

/**
 * POST /purchase-invoices/from-pc-receive-items — owner 2026-12-08: a Purchase
 * Consignment Receive converts to a Purchase Invoice like GRN -> PI, for SOLD
 * units only. Creates a DRAFT for the picked receive lines of ONE supplier at the
 * received price and records each line's quantity against the invoice, so the
 * same units cannot be billed twice. Cancelling the invoice frees them again (the trace ignores marks
 * of a cancelled invoice). No stock moves: the receive already booked it.
 */
export async function createPiFromPcReceiveItemsHandler(c: Ctx) {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let raw: unknown = null;
  try { raw = await c.req.json(); } catch { raw = null; }
  const parsed = fromPcrSchema.safeParse(raw);
  if (!parsed.success) return c.json({ error: 'invalid_body', message: 'Pick at least one receive line with a quantity.' }, 400);
  const sb = c.get('supabase');
  const out = await loadOutstandingPcReceiveItems(sb, co.companyId);
  if (!out.ok) return c.json({ error: 'load_failed', message: `Could not read ${out.reason}.` }, 500);
  const plan = planPcReceivePi(out.items, parsed.data.picks);
  if (!plan.ok) return c.json(plan.body, plan.status);

  const currency = normalizeCurrency(plan.currency);
  const rate = normalizeExchangeRate(await masterRateForCurrency(sb, currency), currency);
  const subtotal = plan.lines.reduce((a, l) => a + l.qty * l.unitPriceSen, 0);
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
      notes: `Consignment receive: ${plan.receiveNumbers.join(', ')}`,
      status: 'DRAFT', posted_at: null,
      created_by: c.get('user').id,
    }).select('id, invoice_number').single(),
  );
  if (hErr || !header) return c.json({ error: 'insert_failed', message: `Could not create the purchase invoice: ${hErr?.message ?? 'no row'}` }, 500);
  const h = header as { id: string; invoice_number: string };

  const items = plan.lines.map((l) => ({
    company_id: co.companyId, purchase_invoice_id: h.id,
    material_kind: null, item_code: l.itemCode, material_name: l.description,
    qty: l.qty, unit_price_sen: l.unitPriceSen, discount_sen: 0, line_total_sen: l.qty * l.unitPriceSen,
    grn_item_id: null, notes: l.notes, item_group: l.itemGroup, variants: l.variants,
  }));
  const undo = async () => {
    await scopeToCompanyId(sb.from(SUPPLIER_BILLING_TABLE).delete(), co.companyId).eq('purchase_invoice_id', h.id);
    await sb.from('purchase_invoice_items').delete().eq('purchase_invoice_id', h.id);
    await rollbackPi(sb, h.id, h.invoice_number);
  };
  const { error: iErr } = await sb.from('purchase_invoice_items').insert(items);
  if (iErr) {
    await undo();
    return c.json({ error: 'insert_failed', message: `Could not write the invoice lines: ${iErr.message}` }, 500);
  }
  const by = c.get('houzsUser')?.id ?? null;
  const { error: mErr } = await sb.from(SUPPLIER_BILLING_TABLE).insert(plan.lines.map((l) => ({
    company_id: co.companyId, row_key: receiveLineMarkKey(l.receiveItemId, h.id), delivery_order_id: null,
    item_code: l.itemCode, variant_key: '', pc_receive_id: l.receiveId, pc_receive_item_id: l.receiveItemId,
    qty: l.qty, supplier_invoice_no: h.invoice_number, invoiced_by: by, purchase_invoice_id: h.id,
  })));
  if (mErr) {
    await undo();
    return c.json({ error: 'write_failed', message: `Could not record the billed receive lines: ${mErr.message}` }, 500);
  }
  const res = await loadConsignmentSold(sb, co.companyId);
  if (res.ok) {
    const lines = summarizeReceiveLines(res.receives.filter((r) => plan.receiveNumbers.includes(r.receive_number)), res.rows, res.returnedToSupplierByItem, res.billedByReceiveItem);
    const over = plan.lines.some((l) => {
      const ln = lines.find((x) => x.receiveItemId === l.receiveItemId);
      return !!ln && ln.billed > ln.sold;
    });
    if (over) {
      await undo();
      return c.json({ error: 'already_billed', message: 'Another purchase invoice was just created for some of these receive lines. Reload the list.' }, 409);
    }
  }
  await recordPiCreate(sb, c.get('houzsUser'), co.companyId, h.id, items.length);
  await enqueueConsignmentPiToAutoCount(sb, { companyId: co.companyId, docNo: h.invoice_number, docId: h.id, createdBy: by });
  await syncPcReceiveInvoicedForPi(sb, co.companyId, h.id);
  return c.json({ id: h.id, invoiceNumber: h.invoice_number, lines: items.length }, 201);
}

/** Why a consignment Purchase Invoice has no Goods Received Note to transfer from in AutoCount. */
export const CONSIGNMENT_PI_NO_GRN = 'a consignment purchase invoice: its goods came on a PC Receive, which AutoCount does not hold';

/**
 * Put a consignment Purchase Invoice on the AutoCount outbox exactly like a normal
 * Purchase Invoice with no Goods Received Note: the same outbox row and the same
 * health visibility (owner decision 2026-12-08).
 */
export async function enqueueConsignmentPiToAutoCount(
  sb: Sb,
  pi: { companyId: number; docNo: string; docId: string; createdBy: number | null },
): Promise<boolean> {
  return recordParentlessCreate(sb, { companyId: pi.companyId, docType: 'PI', docNo: pi.docNo, docId: pi.docId, missing: CONSIGNMENT_PI_NO_GRN, createdBy: pi.createdBy });
}

/**
 * Write each PC Receive line's `invoiced_qty` (what its Purchase Invoices bill,
 * like `grn_items.invoiced_qty`) for the receives one invoice touched. Called
 * after a consignment invoice is created and after any invoice is cancelled.
 * Best effort: the billing marks stay the truth the guard reads; a failure is logged.
 */
export async function syncPcReceiveInvoicedForPi(sb: Sb, companyId: number, piId: string): Promise<void> {
  const { data, error } = await scopeToCompanyId(sb.from(SUPPLIER_BILLING_TABLE).select('pc_receive_id'), companyId).eq('purchase_invoice_id', piId);
  if (error) {
    // eslint-disable-next-line no-console -- best effort; the billing marks stay the truth
    console.error(`[pc-receive-invoiced] marks of ${piId}: ${error.message}`);
    return;
  }
  const receiveIds = [...new Set(((data ?? []) as Array<{ pc_receive_id: string | null }>).map((m) => m.pc_receive_id).filter((x): x is string => !!x))];
  if (receiveIds.length === 0) return;
  const res = await loadConsignmentSold(sb, companyId);
  if (!res.ok) {
    // eslint-disable-next-line no-console -- best effort; the billing marks stay the truth
    console.error(`[pc-receive-invoiced] trace: ${res.reason}`);
    return;
  }
  for (const rcv of res.receives.filter((r) => receiveIds.includes(r.id))) {
    for (const it of rcv.items) {
      const { error: uErr } = await scopeToCompanyId(sb.from('purchase_consignment_receive_items')
        .update({ invoiced_qty: res.billedByReceiveItem.get(it.id) ?? 0 }), companyId).eq('id', it.id);
      // eslint-disable-next-line no-console -- best effort; the billing marks stay the truth
      if (uErr) console.error(`[pc-receive-invoiced] ${rcv.receive_number}/${it.item_code}: ${uErr.message}`);
    }
  }
}
