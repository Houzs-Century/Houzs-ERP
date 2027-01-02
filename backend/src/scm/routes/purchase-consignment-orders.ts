// ----------------------------------------------------------------------------
// /purchase-consignment-orders — PC Orders to suppliers for goods held on
// CONSIGNMENT (the supplier's stock parked at MY warehouse).
//
// ORDER-ONLY (no inventory): a Purchase Consignment Order itself writes NO
// inventory_movements — it is just the order. (Its receive/return children ARE
// on-ledger since 2026-06-05: the receive books an IN, the return an OUT.) The
// goods remain the supplier's until a future settlement converts them into a
// real owned-stock GRN. This route is a faithful
// clone of /mfg-purchase-orders (apps/api/src/routes/mfg-purchase-orders.ts) with
// the owned-PO pipeline stripped out:
//   • DROPPED: the MRP shortage picker (/outstanding-so-items), the From-SO bulk
//     converter (/from-sos), per-line so_item_id linkage + recomputeSoPicked,
//     and the GRN-receipt rollups (poLineReceipts) that point at the real grns
//     table. None of those apply off the owned-stock pipeline.
//   • KEPT: create (header + items, full variant/pricing), line CRUD, header
//     PATCH, list, detail, status lifecycle (submit/cancel). The
//     downstream lock now points at purchase_consignment_receives (a PC Order
//     locks once it has any non-cancelled PC Receive), NOT the real grns table.
//
// Tables: purchase_consignment_orders / purchase_consignment_order_items
//   (migration 0154). PK is UUID `id` + `pc_number TEXT UNIQUE`.
// Numbering: PCO-YYMM-NNN.
//
// Endpoints:
//   GET   /purchase-consignment-orders               — list with filters
//   GET   /purchase-consignment-orders/:id           — detail (header + items)
//   GET   /purchase-consignment-orders/:id/linked     — downstream receives/returns
//   POST  /purchase-consignment-orders               — create PC Order from items
//   PATCH /purchase-consignment-orders/:id           — update header
//   POST  /purchase-consignment-orders/:id/items     — add a line
//   PATCH /purchase-consignment-orders/:id/items/:itemId — edit a line
//   DELETE /purchase-consignment-orders/:id/items/:itemId — delete a line
//   PATCH /purchase-consignment-orders/:id/submit    — idempotent (no-op) submit
//   PATCH /purchase-consignment-orders/:id/cancel    — flip → CANCELLED (terminal)
//
// There is NO document delete. A DELETE /:id used to purge a CANCELLED PC Order
// outright; it was removed 2026-08-11 under the owner rule 不可以删只可以
// cancel. See the block at the end of this file, docs/modules/
// purchase-consignment-order.md, and docs/hard-delete-inventory.md.
// ----------------------------------------------------------------------------

import { yymmFor } from '../../services/documentRefs';
import { Hono } from 'hono';
import { buildVariantSummary } from '../shared';
import {
  orderSofaModuleRowsWithinBuilds,
  sortSoLinesByGroupRank,
} from '../shared/so-line-display';
import { supabaseAuth } from '../middleware/auth';
import { consignmentAudit, CONSIGNMENT_AUDIT_SPECS } from '../lib/consignment-audit';
import { VALID_CURRENCIES, VALID_KINDS } from '../lib/purchase-doc-vocab';
import { dateOrNull, coerceEmptyDates } from '../lib/date-coerce';
import { todayMyt } from '../lib/my-time';
import { changedLockedCols, identityLockedRefusal } from '../shared/header-inherited-lock';
import { PCO_LOCK_COLS, PCO_LOCK_LABELS } from '../shared/document-policy';
import { mintMonthlyDocNo, insertWithDocNoRetry } from '../lib/doc-no';
import { enrichLinesWithFabricSupplierCode } from '../lib/fabric-supplier-code';
import { scopeToCompany, activeCompanyId, stampCompany, companyDocPrefix,
  requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { loadRequestForPco, markRequestPcoIssued, releaseRequestFromCancelledPco } from '../lib/product-request-link';
import { poInactivePickRefusal } from './po-gates';
import { pcoHasDownstream, liveReceivesForPcos, LIVE } from '../lib/pco-downstream';
import { chunkIn, readAllIn, readAll } from '../lib/paginate-all';
import { grnLineNetReceived } from '../lib/po-net-received';
import { buildSupplierDocumentEmail, poEmailDocNo, poReplyTo, validatePoAttachment, poSendRefusalForStatus, PO_RESEND_WINDOW_MS, type PoEmailRow } from '../lib/po-email';
import { resolvePoRecipients } from '../shared/supplier-emails';
import { sendEmail, isChannelEnabled } from '../../services/email';
import { getBrandingForCompany } from '../../services/branding';
import { recordEntityAudit, compactChanges, fieldChange } from '../lib/entity-audit';
import type { Env, Variables } from '../env';
import { assertWarehouseInCompany } from '../lib/ref-in-company';

export const purchaseConsignmentOrders = new Hono<{ Bindings: Env; Variables: Variables }>();

purchaseConsignmentOrders.use('*', supabaseAuth);
purchaseConsignmentOrders.use('*', consignmentAudit(CONSIGNMENT_AUDIT_SPECS.PC_ORDER));

const PCO_IDENTITY_LOCK_COLS = PCO_LOCK_COLS;
const PCO_IDENTITY_LABELS = PCO_LOCK_LABELS;

const VALID_STATUSES = new Set(['SUBMITTED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED']);

const HEADER_COLS =
  'id, pc_number, supplier_id, status, po_date, expected_at, currency, ' +
  'subtotal_sen, tax_sen, total_sen, notes, submitted_at, received_at, ' +
  'cancelled_at, cancel_reason, created_at, created_by, updated_at, ' +
  'purchase_location_id, ' +
  /* the product request this order was raised from (owner 2026-10-06) */
  'source_product_request_id, ' +
  'supplier_delivery_date_2, supplier_delivery_date_3, supplier_delivery_date_4';

const ITEM_COLS =
  'id, purchase_consignment_order_id, binding_id, material_kind, item_code, material_name, ' +
  'supplier_sku, qty, unit_price_sen, line_total_sen, received_qty, notes, created_at, ' +
  'item_group, description, description2, uom, discount_sen, unit_cost_sen, ' +
  'gap_inches, divan_height_inches, divan_price_sen, leg_height_inches, leg_price_sen, ' +
  'custom_specials, line_suffix, special_order_price_sen, variants, ' +
  'delivery_date, warehouse_id, ' +
  'supplier_delivery_date_2, supplier_delivery_date_3, supplier_delivery_date_4';

purchaseConsignmentOrders.get('/', async (c) => {
  const status = c.req.query('status');
  const supplierId = c.req.query('supplierId');
  const supabase = c.get('supabase');

  let q = supabase
    .from('purchase_consignment_orders')
    .select(
      `${HEADER_COLS}, supplier:suppliers(id, code, name), items:purchase_consignment_order_items(item_code, material_name, qty), purchase_location:warehouses!purchase_location_id(id, code, name)`,
    )
    .order('po_date', { ascending: false })
    .order('created_at', { ascending: false });

  if (status && VALID_STATUSES.has(status)) q = q.eq('status', status);
  if (supplierId) q = q.eq('supplier_id', supplierId);
  q = scopeToCompany(q, c);

  q = q.order('id');
  const { data, error } = await readAll((from, to) => q.range(from, to));
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);

  const rows = (data ?? []) as Array<{ id: string } & Record<string, unknown>>;
  const recv = await liveReceivesForPcos(supabase, (q) => scopeToCompany(q, c), rows.map((r) => r.id));
  if (recv.error) return c.json({ error: 'load_failed', reason: recv.error.message }, 500);
  const childIds = new Set(recv.data.filter((r) => LIVE(r.status)).flatMap((r) => r.pcoIds));
  const requestIds = [...new Set(rows.map((r) => r.source_product_request_id as string | null).filter((x): x is string => !!x))];
  const requests = await chunkIn<{ id: string; request_no: string; status: string }>(requestIds, (batch, from, to) =>
    scopeToCompany(supabase.from('product_requests').select('id, request_no, status').in('id', batch), c).order('id').range(from, to));
  if (requests.error) return c.json({ error: 'load_failed', reason: requests.error.message }, 500);
  const requestById = new Map(requests.data.map((r) => [r.id, { id: r.id, requestNo: r.request_no, status: r.status }]));
  const purchaseConsignmentOrdersList = rows.map((r) => ({
    ...r,
    has_children: childIds.has(r.id),
    productRequest: requestById.get(r.source_product_request_id as string) ?? null,
  }));
  return c.json({ purchaseOrders: purchaseConsignmentOrdersList });
});

export type PcoLineReceipt = { receiveNumber: string; qty: number; status: string };
async function pcoLineReceipts(
  sb: any,
  pcoItemIds: string[],
): Promise<Map<string, PcoLineReceipt[]>> {
  const out = new Map<string, PcoLineReceipt[]>();
  if (pcoItemIds.length === 0) return out;
  const { data: recvLines, error: recvErr } = await readAllIn(pcoItemIds, (batch, from, to) => sb
    .from('purchase_consignment_receive_items')
    .select('pc_order_item_id, qty_accepted, returned_qty, returned_closed_qty, pc_receive_id')
    .in('pc_order_item_id', batch).order('created_at').order('id').range(from, to));
  if (recvErr) throw new Error(`purchase_consignment_receive_items: ${recvErr.message}`);
  const rows = (recvLines ?? []) as Array<{ pc_order_item_id: string | null; qty_accepted: number; returned_qty: number; returned_closed_qty: number; pc_receive_id: string }>;
  const recvIds = [...new Set(rows.map((r) => r.pc_receive_id).filter(Boolean))];
  if (recvIds.length === 0) return out;
  const { data: receives } = await sb.from('purchase_consignment_receives').select('id, receive_number, status').in('id', recvIds);
  const recvMeta = new Map<string, { receiveNumber: string; status: string }>();
  for (const g of (receives ?? []) as Array<{ id: string; receive_number: string | null; status: string | null }>) {
    if ((g.status ?? '').toUpperCase() === 'CANCELLED') continue;
    recvMeta.set(g.id, { receiveNumber: g.receive_number ?? '—', status: (g.status ?? '').toUpperCase() });
  }
  for (const r of rows) {
    if (!r.pc_order_item_id) continue;
    const meta = recvMeta.get(r.pc_receive_id);
    if (!meta) continue;
    const net = grnLineNetReceived(r);
    if (net <= 0) continue;
    const arr = out.get(r.pc_order_item_id) ?? [];
    arr.push({ receiveNumber: meta.receiveNumber, qty: net, status: meta.status });
    out.set(r.pc_order_item_id, arr);
  }
  return out;
}

purchaseConsignmentOrders.get('/:id', async (c) => {
  const id = c.req.param('id');
  const supabase = c.get('supabase');

  const [headerRes, itemsRes] = await Promise.all([
    scopeToCompany(supabase
      .from('purchase_consignment_orders')
      .select(`${HEADER_COLS}, supplier:suppliers(id, code, name, contact_person, phone, email, email2, email3, address)`)
      .eq('id', id), c)
      .maybeSingle(),
    supabase.from('purchase_consignment_order_items').select(ITEM_COLS).eq('purchase_consignment_order_id', id).order('created_at'),
  ]);

  if (headerRes.error) return c.json({ error: 'load_failed', reason: headerRes.error.message }, 500);
  if (!headerRes.data) return c.json({ error: 'not_found' }, 404);

  const recv = await liveReceivesForPcos(supabase, (q) => scopeToCompany(q, c), [id]);
  if (recv.error) return c.json({ error: 'load_failed', reason: recv.error.message }, 500);
  const childCount = recv.data.filter((r) => LIVE(r.status)).length;
  /* The product request this order was raised from (owner 2026-10-06), as a
     link the detail page shows. A failed read is said, not shown as "no
     request": the detail would otherwise hide a link that exists. */
  const sourceRequestId = (headerRes.data as Record<string, unknown>).source_product_request_id as string | null | undefined;
  let productRequest: { id: string; requestNo: string; status: string } | null = null;
  if (sourceRequestId) {
    const { data: pr, error: prErr } = await scopeToCompany(supabase.from('product_requests').select('id, request_no, status').eq('id', sourceRequestId), c).maybeSingle();
    if (prErr) return c.json({ error: 'load_failed', reason: prErr.message }, 500);
    if (pr) productRequest = { id: String((pr as Record<string, unknown>).id), requestNo: String((pr as Record<string, unknown>).request_no), status: String((pr as Record<string, unknown>).status) };
  }
  const purchaseConsignmentOrder = {
    ...(headerRes.data as Record<string, unknown>),
    has_children: childCount > 0,
    productRequest,
  };

  type PcoItemRow = Record<string, unknown> & { id: string; item_code: string };
  const itemRows = orderSofaModuleRowsWithinBuilds(
    sortSoLinesByGroupRank(
      ((itemsRes.data ?? []) as unknown as Array<Record<string, unknown> & { id: string; item_code: string }>)
        .map((it): PcoItemRow => ({ ...it, item_code: it.item_code })),
      (r) => r.item_group as string | null | undefined,
    ),
  );
  const receiptsMap = await pcoLineReceipts(supabase, itemRows.map((it) => it.id));
  const items = itemRows.map((it) => ({ ...it, receipts: receiptsMap.get(it.id) ?? [] }));

  // Stamp each line's supplier fabric code so the on-screen line reads
  // "BF-01 (PC151-01)" — same READ enrichment as the SO/PO/DO/SI details
  // (owner 2026-07-24). ONE batched query; fail-soft.
  await enrichLinesWithFabricSupplierCode(supabase, c, items);
  return c.json({ purchaseOrder: purchaseConsignmentOrder, items });
});

purchaseConsignmentOrders.get('/:id/linked', async (c) => {
  const id = c.req.param('id');
  const sb = c.get('supabase');

  const owner = await scopeToCompany(
    sb.from('purchase_consignment_orders').select('id').eq('id', id),
    c,
  ).maybeSingle();
  if (owner.error) return c.json({ error: 'load_failed', reason: owner.error.message }, 500);
  if (!owner.data) return c.json({ error: 'not_found' }, 404);

  const [recvRes, retRes] = await Promise.all([
    liveReceivesForPcos(sb, (q) => scopeToCompany(q, c), [id]),
    scopeToCompany(sb.from('purchase_consignment_returns')
      .select('id, return_number, status, return_date')
      .eq('pc_order_id', id), c)
      .order('return_date', { ascending: false }),
  ]);

  if (recvRes.error) return c.json({ error: 'load_failed', reason: recvRes.error.message }, 500);
  if (retRes.error)  return c.json({ error: 'load_failed', reason: retRes.error.message  }, 500);

  const receives = recvRes.data
    .map(({ pcoIds: _p, ...r }) => r)
    .sort((a, b) => String(b.received_at ?? '').localeCompare(String(a.received_at ?? '')));
  return c.json({
    receives,
    returns:  retRes.data  ?? [],
  });
});

purchaseConsignmentOrders.post('/', async (c) => {
  /* company-scope: the only by-id write here is the ROLLBACK — the header this
     handler inserted moments earlier is deleted when the child insert fails.
     insertHeader / insertWithDocNoRetry stamp the active company on that row, so
     the id is not caller-supplied and cannot name another company's document.
     Verified 2026-08-13 by reading the handler end to end. */
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }

  const supplierId = body.supplierId as string | undefined;
  if (!supplierId) return c.json({ error: 'supplier_id_required' }, 400);

  // Owner 2026-08-20 ("越松越好"): mirror PO — Expected Delivery must not block
  // opening a purchase-consignment order. Blank defaults to today (still fans out
  // downstream) instead of a 400. Purchase Location stays required (per-line
  // warehouse = stock location).
  const expectedAt = dateOrNull(body.expectedAt) ?? todayMyt();
  const purchaseLocationId = body.purchaseLocationId as string | undefined;
  if (!purchaseLocationId) return c.json({ error: 'purchase_location_id_required' }, 400);
  {
    const named = [purchaseLocationId, ...((body.items as Array<Record<string, unknown>> | undefined) ?? []).map((it) => it.warehouseId)];
    const whCheck = await assertWarehouseInCompany(c.get('supabase'), named, activeCompanyId(c) ?? null);
    if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
  }

  /* Raised from a product request (owner 2026-10-06, 然后这个会连接 purchase
     consignment order): the request must be APPROVED and must already name a
     SKU the catalogue has (a new Model is built first); once this order stands
     the request reads PCO_ISSUED and points at it. */
  const productRequestId = typeof body.productRequestId === 'string' && body.productRequestId.trim() ? body.productRequestId.trim() : null;
  let sourceRequest: Record<string, any> | null = null;
  if (productRequestId) {
    const coForRequest = requireActiveCompanyId(c);
    if (!coForRequest.ok) return c.json(coForRequest.refusal, 409);
    const loaded = await loadRequestForPco(c.get('supabase'), coForRequest.companyId, productRequestId);
    if (!loaded.ok) return c.json(loaded.body, loaded.status);
    sourceRequest = loaded.request;
  }

  const items = (body.items as Array<Record<string, unknown>> | undefined) ?? [];

  const currency = ((body.currency as string) ?? 'MYR').toUpperCase();
  if (!VALID_CURRENCIES.has(currency)) return c.json({ error: 'invalid_currency' }, 400);

  const supabase = c.get('supabase');
  const user = c.get('user');

  const yymm = yymmFor();

  const p = companyDocPrefix(c);
  const nextPcNumber = async (): Promise<string> =>
    mintMonthlyDocNo(supabase, 'purchase_consignment_orders', 'pc_number', `${p}PCO-${yymm}`);

  /* HC-0153: a NEW line may not name a deactivated SKU (same rule as the PO
     create path, po-gates.ts). Copy-as-new carries old lines through this door. */
  { const inactive = await poInactivePickRefusal(supabase, activeCompanyId(c) ?? null, items); if (inactive) return c.json(inactive, 409); }

  let subtotal = 0;
  const itemRows = items.map((it) => {
    const kind = it.materialKind as string;
    if (!VALID_KINDS.has(kind)) throw new Error(`invalid material_kind: ${kind}`);
    if (!it.itemCode || !it.materialName) throw new Error('item_code + material_name required per item');
    const qty = Math.max(0, Number(it.qty ?? 0));
    const unit = Math.max(0, Number(it.unitPriceSen ?? 0));
    const discountSen = Math.max(0, Number(it.discountSen ?? 0));
    const lineTotal = Math.max(0, qty * unit - discountSen);
    subtotal += lineTotal;
    return {
      binding_id: (it.bindingId as string | undefined) ?? null,
      material_kind: kind,
      item_code: it.itemCode,
      material_name: it.materialName,
      supplier_sku: (it.supplierSku as string | undefined) ?? null,
      qty,
      unit_price_sen: unit,
      line_total_sen: lineTotal,
      notes: (it.notes as string | undefined) ?? null,
      discount_sen: discountSen,
      delivery_date: dateOrNull(it.deliveryDate),
      supplier_delivery_date_2: dateOrNull(it.supplierDeliveryDate2),
      supplier_delivery_date_3: dateOrNull(it.supplierDeliveryDate3),
      supplier_delivery_date_4: dateOrNull(it.supplierDeliveryDate4),
      warehouse_id:  (it.warehouseId  as string | undefined) ?? null,
      item_group:   (it.itemGroup as string | undefined) ?? null,
      variants:     (it.variants as unknown) ?? null,
      description:  (it.description as string | undefined) ?? null,
      description2: buildVariantSummary(String(it.itemGroup ?? ''), (it.variants as Record<string, unknown> | null) ?? null) || null,
    };
  });

  const headerInsert: Record<string, unknown> = {
    company_id: activeCompanyId(c),
    supplier_id: supplierId,
    status: 'SUBMITTED',
    submitted_at: new Date().toISOString(),
    currency,
    expected_at: expectedAt,
    supplier_delivery_date_2: dateOrNull(body.supplierDeliveryDate2),
    supplier_delivery_date_3: dateOrNull(body.supplierDeliveryDate3),
    supplier_delivery_date_4: dateOrNull(body.supplierDeliveryDate4),
    notes: (body.notes as string | undefined) ?? null,
    subtotal_sen: subtotal,
    tax_sen: 0,
    total_sen: subtotal,
    created_by: user.id,
    purchase_location_id: purchaseLocationId,
    source_product_request_id: sourceRequest ? String(sourceRequest.id) : null,
  };
  if (body.poDate) headerInsert.po_date = body.poDate;

  const { data: headerData, error: hErr } = await insertWithDocNoRetry<{ id: string; pc_number: string }>(
    nextPcNumber,
    (pcNumber) => supabase
      .from('purchase_consignment_orders')
      .insert({ pc_number: pcNumber, ...headerInsert })
      .select(HEADER_COLS)
      .single(),
  );

  if (hErr) {
    if (hErr.code === '42501') return c.json({ error: 'forbidden', reason: hErr.message }, 403);
    return c.json({ error: 'insert_failed', reason: hErr.message }, 500);
  }

  const header = headerData as unknown as { id: string; pc_number: string };

  if (itemRows.length > 0) {
    const itemsToInsert = itemRows.map((r) => ({ ...r, purchase_consignment_order_id: header.id }));
    const { error: iErr } = await supabase.from('purchase_consignment_order_items').insert(stampCompany(itemsToInsert, c));
    if (iErr) {
      await supabase.from('purchase_consignment_orders').delete().eq('id', header.id);
      return c.json({ error: 'items_insert_failed', reason: iErr.message }, 500);
    }
  }

  let requestClaimed: boolean | null = null;
  if (sourceRequest) {
    const co = requireActiveCompanyId(c);
    if (co.ok) {
      const marked = await markRequestPcoIssued(supabase, co.companyId, sourceRequest, header, c.get('houzsUser'));
      requestClaimed = marked.claimed;
    }
  }

  return c.json({ id: header.id, pcNumber: header.pc_number, ...(sourceRequest ? { productRequestId: String(sourceRequest.id), requestClaimed } : {}) }, 201);
});

purchaseConsignmentOrders.patch('/:id', async (c) => {
  const id = c.req.param('id');
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const [from, to] of [
    ['poDate', 'po_date'], ['expectedAt', 'expected_at'], ['currency', 'currency'],
    ['notes', 'notes'], ['supplierId', 'supplier_id'],
    ['purchaseLocationId', 'purchase_location_id'],
    ['supplierDeliveryDate2', 'supplier_delivery_date_2'],
    ['supplierDeliveryDate3', 'supplier_delivery_date_3'],
    ['supplierDeliveryDate4', 'supplier_delivery_date_4'],
  ] as const) {
    if (body[from] !== undefined) updates[to] = body[from];
  }
  coerceEmptyDates(updates);
  /* Tier-2 lock — FIELD-LEVEL (owner 2026-08-20, §8 GAP-1): once a live PC Receive
     exists only the columns it inherits (supplier / currency / purchase location)
     freeze; the PCO's own dates + notes stay editable. Mirrors the mfg PO. */
  {
    const { data: before, error: bErr } = await scopeToCompanyId(sb.from('purchase_consignment_orders')
      .select('supplier_id, currency, purchase_location_id').eq('id', id), co.companyId).maybeSingle();
    if (bErr) return c.json({ error: 'update_failed', reason: bErr.message }, 500);
    const locked = before ? changedLockedCols(PCO_IDENTITY_LOCK_COLS, updates, before as Record<string, unknown>) : [];
    if (locked.length > 0 && (await pcoHasDownstream(sb, id))) {
      return c.json(identityLockedRefusal({
        error: 'pco_identity_locked', fields: locked, labels: PCO_IDENTITY_LABELS,
        what: 'Purchase-Consignment Order', child: 'PC Receive', ownFields: 'dates and notes',
      }), 409);
    }
  }
  if (updates.purchase_location_id !== undefined) {
    const { data: cur, error: curErr } = await scopeToCompanyId(sb.from('purchase_consignment_orders').select('purchase_location_id').eq('id', id), co.companyId).maybeSingle();
    if (curErr) return c.json({ error: 'update_failed', reason: curErr.message }, 500);
    if (updates.purchase_location_id !== (cur as { purchase_location_id?: string | null } | null)?.purchase_location_id) {
      const whCheck = await assertWarehouseInCompany(sb, updates.purchase_location_id, co.companyId);
      if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
    }
  }
  const { data, error } = await scopeToCompanyId(sb.from('purchase_consignment_orders').update(updates).eq('id', id), co.companyId).select('*').maybeSingle();
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  if (!data) return c.json(NOT_THIS_COMPANY, 404);
  return c.json({ purchaseConsignmentOrder: data });
});

export async function recomputePcoTotals(sb: any, pcoId: string) {
  const { data: items, error: itemsErr } = await sb.from('purchase_consignment_order_items')
    .select('line_total_sen')
    .eq('purchase_consignment_order_id', pcoId);
  if (itemsErr) {
    /* eslint-disable-next-line no-console */
    console.error('[pco-recompute] item read failed — header left unchanged:', pcoId, itemsErr.message);
    return;
  }
  const subtotal = (items ?? []).reduce((s: number, r: any) => s + (r.line_total_sen ?? 0), 0);
  const { error: updErr } = await sb.from('purchase_consignment_orders').update({
    subtotal_sen: subtotal,
    total_sen: subtotal,
    updated_at: new Date().toISOString(),
  }).eq('id', pcoId);
  if (updErr) {
    /* eslint-disable-next-line no-console */
    console.error('[pco-recompute] header update failed — totals left STALE:', pcoId, updErr.message);
  }
}

purchaseConsignmentOrders.post('/:id/items', async (c) => {
  const pcoId = c.req.param('id');
  let it: Record<string, unknown>;
  try { it = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!it.itemCode) return c.json({ error: 'item_code_required' }, 400);
  if (!it.materialName) return c.json({ error: 'material_name_required' }, 400);

  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data: parent } = await scopeToCompanyId(sb.from('purchase_consignment_orders').select('id').eq('id', pcoId), co.companyId).maybeSingle();
  if (!parent) return c.json(NOT_THIS_COMPANY, 404);
  const childLock = await pcoHasDownstream(sb, pcoId);
  if (childLock) return c.json(childLock, 409);

  { const inactive = await poInactivePickRefusal(sb, co.companyId ?? null, [{ materialKind: it.materialKind, itemCode: it.itemCode }]); if (inactive) return c.json(inactive, 409); }
  {
    const whCheck = await assertWarehouseInCompany(sb, it.warehouseId, co.companyId);
    if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
  }

  const qty = Number(it.qty ?? 1);
  const unitPriceSen = Number(it.unitPriceSen ?? 0);
  const discountSen = Number(it.discountSen ?? 0);
  const lineTotal = (qty * unitPriceSen) - discountSen;

  const row: Record<string, unknown> = {
    purchase_consignment_order_id: pcoId,
    binding_id: (it.bindingId as string) ?? null,
    material_kind: (it.materialKind as string) ?? 'mfg_product',
    item_code: it.itemCode,
    material_name: it.materialName,
    supplier_sku: (it.supplierSku as string) ?? null,
    qty,
    unit_price_sen: unitPriceSen,
    line_total_sen: lineTotal,
    notes: (it.notes as string) ?? null,
    gap_inches: (it.gapInches as number) ?? null,
    divan_height_inches: (it.divanHeightInches as number) ?? null,
    divan_price_sen: Number(it.divanPriceSen ?? 0),
    leg_height_inches: (it.legHeightInches as number) ?? null,
    leg_price_sen: Number(it.legPriceSen ?? 0),
    custom_specials: (it.customSpecials as unknown) ?? null,
    line_suffix: (it.lineSuffix as string) ?? null,
    special_order_price_sen: Number(it.specialOrderPriceSen ?? 0),
    variants: (it.variants as unknown) ?? null,
    item_group: (it.itemGroup as string) ?? null,
    description: (it.description as string) ?? null,
    description2: buildVariantSummary(String(it.itemGroup ?? ''), (it.variants as Record<string, unknown> | null) ?? null) || null,
    uom: (it.uom as string) ?? 'UNIT',
    discount_sen: discountSen,
    unit_cost_sen: Number(it.unitCostSen ?? 0),
    delivery_date: dateOrNull(it.deliveryDate),
    supplier_delivery_date_2: dateOrNull(it.supplierDeliveryDate2),
    supplier_delivery_date_3: dateOrNull(it.supplierDeliveryDate3),
    supplier_delivery_date_4: dateOrNull(it.supplierDeliveryDate4),
    warehouse_id: (it.warehouseId as string) ?? null,
  };
  const { data, error } = await sb.from('purchase_consignment_order_items').insert({ company_id: activeCompanyId(c), ...row }).select('*').single();
  if (error) return c.json({ error: 'insert_failed', reason: error.message }, 500);
  await recomputePcoTotals(sb, pcoId);
  return c.json({ item: data }, 201);
});

purchaseConsignmentOrders.patch('/:id/items/:itemId', async (c) => {
  const pcoId = c.req.param('id'); const itemId = c.req.param('itemId');
  let it: Record<string, unknown>;
  try { it = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const childLock = await pcoHasDownstream(sb, pcoId);
  if (childLock) return c.json(childLock, 409);

  const { data: prev } = await scopeToCompanyId(sb.from('purchase_consignment_order_items')
    .select('qty, unit_price_sen, discount_sen, unit_cost_sen, item_group, variants, item_code, material_kind, warehouse_id')
    .eq('id', itemId).eq('purchase_consignment_order_id', pcoId), co.companyId).maybeSingle();
  if (!prev) return c.json(NOT_THIS_COMPANY, 404);
  if (it.warehouseId !== prev.warehouse_id) {
    const whCheck = await assertWarehouseInCompany(sb, it.warehouseId, co.companyId);
    if (!whCheck.ok) return c.json(whCheck.body, whCheck.status);
  }
  /* HC-0153: only a MOVED code is a new pick; an unchanged code keeps a legacy line editable. */
  if (typeof it.itemCode === 'string' && it.itemCode !== String(prev.item_code ?? '')) {
    const inactive = await poInactivePickRefusal(sb, co.companyId ?? null, [{ materialKind: it.materialKind ?? prev.material_kind, itemCode: it.itemCode }]);
    if (inactive) return c.json(inactive, 409);
  }

  const qty = it.qty !== undefined ? Number(it.qty) : prev.qty;
  const unit = it.unitPriceSen !== undefined ? Number(it.unitPriceSen) : prev.unit_price_sen;
  const discount = it.discountSen !== undefined ? Number(it.discountSen) : prev.discount_sen;
  const lineTotal = (qty * unit) - discount;

  const updates: Record<string, unknown> = {
    qty, unit_price_sen: unit, discount_sen: discount, line_total_sen: lineTotal,
  };
  for (const [from, to] of [
    ['itemCode', 'item_code'], ['materialName', 'material_name'],
    ['supplierSku', 'supplier_sku'], ['itemGroup', 'item_group'],
    ['description', 'description'], ['description2', 'description2'],
    ['uom', 'uom'], ['unitCostSen', 'unit_cost_sen'], ['notes', 'notes'],
    ['gapInches', 'gap_inches'], ['divanHeightInches', 'divan_height_inches'],
    ['divanPriceSen', 'divan_price_sen'], ['legHeightInches', 'leg_height_inches'],
    ['legPriceSen', 'leg_price_sen'], ['customSpecials', 'custom_specials'],
    ['lineSuffix', 'line_suffix'], ['specialOrderPriceSen', 'special_order_price_sen'],
    ['variants', 'variants'],
    ['deliveryDate', 'delivery_date'], ['warehouseId', 'warehouse_id'],
    ['supplierDeliveryDate2', 'supplier_delivery_date_2'],
    ['supplierDeliveryDate3', 'supplier_delivery_date_3'],
    ['supplierDeliveryDate4', 'supplier_delivery_date_4'],
  ] as const) {
    if (it[from] !== undefined) updates[to] = it[from];
  }
  coerceEmptyDates(updates);
  {
    const effGroup = (it.itemGroup ?? (prev as { item_group?: string }).item_group) as string | null | undefined;
    const effVariants = (it.variants ?? (prev as { variants?: unknown }).variants) as Record<string, unknown> | null | undefined;
    updates['description2'] = buildVariantSummary(String(effGroup ?? ''), effVariants ?? null) || null;
  }

  const { error } = await scopeToCompanyId(sb.from('purchase_consignment_order_items').update(updates).eq('id', itemId).eq('purchase_consignment_order_id', pcoId), co.companyId);
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  await recomputePcoTotals(sb, pcoId);
  return c.json({ ok: true });
});

purchaseConsignmentOrders.delete('/:id/items/:itemId', async (c) => {
  const pcoId = c.req.param('id'); const itemId = c.req.param('itemId');
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const childLock = await pcoHasDownstream(sb, pcoId);
  if (childLock) return c.json(childLock, 409);

  const { data: del, error } = await scopeToCompanyId(sb.from('purchase_consignment_order_items').delete().eq('id', itemId).eq('purchase_consignment_order_id', pcoId), co.companyId).select('id').maybeSingle();
  if (error) return c.json({ error: 'delete_failed', reason: error.message }, 500);
  if (!del) return c.json(NOT_THIS_COMPANY, 404);
  await recomputePcoTotals(sb, pcoId);

  return c.body(null, 204);
});

purchaseConsignmentOrders.patch('/:id/submit', async (c) => {
  const id = c.req.param('id');
  const supabase = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data } = await scopeToCompanyId(supabase
    .from('purchase_consignment_orders')
    .select('id, status, submitted_at')
    .eq('id', id), co.companyId)
    .maybeSingle();
  if (!data) return c.json(NOT_THIS_COMPANY, 404);
  const row = data as { id: string; status: string; submitted_at: string | null };
  if (row.status === 'SUBMITTED') return c.json({ purchaseConsignmentOrder: row });
  return c.json({ error: 'cannot_submit', message: `PC Order is ${row.status}` }, 409);
});

export const cancelPurchaseConsignmentOrderHandler = async (c: any) => {
  const id = c.req.param('id');
  const supabase = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { cancel_reason?: unknown };
  try { body = await c.req.json(); } catch { body = {}; }
  const reason = String(body.cancel_reason ?? '').trim();
  if (!reason) return c.json({ error: 'reason_required', message: 'Specify why this consignment order is cancelled.' }, 400);

  const { data: cur, error: readErr } = await scopeToCompanyId(supabase
    .from('purchase_consignment_orders')
    .select('id, status, pc_number')
    .eq('id', id), co.companyId)
    .maybeSingle();
  if (readErr) return c.json({ error: 'load_failed', reason: readErr.message }, 500);
  if (!cur) return c.json(NOT_THIS_COMPANY, 404);
  const curStatus = (cur as { status: string }).status;
  if (curStatus === 'RECEIVED') return c.json({ error: 'cannot_cancel', message: 'PC Order already received' }, 409);
  if (curStatus === 'CANCELLED') return c.json({ purchaseConsignmentOrder: { id, status: 'CANCELLED' } });

  const childLock = await pcoHasDownstream(supabase, id);
  if (childLock) return c.json(childLock, 409);

  const { data: updRow, error: updErr } = await scopeToCompanyId(supabase
    .from('purchase_consignment_orders')
    .update({ status: 'CANCELLED', cancel_reason: reason, cancelled_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', id).neq('status', 'CANCELLED'), co.companyId).select('id').maybeSingle();
  if (updErr) return c.json({ error: 'cancel_failed', reason: updErr.message }, 500);
  if (!updRow) return c.json({ purchaseConsignmentOrder: { id, status: 'CANCELLED' } });
  await releaseRequestFromCancelledPco(supabase, co.companyId, { id, pc_number: (cur as { pc_number?: string | null }).pc_number ?? null }, c.get('houzsUser'));

  const { data: after } = await scopeToCompanyId(supabase
    .from('purchase_consignment_orders')
    .select('id, status, cancelled_at, cancel_reason')
    .eq('id', id), co.companyId)
    .maybeSingle();
  return c.json({ purchaseConsignmentOrder: after ?? { id, status: 'CANCELLED' } });
};
purchaseConsignmentOrders.patch('/:id/cancel', cancelPurchaseConsignmentOrderHandler);

/* Email the PC Order to the supplier (owner 2026-12-05: consignment behaves like
   PO). Same recipients, PDF check and channel as the PO send; the PDF is
   rendered in the browser. There is no sent-at column on this table, so the
   resend guard reads the last SEND row of the History trail. */
purchaseConsignmentOrders.post('/:id/send-to-supplier', async (c) => {
  const id = c.req.param('id');
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  let body: { pdfBase64?: unknown; message?: unknown } = {};
  try { body = (await c.req.json()) as typeof body; } catch { body = {}; }

  if (!(await isChannelEnabled(c.env, 'purchase_order'))) {
    return c.json({ error: 'channel_off', message: 'The purchase-order email channel is off. Turn it on in email settings to send.' }, 409);
  }

  const { data: pco, error } = await scopeToCompanyId(sb
    .from('purchase_consignment_orders')
    .select('id, pc_number, status, total_sen, currency, po_date, company_id, supplier:suppliers(name, email, email2, email3)')
    .eq('id', id), co.companyId)
    .maybeSingle();
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  if (!pco) return c.json(NOT_THIS_COMPANY, 404);
  const head = pco as unknown as Omit<PoEmailRow, 'po_number' | 'revision'> & { pc_number: string | null; company_id: number | null };
  const row: PoEmailRow = { ...head, po_number: head.pc_number, revision: null };

  if (String(row.status ?? '').toUpperCase() === 'CANCELLED') {
    return c.json({ error: 'not_sendable', message: 'This PC Order is cancelled, so it cannot be emailed to the supplier.' }, 409);
  }
  if (poSendRefusalForStatus(row.status)) {
    return c.json({ error: 'not_sendable', message: `A PC Order in ${row.status ?? 'this'} status cannot be emailed to a supplier.` }, 409);
  }

  const recipients = resolvePoRecipients(row.supplier);
  if (!recipients.ok && recipients.error === 'no_supplier_email') {
    return c.json({ error: 'no_supplier_email', message: 'This supplier has no email address on file.' }, 400);
  }
  if (!recipients.ok) {
    return c.json({ error: 'bad_supplier_email',
      message: `The supplier's email address (${recipients.address}) is not a valid address. Fix it on the supplier record, then send again.` }, 400);
  }
  const supplierEmail = [recipients.to, ...recipients.cc].join(', ');

  const docNo = poEmailDocNo(row);
  const attachmentCheck = validatePoAttachment(body.pdfBase64, docNo);
  if (!attachmentCheck.ok) return c.json({ error: 'bad_attachment', message: attachmentCheck.message }, 400);

  const since = new Date(Date.now() - PO_RESEND_WINDOW_MS).toISOString();
  const { data: recent, error: recentErr } = await scopeToCompanyId(sb
    .from('entity_audit_log')
    .select('id')
    .eq('entity_type', 'PC_ORDER')
    .eq('entity_id', id)
    .eq('action', 'SEND')
    .gte('created_at', since), co.companyId)
    .limit(1);
  if (recentErr) return c.json({ error: 'load_failed', reason: recentErr.message }, 500);
  if ((recent ?? []).length > 0) {
    return c.json({ error: 'already_sending', message: 'This PC Order was just emailed to the supplier. Wait a moment before sending it again.' }, 409);
  }

  const branding = await getBrandingForCompany(c.env, head.company_id ?? null);
  const note = typeof body.message === 'string' ? body.message : null;
  const msg = buildSupplierDocumentEmail(row, branding.companyName, note, { docTypeLabel: 'Purchase Consignment Order', noLabel: 'PC Order No.' });
  if (!msg) return c.json({ error: 'no_supplier_email', message: 'This supplier has no usable email address on file.' }, 400);

  const res = await sendEmail(c.env, {
    to: msg.to,
    cc: msg.cc.length ? msg.cc : null,
    subject: msg.subject,
    html: msg.html,
    replyTo: poReplyTo(c.get('houzsUser')),
    purpose: 'purchase_order',
    refType: 'purchase_consignment_order',
    companyCode: head.company_id != null ? String(head.company_id) : null,
    attachments: attachmentCheck.attachment ? [attachmentCheck.attachment] : undefined,
    outboxRetry: attachmentCheck.attachment == null,
  });

  await recordEntityAudit(sb, {
    entityType: 'PC_ORDER',
    entityId: id,
    entityDocNo: row.po_number ?? null,
    action: 'SEND',
    actor: c.get('houzsUser'),
    companyId: co.companyId,
    statusSnapshot: row.status ?? null,
    fieldChanges: compactChanges([
      fieldChange('emailedTo', null, supplierEmail),
      fieldChange('emailStatus', null, res.status),
      fieldChange('emailAttachment', null, attachmentCheck.attachment ? 'PDF' : 'summary only'),
      ...(res.status === 'sent' ? [] : [fieldChange('emailError', null, res.reason ?? null)]),
    ]),
    note: res.status === 'sent'
      ? `PC Order emailed to ${supplierEmail}`
      : `PC Order email to ${supplierEmail} did not go out`,
  });

  return c.json({ sent: res.status === 'sent', result: res, to: supplierEmail });
});

/* ── Delete: REMOVED (owner rule, 2026-08-11) ──────────────────────────────
   There was a DELETE /:id here that hard-purged a CANCELLED PC Order — the
   header, and by FK ON DELETE CASCADE every line with it. It is gone, and it
   must not come back.

   The owner's rule is 不可以删只可以 cancel — nothing is ever deleted, only
   cancelled. This was the same endpoint #1939 removed from purchase orders,
   copied into this module ("mirror PO", as the frontend hook said), and it was
   in fact WORSE than the PO one: the PO at least wrote an audit row before the
   purge, so something survived to say the document had existed. This one wrote
   nothing. A CANCELLED PC Order deleted here left no trace anywhere.

   Unlike the PO, a PC Order does NOT reach AutoCount — mig 0277 pins
   autocount_outbox.doc_type to SO / PO / DO / IV / GR / PI, and consignment
   purchasing is not in that vocabulary. So this is not the sync-divergence
   argument #1939 made. It is the plainer one: a PC Order commits the company to
   a supplier's goods held on consignment, and a purged one leaves no record
   that the commitment was ever made.

   CANCELLED already does everything the delete was used for. PATCH /:id/cancel
   above stamps cancelled_at, the order leaves every working list, and the
   downstream lock (pcoHasDownstream) already refuses to cancel one that has a
   PC Receive — so nothing needed deleting to stay consistent. The only thing
   delete added was the loss of the record.

   NOT touched, deliberately: the create-time rollback delete at :371. supabase-js
   has no transaction, so that compensating delete is the ONLY thing standing
   between a failed line insert and a headerless orphan document. It removes a
   document that never successfully existed; this endpoint removed one that did.

   The full classification of every delete on the SCM route surface is in
   docs/hard-delete-inventory.md. Check it before adding a DELETE handler. */
