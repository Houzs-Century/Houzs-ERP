
import { yymmFor } from '../../services/documentRefs';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { consignmentAudit, CONSIGNMENT_AUDIT_SPECS } from '../lib/consignment-audit';
import type { Env, Variables } from '../env';
import { qtyCapRefusal } from '../lib/qty-cap';
import { dateOrNull, coerceEmptyDates } from '../lib/date-coerce';
import { buildVariantSummary, computeVariantKey, type VariantAttrs } from '../shared';
import {
  orderSofaModuleRowsWithinBuilds,
  sortSoLinesByGroupRank,
} from '../shared/so-line-display';
import { writeMovements, defaultWarehouseId, resolveWarehouseLotBatches } from '../lib/inventory-movements';
import { withReversalRefs } from '../lib/reversal-pairing';
import { reconcileUncostedAfterIn } from '../lib/oversell-retrocost';
import { paginateAll, chunkIn, readAllIn } from '../lib/paginate-all';
import { mintMonthlyDocNo, insertWithDocNoRetry } from '../lib/doc-no';
import { todayMyt } from '../lib/my-time';
import { enrichLinesWithFabricSupplierCode } from '../lib/fabric-supplier-code';
import { assertSourceLinesInCompany } from '../lib/ref-in-company';
import { recomputePcoReceived } from './purchase-consignment-receives';
import { scopeToCompany, activeCompanyId, stampCompany, companyDocPrefix,
  requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY,
  isCrossCompanySource, crossCompanyConversionBlocked } from '../lib/companyScope';
import { unlinkedEditRefusal } from '../lib/unlinked-line-edit-guard';
import { foldTargetsIntoOwnBuckets, stockBucketKeyResolver } from '../lib/stock-bucket-key';

export const purchaseConsignmentReturns = new Hono<{ Bindings: Env; Variables: Variables }>();
purchaseConsignmentReturns.use('*', supabaseAuth);
purchaseConsignmentReturns.use('*', consignmentAudit(CONSIGNMENT_AUDIT_SPECS.PC_RETURN));

async function resyncPcReturnInventory(sb: any, returnId: string, performedBy: string | null): Promise<string[]> {
  const { data: header } = await sb.from('purchase_consignment_returns')
    .select('return_number, status, pc_receive_id, company_id').eq('id', returnId).maybeSingle();
  if (!header) return [];
  const status = ((header as { status: string | null }).status ?? '').toUpperCase();
  const returnNo = (header as { return_number: string }).return_number ?? returnId;
  const cancelled = status === 'CANCELLED';

  let headerWh: string | null = null;
  if ((header as { pc_receive_id: string | null }).pc_receive_id) {
    const { data: rcv } = await sb.from('purchase_consignment_receives')
      .select('warehouse_id').eq('id', (header as { pc_receive_id: string }).pc_receive_id).maybeSingle();
    headerWh = (rcv as { warehouse_id: string | null } | null)?.warehouse_id ?? null;
  }
  const fallbackWh = headerWh
    ?? (await defaultWarehouseId(sb, (header as { company_id?: number | null }).company_id ?? undefined));

  type Bucket = { warehouse_id: string; item_code: string; variant_key: string; product_name: string | null; qty: number; batch_no: string | null };
  const targetByBucket = new Map<string, Bucket>();
  if (!cancelled) {
    const { data: lines } = await sb.from('purchase_consignment_return_items')
      .select('pc_receive_item_id, item_code, material_name, qty_returned, item_group, variants')
      .eq('purchase_consignment_return_id', returnId);
    const lineList = ((lines ?? []) as Array<{
      pc_receive_item_id: string | null; item_code: string; material_name: string | null;
      qty_returned: number | null; item_group: string | null; variants: unknown;
    }>);

    const recvItemIds = [...new Set(lineList.map((l) => l.pc_receive_item_id).filter((x): x is string => !!x))];
    const whByRecvItem = new Map<string, string | null>();
    if (recvItemIds.length) {
      const { data: ri } = await sb.from('purchase_consignment_receive_items')
        .select('id, pc_receive_id').in('id', recvItemIds);
      const riRows = (ri ?? []) as Array<{ id: string; pc_receive_id: string }>;
      const recvIds = [...new Set(riRows.map((r) => r.pc_receive_id).filter(Boolean))];
      const { data: recvs } = recvIds.length
        ? await sb.from('purchase_consignment_receives').select('id, warehouse_id').in('id', recvIds)
        : { data: [] };
      const whByRecv = new Map(((recvs ?? []) as Array<{ id: string; warehouse_id: string | null }>).map((r) => [r.id, r.warehouse_id]));
      for (const r of riRows) whByRecvItem.set(r.id, whByRecv.get(r.pc_receive_id) ?? null);
    }

    const allWh = [...new Set(lineList.map((l) => (l.pc_receive_item_id ? whByRecvItem.get(l.pc_receive_item_id) : null) ?? fallbackWh).filter((x): x is string => !!x))];
    const batchByWh = new Map<string, Map<string, string | null>>();
    for (const wh of allWh) batchByWh.set(wh, await resolveWarehouseLotBatches(sb, wh));

    const keyOf = await stockBucketKeyResolver(sb, (header as { company_id?: number | null }).company_id ?? null,
      (lineList).map((it) => ({ item_code: it.item_code, item_group: it.item_group ?? null, variants: it.variants ?? null, warehouse_id: (it.pc_receive_item_id ? whByRecvItem.get(it.pc_receive_item_id) : null) ?? fallbackWh ?? null })));
    for (const it of lineList) {
      const qty = Number(it.qty_returned ?? 0);
      if (qty <= 0) continue;
      const wh = (it.pc_receive_item_id ? whByRecvItem.get(it.pc_receive_item_id) : null) ?? fallbackWh;
      if (!wh) continue;
      const vk = keyOf({ item_code: it.item_code, item_group: it.item_group ?? null, variants: it.variants ?? null, warehouse_id: (it.pc_receive_item_id ? whByRecvItem.get(it.pc_receive_item_id) : null) ?? fallbackWh ?? null });
      const batch = batchByWh.get(wh)?.get(`${it.item_code}::${vk}`) ?? null;
      const k = `${wh}::${it.item_code}::${vk}::${batch ?? ''}`;
      const cur = targetByBucket.get(k);
      if (cur) cur.qty += qty;
      else targetByBucket.set(k, { warehouse_id: wh, item_code: it.item_code, variant_key: vk, product_name: it.material_name, qty, batch_no: batch });
    }
  }

  const { data: movs } = await sb.from('inventory_movements')
    .select('movement_type, warehouse_id, item_code, variant_key, batch_no, qty, total_cost_sen, product_name')
    .eq('source_doc_id', returnId)
    .in('source_doc_type', ['PC_RETURN', 'STOCK_TRANSFER']);
  type Agg = { out_qty: number; in_qty: number; out_total_cost: number; product_name: string | null };
  const aggByBucket = new Map<string, Agg>();
  for (const m of (movs ?? []) as Array<{ movement_type: string; warehouse_id: string; item_code: string; variant_key: string | null; batch_no?: string | null; qty: number; total_cost_sen: number | null; product_name: string | null }>) {
    const k = `${m.warehouse_id}::${m.item_code}::${m.variant_key ?? ''}::${m.batch_no ?? ''}`;
    let a = aggByBucket.get(k);
    if (!a) { a = { out_qty: 0, in_qty: 0, out_total_cost: 0, product_name: m.product_name }; aggByBucket.set(k, a); }
    if (m.movement_type === 'OUT') { a.out_qty += Number(m.qty ?? 0); a.out_total_cost += Number(m.total_cost_sen ?? 0); }
    else if (m.movement_type === 'IN') a.in_qty += Number(m.qty ?? 0);
    if (!a.product_name) a.product_name = m.product_name;
  }

  type MovOut = Parameters<typeof writeMovements>[1][number];
  const writes: MovOut[] = [];
  const pcReturnEmitted = new Set<string>();
  foldTargetsIntoOwnBuckets(targetByBucket, aggByBucket.keys(), (header as { company_id?: number | null }).company_id ?? null);
  for (const k of new Set<string>([...targetByBucket.keys(), ...aggByBucket.keys()])) {
    const t = targetByBucket.get(k);
    const a = aggByBucket.get(k) ?? { out_qty: 0, in_qty: 0, out_total_cost: 0, product_name: null };
    const delta = (t?.qty ?? 0) - (a.out_qty - a.in_qty);
    if (delta === 0) continue;
    const [wh, pc, vk, batchSeg] = k.split('::');
    const batch_no = batchSeg || null;
    const pname = t?.product_name ?? a.product_name ?? null;
    if (delta > 0) {
      const neverMoved = a.out_qty === 0 && a.in_qty === 0;
      const usePcReturn = neverMoved && !pcReturnEmitted.has(`${pc}::${vk}`);
      if (usePcReturn) pcReturnEmitted.add(`${pc}::${vk}`);
      writes.push({
        movement_type: 'OUT', warehouse_id: wh ?? '', item_code: pc ?? '', variant_key: vk ?? '', product_name: pname,
        qty: delta,
        source_doc_type: usePcReturn ? 'PC_RETURN' : 'STOCK_TRANSFER',
        source_doc_id: returnId, source_doc_no: returnNo,
        ...(batch_no ? { batch_no } : {}),
        performed_by: performedBy,
        notes: usePcReturn ? 'Consignment goods returned to supplier — stock out' : 'PC Return resync: line qty increased / added.',
      });
    } else {
      const unitCost = a.out_qty > 0 ? Math.round(a.out_total_cost / a.out_qty) : 0;
      writes.push({
        movement_type: 'IN', warehouse_id: wh ?? '', item_code: pc ?? '', variant_key: vk ?? '', product_name: pname,
        qty: -delta, unit_cost_sen: unitCost,
        source_doc_type: 'STOCK_TRANSFER',
        source_doc_id: returnId, source_doc_no: cancelled ? `${returnNo}-CANCEL` : returnNo,
        ...(batch_no ? { batch_no } : {}),
        performed_by: performedBy,
        notes: cancelled ? 'PC Return cancelled — stock back IN' : 'PC Return resync: line qty reduced / deleted.',
      });
    }
  }

  if (writes.length === 0) return [];
  const resyncCompanyId = (header as { company_id?: number | null }).company_id ?? null;
  const paired = await withReversalRefs(sb, writes, { sourceDocTypes: ['PC_RETURN', 'STOCK_TRANSFER'], docId: returnId, companyId: resyncCompanyId });
  if (!paired.ok) return [paired.reason];
  const res = await writeMovements(sb, paired.rows, resyncCompanyId);
  if (res.ok) await reconcileUncostedAfterIn(sb, paired.rows, performedBy);
  try {
    const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
    await recomputeAllocationAfterSave(sb, 'purchase-consignment-return');
  } catch { }
  return res.ok ? [] : [res.reason ?? 'PC return inventory resync failed'];
}

const HEADER =
  'id, return_number, pc_order_id, pc_receive_id, supplier_id, return_date, ' +
  'reason, status, posted_at, completed_at, credit_note_ref, refund_sen, ' +
  'notes, created_at, created_by, updated_at, supplier_replaces';
const ITEM =
  'id, purchase_consignment_return_id, pc_receive_item_id, material_kind, item_code, ' +
  'material_name, qty_returned, unit_price_sen, line_refund_sen, reason, notes, ' +
  'item_group, variants, created_at';

const nextNum = async (sb: any, c: any): Promise<string> => {
  const yymm = yymmFor();
  const p = companyDocPrefix(c);
  return mintMonthlyDocNo(sb, 'purchase_consignment_returns', 'return_number', `${p}PCT-${yymm}`);
};

async function recomputePcReturnTotals(sb: any, prId: string) {
  const { data: items, error: itemsErr } = await sb.from('purchase_consignment_return_items')
    .select('line_refund_sen')
    .eq('purchase_consignment_return_id', prId);
  if (itemsErr) {
    /* eslint-disable-next-line no-console */
    console.error('[pcret-recompute] item read failed — header left unchanged:', prId, itemsErr.message);
    return;
  }
  const refund = (items ?? []).reduce((s: number, r: any) => s + (r.line_refund_sen ?? 0), 0);
  const { error: updErr } = await sb.from('purchase_consignment_returns').update({
    refund_sen: refund,
    updated_at: new Date().toISOString(),
  }).eq('id', prId);
  if (updErr) {
    /* eslint-disable-next-line no-console */
    console.error('[pcret-recompute] header update failed — refund left STALE:', prId, updErr.message);
  }
}

/** Recounts one PC Receive line's returned_qty / returned_closed_qty from its live returns, then its PC Order. */
export async function adjustPcReceiveReturnedQty(sb: any, receiveItemId: string, _delta?: number) {
  if (!receiveItemId) return;
  const { data: prLines } = await sb.from('purchase_consignment_return_items')
    .select('qty_returned, purchase_consignment_return_id')
    .eq('pc_receive_item_id', receiveItemId);
  const rows = (prLines ?? []) as Array<{ qty_returned: number; purchase_consignment_return_id: string }>;
  const prIds = [...new Set(rows.map((r) => r.purchase_consignment_return_id).filter(Boolean))];
  const cancelled = new Set<string>();
  const noReplacement = new Set<string>();
  if (prIds.length > 0) {
    const { data: prs, error: prsErr } = await sb.from('purchase_consignment_returns').select('id, status, supplier_replaces').in('id', prIds);
    if (prsErr) {
      console.error('[pcret-recount] return status read failed — returned_qty left unchanged:', receiveItemId, prsErr.message);
      return;
    }
    for (const p of (prs ?? []) as Array<{ id: string; status: string | null; supplier_replaces: boolean | null }>) {
      if ((p.status ?? '').toUpperCase() === 'CANCELLED') cancelled.add(p.id);
      else if (p.supplier_replaces !== true) noReplacement.add(p.id);
    }
  }
  let returned = 0;
  let closed = 0;
  for (const r of rows) {
    if (cancelled.has(r.purchase_consignment_return_id)) continue;
    returned += Number(r.qty_returned ?? 0);
    if (noReplacement.has(r.purchase_consignment_return_id)) closed += Number(r.qty_returned ?? 0);
  }

  const { data: gi } = await sb.from('purchase_consignment_receive_items')
    .select('qty_accepted, pc_order_item_id').eq('id', receiveItemId).maybeSingle();
  if (!gi) return;
  const accepted = (gi as { qty_accepted: number }).qty_accepted ?? 0;
  const next = Math.min(accepted, Math.max(0, returned));
  const nextClosed = Math.min(next, Math.max(0, closed));
  await sb.from('purchase_consignment_receive_items').update({ returned_qty: next, returned_closed_qty: nextClosed }).eq('id', receiveItemId);
  const pcoItemId = (gi as { pc_order_item_id: string | null }).pc_order_item_id;
  if (pcoItemId) await recomputePcoReceived(sb, [pcoItemId]);
}

purchaseConsignmentReturns.get('/', async (c) => {
  const sb = c.get('supabase');
  let q = sb.from('purchase_consignment_returns')
    .select(`${HEADER}, supplier:suppliers(id, code, name), purchase_consignment_order:purchase_consignment_orders(id, pc_number), pc_receive:purchase_consignment_receives(id, receive_number)`)
    .order('return_date', { ascending: false })
    .limit(300);
  const status = c.req.query('status'); if (status) q = q.eq('status', status);
  const supplierId = c.req.query('supplierId'); if (supplierId) q = q.eq('supplier_id', supplierId);
  q = scopeToCompany(q, c);
  const { data, error } = await q;
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  return c.json({ purchaseReturns: data ?? [] });
});

purchaseConsignmentReturns.get('/returnable-receive-lines', async (c) => {
  const sb = c.get('supabase');
  const { data: receives, error: rErr } = await paginateAll((from, to) => scopeToCompany(
    sb
      .from('purchase_consignment_receives')
      .select('id, receive_number, supplier_id, status, supplier:suppliers(id, code, name)'),
    c,
  )
    .neq('status', 'CANCELLED')
    .order('receive_number', { ascending: false }).order('id')
    .range(from, to));
  if (rErr) return c.json({ error: 'load_failed', reason: rErr.message }, 500);
  const recvList = (receives ?? []) as Array<{ id: string; receive_number: string; supplier_id: string | null; supplier?: { name?: string | null } | null }>;
  if (recvList.length === 0) return c.json({ lines: [] });
  const recvById = new Map(recvList.map((r) => [r.id, r]));
  const recvIds = recvList.map((r) => r.id);

  const { data: items, error: iErr } = await chunkIn<Record<string, unknown>>(recvIds, (batch, from, to) => sb
    .from('purchase_consignment_receive_items')
    .select('id, pc_receive_id, material_kind, item_code, material_name, item_group, description, uom, qty_accepted, returned_qty, unit_price_sen, variants')
    .in('pc_receive_id', batch).order('created_at').order('id')
    .range(from, to));
  if (iErr) return c.json({ error: 'load_failed', reason: iErr.message }, 500);
  const itemList = (items ?? []) as Array<Record<string, unknown>>;

  const lines = itemList.map((it) => {
    const r = recvById.get(it.pc_receive_id as string);
    const accepted = Number(it.qty_accepted ?? 0);
    const returned = Number(it.returned_qty ?? 0);
    return {
      receiveItemId: it.id as string,
      pcReceiveId: it.pc_receive_id as string,
      receiveNumber: r?.receive_number ?? '',
      supplierId: r?.supplier_id ?? null,
      supplierName: r?.supplier?.name ?? null,
      materialKind: (it.material_kind as string) ?? 'OTHER',
      itemCode: it.item_code as string,
      materialName: (it.material_name as string) ?? '',
      itemGroup: (it.item_group as string | null) ?? null,
      description: (it.description as string | null) ?? null,
      uom: (it.uom as string | null) ?? null,
      accepted,
      returned,
      remaining: accepted - returned,
      unitPriceSen: Number(it.unit_price_sen ?? 0),
      variants: it.variants ?? null,
    };
  }).filter((l) => l.remaining > 0);

  return c.json({ lines });
});

purchaseConsignmentReturns.get('/:id', async (c) => {
  const sb = c.get('supabase'); const id = c.req.param('id');
  const [h, i] = await Promise.all([
    scopeToCompany(sb.from('purchase_consignment_returns')
      .select(`${HEADER}, supplier:suppliers(id, code, name, contact_person, phone, email, email2, email3, address), purchase_consignment_order:purchase_consignment_orders(id, pc_number), pc_receive:purchase_consignment_receives(id, receive_number)`)
      .eq('id', id), c).maybeSingle(),
    sb.from('purchase_consignment_return_items').select(ITEM).eq('purchase_consignment_return_id', id).order('created_at'),
  ]);
  if (h.error) return c.json({ error: 'load_failed', reason: h.error.message }, 500);
  if (!h.data) return c.json({ error: 'not_found' }, 404);
  type PctItemRow = Record<string, unknown> & { id: string; item_code: string };
  const items = orderSofaModuleRowsWithinBuilds(
    sortSoLinesByGroupRank(
      ((i.data ?? []) as unknown as Array<Record<string, unknown> & { id: string; item_code: string }>)
        .map((it): PctItemRow => ({ ...it, item_code: it.item_code })),
      (r) => r.item_group as string | null | undefined,
    ),
  );
  // Stamp each line's supplier fabric code so the on-screen line reads
  // "BF-01 (PC151-01)" — same READ enrichment as the SO/PO/DO/SI details
  // (owner 2026-07-24). ONE batched query; fail-soft.
  await enrichLinesWithFabricSupplierCode(sb, c, items);
  return c.json({ purchaseReturn: h.data, items });
});

purchaseConsignmentReturns.get('/:id/linked', async (c) => {
  const sb = c.get('supabase'); const id = c.req.param('id');
  const { data, error } = await scopeToCompany(sb
    .from('purchase_consignment_returns')
    .select(`
      id,
      pc_receive:purchase_consignment_receives(id, receive_number),
      purchase_consignment_order:purchase_consignment_orders(id, pc_number)
    `)
    .eq('id', id), c)
    .maybeSingle();
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  if (!data) return c.json({ error: 'not_found' }, 404);
  const raw = data as unknown as {
    pc_receive?: { id: string; receive_number: string } | Array<{ id: string; receive_number: string }> | null;
    purchase_consignment_order?: { id: string; pc_number: string } | Array<{ id: string; pc_number: string }> | null;
  };
  const receive: { id: string; receive_number: string } | null =
    Array.isArray(raw.pc_receive) ? (raw.pc_receive[0] ?? null) : (raw.pc_receive ?? null);
  const pco: { id: string; pc_number: string } | null =
    Array.isArray(raw.purchase_consignment_order) ? (raw.purchase_consignment_order[0] ?? null) : (raw.purchase_consignment_order ?? null);
  return c.json({ pcReceive: receive, purchaseConsignmentOrder: pco });
});

purchaseConsignmentReturns.post('/', async (c) => {
  /* company-scope: the source PC Receive named in the body is refused when it
     belongs to another company (isCrossCompanySource, below); the only by-id
     write is this handler's own rollback. Verified 2026-08-13. */
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (body.status === 'DRAFT') return c.json({ error: 'draft_status_not_supported', message: 'Consignment returns post immediately on create.' }, 400);
  if (!body.supplierId) return c.json({ error: 'supplier_required' }, 400);
  const items = body.items as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(items) || !items.length) return c.json({ error: 'items_required' }, 400);

  const sb = c.get('supabase'); const user = c.get('user');

  if (body.pcReceiveId) {
    const { data: srcRecv, error: srcRecvErr } = await sb.from('purchase_consignment_receives')
      .select('receive_number, company_id').eq('id', body.pcReceiveId as string).maybeSingle();
    if (srcRecvErr) return c.json({ error: 'lookup_failed', reason: srcRecvErr.message }, 500);
    const src = srcRecv as { receive_number?: string | null; company_id?: number | null } | null;
    if (src && isCrossCompanySource(src.company_id, c)) {
      return c.json(crossCompanyConversionBlocked(src.receive_number ?? null, src.company_id, c), 409);
    }
  }

  const preReceiveItemIds = [...new Set(items
    .map((it) => (it.pcReceiveItemId as string | undefined) ?? null)
    .filter((x): x is string => !!x))];
  const remainingByReceiveItem = new Map<string, number>();
  if (preReceiveItemIds.length > 0) {
    const xl = await assertSourceLinesInCompany(sb, c, 'purchase_consignment_receive_items', preReceiveItemIds);
    if (!xl.ok) return c.json(xl.body, xl.status);
    const { data: giRows } = await sb.from('purchase_consignment_receive_items')
      .select('id, qty_accepted, returned_qty').in('id', preReceiveItemIds);
    for (const r of (giRows ?? []) as Array<{ id: string; qty_accepted: number; returned_qty: number }>) {
      remainingByReceiveItem.set(r.id, Math.max(0, (r.qty_accepted ?? 0) - (r.returned_qty ?? 0)));
    }
  }
  for (const it of items) {
    const receiveItemId = (it.pcReceiveItemId as string | undefined) ?? null;
    if (receiveItemId && remainingByReceiveItem.has(receiveItemId)) {
      const requested = Number(it.qtyReturned ?? 0);
      const remaining = remainingByReceiveItem.get(receiveItemId) as number;
      if (requested > remaining) {
        return c.json({ error: 'qty_exceeds_remaining', requested, remaining, itemCode: it.itemCode ?? null }, 409);
      }
    }
  }

  let totalRefund = 0;
  const itemRows = items.map((it) => {
    const receiveItemId = (it.pcReceiveItemId as string | undefined) ?? null;
    const qty = Number(it.qtyReturned ?? 0);
    const unit = Number(it.unitPriceSen ?? 0);
    const lineRefund = qty * unit;
    totalRefund += lineRefund;
    return {
      pc_receive_item_id: receiveItemId,
      material_kind: it.materialKind,
      item_code: it.itemCode,
      material_name: it.materialName,
      qty_returned: qty,
      unit_price_sen: unit,
      line_refund_sen: lineRefund,
      reason: (it.reason as string | undefined) ?? null,
      notes: (it.notes as string | undefined) ?? null,
      item_group: (it.itemGroup as string | null | undefined) ?? null,
      variants: (it.variants as Record<string, unknown> | null | undefined) ?? null,
      description2: buildVariantSummary(
        String((it.itemGroup as string | null | undefined) ?? ''),
        (it.variants as Record<string, unknown> | null | undefined) ?? null,
      ) || null,
    };
  }).filter((r) => Number(r.qty_returned) > 0);

  if (itemRows.length === 0) {
    return c.json({ error: 'no_returnable_qty', message: 'No line in this request carries a quantity to return. Enter a quantity above zero on at least one line.' }, 400);
  }

  const pcOrderId = (body.pcOrderId as string | undefined) ?? null;
  const pcReceiveId = (body.pcReceiveId as string | undefined) ?? null;
  const { data: header, error: hErr } = await insertWithDocNoRetry<{ id: string; return_number: string }>(
    () => nextNum(sb, c),
    (returnNumber) => sb.from('purchase_consignment_returns').insert({
    company_id: activeCompanyId(c),
    return_number: returnNumber,
    pc_order_id: pcOrderId,
    pc_receive_id: pcReceiveId,
    supplier_id: body.supplierId,
    return_date: dateOrNull(body.returnDate) ?? todayMyt(),
    reason: (body.reason as string | undefined) ?? null,
    refund_sen: totalRefund,
    notes: (body.notes as string | undefined) ?? null,
    supplier_replaces: body.supplierReplaces === true,
    status: 'POSTED',
    posted_at: new Date().toISOString(),
    created_by: user.id,
  }).select(HEADER).single(),
  );
  if (hErr) return c.json({ error: 'insert_failed', reason: hErr.message }, 500);
  const h = header as unknown as { id: string; return_number: string };

  const rowsWithId = itemRows.map((r) => ({ ...r, purchase_consignment_return_id: h.id }));
  const { error: iErr } = await sb.from('purchase_consignment_return_items').insert(stampCompany(rowsWithId, c));
  if (iErr) {
    await sb.from('purchase_consignment_returns').delete().eq('id', h.id);
    return c.json({ error: 'items_insert_failed', reason: iErr.message }, 500);
  }

  for (const r of itemRows) {
    if (r.pc_receive_item_id) await adjustPcReceiveReturnedQty(sb, r.pc_receive_item_id, Number(r.qty_returned));
  }

  try { await resyncPcReturnInventory(sb, h.id, user.id); } catch { }

  return c.json({ id: h.id, returnNumber: h.return_number }, 201);
});

export const createPcReturnFromPcReceivesHandler = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  /* company-scope: both source reads below are SCOPED, so another company's PC
     Receive is not visible here at all; the by-id write is this handler's own
     rollback. */
  const sb = c.get('supabase'); const user = c.get('user');
  let body: { pcReceiveIds?: string[]; reason?: string; notes?: string; supplierReplaces?: boolean };
  try { body = (await c.req.json()) as typeof body; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const receiveIds = body.pcReceiveIds ?? [];
  if (receiveIds.length === 0) return c.json({ error: 'pc_receive_ids_required' }, 400);

  const { data: receives, error: recvErr } = await scopeToCompany(sb.from('purchase_consignment_receives')
    .select('id, receive_number, supplier_id, purchase_consignment_order_id, status, company_id')
    .in('id', receiveIds), c);
  if (recvErr) return c.json({ error: 'load_failed', reason: recvErr.message }, 500);
  const recvList = (receives ?? []) as Array<{ id: string; receive_number: string; supplier_id: string; purchase_consignment_order_id: string | null; status: string; company_id?: number | null }>;
  if (recvList.length === 0) return c.json({ error: 'pc_receives_not_found' }, 404);

  const notPosted = recvList.filter((g) => g.status !== 'POSTED');
  if (notPosted.length > 0) {
    return c.json({ error: 'not_all_posted', message: `These receives are not POSTED: ${notPosted.map((g) => g.receive_number).join(', ')}` }, 400);
  }
  const supplierIds = new Set(recvList.map((g) => g.supplier_id));
  if (supplierIds.size > 1) {
    return c.json({ error: 'mixed_suppliers', message: 'All selected receives must be from the same supplier' }, 400);
  }
  const supplierId = [...supplierIds][0]!;

  const { data: items, error: itemsErr } = await readAllIn(receiveIds, (batch, from, to) => scopeToCompany(sb.from('purchase_consignment_receive_items')
    .select('id, pc_receive_id, material_kind, item_code, material_name, qty_accepted, qty_rejected, returned_qty, rejection_reason, unit_price_sen, item_group, variants, description, description2, uom')
    .in('pc_receive_id', batch)
    .gt('qty_rejected', 0), c).order('created_at').order('id').range(from, to));
  if (itemsErr) return c.json({ error: 'load_failed', reason: itemsErr.message }, 500);
  const rejectedItems = ((items ?? []) as Array<{
    id: string; pc_receive_id: string; material_kind: string; item_code: string; material_name: string;
    qty_accepted: number; qty_rejected: number; returned_qty: number; rejection_reason: string | null; unit_price_sen: number;
    item_group: string | null; variants: Record<string, unknown> | null; description: string | null; description2: string | null; uom: string | null;
  }>)
    .map((it) => {
      const remaining = (it.qty_accepted ?? 0) - (it.returned_qty ?? 0);
      return { ...it, _qty: Math.min(it.qty_rejected ?? 0, Math.max(0, remaining)) };
    })
    .filter((it) => it._qty > 0);
  if (rejectedItems.length === 0) {
    return c.json({ error: 'no_rejected_qty', message: 'None of the selected receives have remaining rejected qty to return' }, 400);
  }

  const recvNumbersJoined = recvList.map((g) => g.receive_number).join(', ');
  const totalRefund = rejectedItems.reduce((s, it) => s + (it._qty * it.unit_price_sen), 0);

  const primaryReceiveId = recvList[0]!.id;
  const { data: header, error: hErr } = await insertWithDocNoRetry<{ id: string; return_number: string }>(
    () => nextNum(sb, c),
    (returnNumber) => sb.from('purchase_consignment_returns').insert({
    company_id: activeCompanyId(c),
    return_number: returnNumber,
    pc_order_id: recvList[0]!.purchase_consignment_order_id,
    pc_receive_id: primaryReceiveId,
    supplier_id: supplierId,
    return_date: todayMyt(),
    reason: body.reason ?? `Batch from ${recvList.length} receives: ${recvNumbersJoined}`,
    refund_sen: totalRefund,
    notes: body.notes ?? null,
    supplier_replaces: body.supplierReplaces === true,
    status: 'POSTED',
    posted_at: new Date().toISOString(),
    created_by: user.id,
  }).select('id, return_number').single(),
  );
  if (hErr) return c.json({ error: 'insert_failed', reason: hErr.message }, 500);
  const h = header as unknown as { id: string; return_number: string };

  const rows = rejectedItems.map((it) => ({
    purchase_consignment_return_id: h.id,
    pc_receive_item_id: it.id,
    material_kind: it.material_kind,
    item_code: it.item_code,
    material_name: it.material_name,
    qty_returned: it._qty,
    unit_price_sen: it.unit_price_sen,
    line_refund_sen: it._qty * it.unit_price_sen,
    reason: it.rejection_reason,
    item_group: it.item_group,
    variants: it.variants,
    description: it.description,
    description2: it.description2 ?? (buildVariantSummary(String(it.item_group ?? ''), it.variants ?? null) || null),
    uom: it.uom ?? 'UNIT',
  }));
  const { error: iErr } = await sb.from('purchase_consignment_return_items').insert(stampCompany(rows, c));
  if (iErr) { await sb.from('purchase_consignment_returns').delete().eq('id', h.id); return c.json({ error: 'items_insert_failed', reason: iErr.message }, 500); }

  for (const it of rejectedItems) {
    await adjustPcReceiveReturnedQty(sb, it.id, it._qty);
  }

  try { await resyncPcReturnInventory(sb, h.id, user.id); } catch { }

  return c.json({ id: h.id, returnNumber: h.return_number, pcReceiveCount: recvList.length, lineCount: rejectedItems.length }, 201);
};
purchaseConsignmentReturns.post('/from-pc-receives', createPcReturnFromPcReceivesHandler);

export const createPcReturnFromPcReceiveHandler = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  /* company-scope: both source reads below are SCOPED, so another company's PC
     Receive is not visible here at all; the remaining by-id statements read that
     receive's own lines and roll back this handler's own header. */
  const sb = c.get('supabase'); const user = c.get('user');
  let body: { pcReceiveId?: string; reason?: string; notes?: string; supplierReplaces?: boolean };
  try { body = (await c.req.json()) as typeof body; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const receiveId = body.pcReceiveId;
  if (!receiveId) return c.json({ error: 'pc_receive_id_required' }, 400);

  const { data: receive, error: recvErr } = await scopeToCompany(sb.from('purchase_consignment_receives')
    .select('id, receive_number, supplier_id, purchase_consignment_order_id, status, company_id')
    .eq('id', receiveId), c).maybeSingle();
  if (recvErr) return c.json({ error: 'load_failed', reason: recvErr.message }, 500);
  if (!receive) return c.json({ error: 'pc_receive_not_found' }, 404);
  const g = receive as { id: string; receive_number: string; supplier_id: string; purchase_consignment_order_id: string | null; status: string; company_id?: number | null };
  if (g.status !== 'POSTED') return c.json({ error: 'pc_receive_not_posted', status: g.status }, 409);

  const { data: items } = await scopeToCompany(sb.from('purchase_consignment_receive_items')
    .select('id, material_kind, item_code, material_name, qty_accepted, qty_rejected, returned_qty, rejection_reason, unit_price_sen, item_group, variants, description, description2, uom')
    .eq('pc_receive_id', receiveId)
    .gt('qty_accepted', 0), c);
  const allLines = ((items ?? []) as Array<{
    id: string; material_kind: string; item_code: string; material_name: string;
    qty_accepted: number; qty_rejected: number; returned_qty: number; rejection_reason: string | null; unit_price_sen: number;
    item_group: string | null; variants: Record<string, unknown> | null; description: string | null; description2: string | null; uom: string | null;
  }>);
  const lines = allLines
    .map((it) => ({ ...it, _remaining: (it.qty_accepted ?? 0) - (it.returned_qty ?? 0) }))
    .filter((it) => it._remaining > 0);
  if (lines.length === 0) return c.json({ error: 'nothing_to_return', message: 'No returnable lines came back for this receive. Open it and check its returned balance before treating it as returned in full.' }, 400);

  const totalRefund = lines.reduce((s, it) => s + (it._remaining * it.unit_price_sen), 0);

  const { data: header, error: hErr } = await insertWithDocNoRetry<{ id: string; return_number: string }>(
    () => nextNum(sb, c),
    (returnNumber) => sb.from('purchase_consignment_returns').insert({
    company_id: activeCompanyId(c),
    return_number: returnNumber,
    pc_order_id: g.purchase_consignment_order_id,
    pc_receive_id: g.id,
    supplier_id: g.supplier_id,
    return_date: todayMyt(),
    reason: body.reason ?? `From ${g.receive_number}`,
    refund_sen: totalRefund,
    notes: body.notes ?? null,
    supplier_replaces: body.supplierReplaces === true,
    status: 'POSTED',
    posted_at: new Date().toISOString(),
    created_by: user.id,
  }).select('id, return_number').single(),
  );
  if (hErr) return c.json({ error: 'insert_failed', reason: hErr.message }, 500);
  const h = header as unknown as { id: string; return_number: string };

  const rows = lines.map((it) => ({
    purchase_consignment_return_id: h.id,
    pc_receive_item_id: it.id,
    material_kind: it.material_kind,
    item_code: it.item_code,
    material_name: it.material_name,
    qty_returned: it._remaining,
    unit_price_sen: it.unit_price_sen,
    line_refund_sen: it._remaining * it.unit_price_sen,
    reason: it.rejection_reason,
    item_group: it.item_group,
    variants: it.variants,
    description: it.description,
    description2: it.description2 ?? (buildVariantSummary(String(it.item_group ?? ''), it.variants ?? null) || null),
    uom: it.uom ?? 'UNIT',
  }));
  const { error: iErr } = await sb.from('purchase_consignment_return_items').insert(stampCompany(rows, c));
  if (iErr) { await sb.from('purchase_consignment_returns').delete().eq('id', h.id); return c.json({ error: 'items_insert_failed', reason: iErr.message }, 500); }

  for (const it of lines) {
    await adjustPcReceiveReturnedQty(sb, it.id, it._remaining);
  }

  await recomputePcReturnTotals(sb, h.id);

  try { await resyncPcReturnInventory(sb, h.id, user.id); } catch { }

  return c.json({ id: h.id, returnNumber: h.return_number }, 201);
};
purchaseConsignmentReturns.post('/from-pc-receive', createPcReturnFromPcReceiveHandler);

purchaseConsignmentReturns.patch('/:id/post', async (c) => {
  const sb = c.get('supabase'); const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data: cur } = await scopeToCompanyId(sb.from('purchase_consignment_returns').select('id, status, posted_at, return_number, pc_receive_id').eq('id', id), co.companyId).maybeSingle();
  if (!cur) return c.json(NOT_THIS_COMPANY, 404);
  const row = cur as { id: string; status: string; posted_at: string | null; return_number: string; pc_receive_id: string | null };
  if (row.status === 'POSTED' || row.status === 'COMPLETED') {
    return c.json({ purchaseConsignmentReturn: row });
  }
  return c.json({ error: 'cannot_post', message: `Cannot post a ${row.status} return.` }, 409);
});

purchaseConsignmentReturns.patch('/:id/complete', async (c) => {
  const sb = c.get('supabase'); const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { creditNoteRef?: string };
  try { body = (await c.req.json()) as typeof body; } catch { body = {}; }

  const { data: cur, error: readErr } = await scopeToCompanyId(sb.from('purchase_consignment_returns')
    .select('id').eq('id', id), co.companyId).maybeSingle();
  if (readErr) return c.json({ error: 'load_failed', reason: readErr.message }, 500);
  if (!cur) return c.json(NOT_THIS_COMPANY, 404);

  const updates: Record<string, unknown> = {
    status: 'COMPLETED',
    completed_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  if (body.creditNoteRef) updates.credit_note_ref = body.creditNoteRef;

  const { data, error } = await scopeToCompanyId(sb.from('purchase_consignment_returns').update(updates)
    .eq('id', id).eq('status', 'POSTED'), co.companyId).select('id, status, completed_at').maybeSingle();
  if (error) return c.json({ error: 'complete_failed', reason: error.message }, 500);
  if (!data) return c.json({ error: 'not_posted' }, 409);
  return c.json({ purchaseConsignmentReturn: data });
});

export const cancelPurchaseConsignmentReturnHandler = async (c: any) => {
  const sb = c.get('supabase'); const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);

  const { data: cur, error: readErr } = await scopeToCompanyId(sb.from('purchase_consignment_returns')
    .select('id, status, return_number, pc_receive_id')
    .eq('id', id), co.companyId).maybeSingle();
  if (readErr) return c.json({ error: 'load_failed', reason: readErr.message }, 500);
  if (!cur) return c.json(NOT_THIS_COMPANY, 404);
  const head = cur as { id: string; status: string; return_number: string; pc_receive_id: string | null };
  if (head.status === 'COMPLETED') return c.json({ error: 'cannot_cancel', message: 'Already completed' }, 409);
  if (head.status === 'CANCELLED') return c.json({ purchaseConsignmentReturn: { id, status: 'CANCELLED' } });

  const { data: updRow, error: updErr } = await scopeToCompanyId(sb.from('purchase_consignment_returns').update({
    status: 'CANCELLED', updated_at: new Date().toISOString(),
  }).eq('id', id).neq('status', 'CANCELLED').neq('status', 'COMPLETED'), co.companyId).select('id').maybeSingle();
  if (updErr) return c.json({ error: 'cancel_failed', reason: updErr.message }, 500);
  if (!updRow) {
    const { data: now } = await scopeToCompanyId(sb.from('purchase_consignment_returns').select('id, status').eq('id', id), co.companyId).maybeSingle();
    const st = (now as { status: string } | null)?.status;
    if (st === 'CANCELLED') return c.json({ purchaseConsignmentReturn: { id, status: 'CANCELLED' } });
    if (st === 'COMPLETED') return c.json({ error: 'cannot_cancel', message: 'Already completed' }, 409);
    return c.json({ error: 'cannot_cancel' }, 409);
  }

  try {
    const { data: relLines } = await sb.from('purchase_consignment_return_items')
      .select('qty_returned, pc_receive_item_id').eq('purchase_consignment_return_id', id);
    for (const l of (relLines ?? []) as Array<{ qty_returned: number; pc_receive_item_id: string | null }>) {
      if (l.pc_receive_item_id) await adjustPcReceiveReturnedQty(sb, l.pc_receive_item_id, -(l.qty_returned ?? 0));
    }
  } catch { }

  try {
    await resyncPcReturnInventory(sb, id, c.get('user')?.id ?? null);
  } catch (e) { /* eslint-disable-next-line no-console */ console.error('[pc-return] cancel reversal failed:', e); }

  return c.json({ purchaseConsignmentReturn: { id, status: 'CANCELLED' } });
};
purchaseConsignmentReturns.patch('/:id/cancel', cancelPurchaseConsignmentReturnHandler);


purchaseConsignmentReturns.patch('/:id', async (c) => {
  const id = c.req.param('id');
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const [from, to] of [
    ['supplierId', 'supplier_id'], ['returnDate', 'return_date'],
    ['reason', 'reason'], ['creditNoteRef', 'credit_note_ref'],
    ['notes', 'notes'],
  ] as const) {
    if (body[from] !== undefined) updates[to] = body[from];
  }
  coerceEmptyDates(updates);
  if (body.supplierReplaces !== undefined && typeof body.supplierReplaces !== 'boolean') {
    return c.json({ error: 'supplier_replaces_invalid', message: 'Supplier sends a replacement is Yes or No.' }, 400);
  }
  if (typeof body.supplierReplaces === 'boolean') updates.supplier_replaces = body.supplierReplaces;
  const { data, error } = await scopeToCompanyId(sb.from('purchase_consignment_returns').update(updates).eq('id', id), co.companyId).select(HEADER).maybeSingle();
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  if (!data) return c.json(NOT_THIS_COMPANY, 404);
  if (typeof body.supplierReplaces === 'boolean') {
    const { data: lines, error: linesErr } = await scopeToCompanyId(sb.from('purchase_consignment_return_items')
      .select('pc_receive_item_id').eq('purchase_consignment_return_id', id), co.companyId);
    if (linesErr) return c.json({ error: 'recount_failed', reason: linesErr.message, purchaseConsignmentReturn: data }, 500);
    for (const l of (lines ?? []) as Array<{ pc_receive_item_id: string | null }>) {
      if (l.pc_receive_item_id) await adjustPcReceiveReturnedQty(sb, l.pc_receive_item_id);
    }
  }
  return c.json({ purchaseConsignmentReturn: data });
});

async function pcReturnLineLock(sb: any, prId: string): Promise<{ error: string; message: string } | null> {
  const { data } = await sb.from('purchase_consignment_returns').select('status').eq('id', prId).maybeSingle();
  const st = (data as { status: string } | null)?.status;
  if (st === 'CANCELLED') return { error: 'pc_return_cancelled', message: 'This consignment return is cancelled — its lines can no longer be changed.' };
  if (st === 'COMPLETED') return { error: 'pc_return_completed', message: 'This consignment return is completed — its lines can no longer be changed.' };
  return null;
}

purchaseConsignmentReturns.post('/:id/items', async (c) => {
  const prId = c.req.param('id');
  let it: Record<string, unknown>;
  try { it = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!it.itemCode) return c.json({ error: 'item_code_required' }, 400);
  if (!it.materialName) return c.json({ error: 'material_name_required' }, 400);

  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data: parent } = await scopeToCompanyId(sb.from('purchase_consignment_returns').select('id').eq('id', prId), co.companyId).maybeSingle();
  if (!parent) return c.json(NOT_THIS_COMPANY, 404);
  { const lock = await pcReturnLineLock(sb, prId); if (lock) return c.json(lock, 409); }
  const qtyReturned = Number(it.qty ?? 1);
  const unitPriceSen = Number(it.unitPriceSen ?? 0);
  const lineRefund = qtyReturned * unitPriceSen;

  const receiveItemId = (it.pcReceiveItemId as string) ?? null;
  if (receiveItemId) {
    const xl = await assertSourceLinesInCompany(sb, c, 'purchase_consignment_receive_items', [receiveItemId]);
    if (!xl.ok) return c.json(xl.body, xl.status);
    const capLock = await qtyCapRefusal(sb, {
      table: 'purchase_consignment_receive_items', id: receiveItemId,
      capColumn: 'qty_accepted', drawnColumns: ['returned_qty'],
      requested: qtyReturned, what: 'PC Receive line',
    });
    if (capLock) return c.json(capLock, 409);
  }

  const row: Record<string, unknown> = {
    purchase_consignment_return_id: prId,
    pc_receive_item_id: receiveItemId,
    material_kind: (it.materialKind as string) ?? 'mfg_product',
    item_code: it.itemCode,
    material_name: it.materialName,
    qty_returned: qtyReturned,
    unit_price_sen: unitPriceSen,
    line_refund_sen: lineRefund,
    reason: (it.reason as string) ?? null,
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
  };
  const { data, error } = await sb.from('purchase_consignment_return_items').insert({ company_id: activeCompanyId(c), ...row }).select(ITEM).single();
  if (error) return c.json({ error: 'insert_failed', reason: error.message }, 500);

  if (receiveItemId) {
    const inserted = data as unknown as { id: string } | null;
    const { data: gi } = await sb.from('purchase_consignment_receive_items')
      .select('qty_accepted').eq('id', receiveItemId).maybeSingle();
    if (gi) {
      const cap = (gi as { qty_accepted: number }).qty_accepted ?? 0;
      const { data: sib } = await sb.from('purchase_consignment_return_items')
        .select('qty_returned, purchase_consignment_return_id').eq('pc_receive_item_id', receiveItemId);
      const sibRows = (sib ?? []) as Array<{ qty_returned: number; purchase_consignment_return_id: string }>;
      const prIds = [...new Set(sibRows.map((r) => r.purchase_consignment_return_id))];
      const cancelled = new Set<string>();
      if (prIds.length > 0) {
        const { data: prs } = await sb.from('purchase_consignment_returns').select('id, status').in('id', prIds);
        for (const p of (prs ?? []) as Array<{ id: string; status: string }>) {
          if (p.status === 'CANCELLED') cancelled.add(p.id);
        }
      }
      const liveReturned = sibRows
        .filter((r) => !cancelled.has(r.purchase_consignment_return_id))
        .reduce((s, r) => s + Number(r.qty_returned ?? 0), 0);
      if (liveReturned > cap && inserted?.id) {
        await sb.from('purchase_consignment_return_items').delete().eq('id', inserted.id);
        return c.json({ error: 'qty_exceeds_remaining', requested: qtyReturned, remaining: cap - (liveReturned - qtyReturned) }, 409);
      }
    }
  }

  if (receiveItemId) await adjustPcReceiveReturnedQty(sb, receiveItemId, qtyReturned);
  await recomputePcReturnTotals(sb, prId);
  try { await resyncPcReturnInventory(sb, prId, c.get('user')?.id ?? null); } catch { }

  return c.json({ item: data }, 201);
});

purchaseConsignmentReturns.patch('/:id/items/:itemId', async (c) => {
  const prId = c.req.param('id'); const itemId = c.req.param('itemId');
  let it: Record<string, unknown>;
  try { it = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  { const lock = await pcReturnLineLock(sb, prId); if (lock) return c.json(lock, 409); }

  const { data: prev } = await scopeToCompanyId(sb.from('purchase_consignment_return_items')
    .select('qty_returned, unit_price_sen, item_group, variants, pc_receive_item_id, item_code, material_name')
    .eq('id', itemId).eq('purchase_consignment_return_id', prId), co.companyId).maybeSingle();
  if (!prev) return c.json(NOT_THIS_COMPANY, 404);

  const prevQty = (prev as { qty_returned: number }).qty_returned;
  const receiveItemId = (prev as { pc_receive_item_id: string | null }).pc_receive_item_id ?? null;
  const qtyReturned = it.qty !== undefined ? Number(it.qty) : prevQty;
  const unit = it.unitPriceSen !== undefined ? Number(it.unitPriceSen) : (prev as { unit_price_sen: number }).unit_price_sen;
  const lineRefund = qtyReturned * unit;

  const updates: Record<string, unknown> = {
    qty_returned: qtyReturned,
    unit_price_sen: unit,
    line_refund_sen: lineRefund,
  };
  for (const [from, to] of [
    ['itemCode', 'item_code'], ['materialName', 'material_name'],
    ['itemGroup', 'item_group'], ['description', 'description'], ['uom', 'uom'],
    ['reason', 'reason'], ['notes', 'notes'],
    ['gapInches', 'gap_inches'], ['divanHeightInches', 'divan_height_inches'],
    ['divanPriceSen', 'divan_price_sen'], ['legHeightInches', 'leg_height_inches'],
    ['legPriceSen', 'leg_price_sen'], ['customSpecials', 'custom_specials'],
    ['lineSuffix', 'line_suffix'], ['specialOrderPriceSen', 'special_order_price_sen'],
    ['variants', 'variants'],
  ] as const) {
    if (it[from] !== undefined) updates[to] = it[from];
  }
  {
    const effGroup = (it.itemGroup ?? (prev as { item_group?: string }).item_group) as string | null | undefined;
    const effVariants = (it.variants ?? (prev as { variants?: unknown }).variants) as Record<string, unknown> | null | undefined;
    updates['description2'] = buildVariantSummary(String(effGroup ?? ''), effVariants ?? null) || null;
  }

  const delta = qtyReturned - prevQty;
  if (receiveItemId && delta !== 0) {
    const capLock = await qtyCapRefusal(sb, {
      table: 'purchase_consignment_receive_items', id: receiveItemId,
      capColumn: 'qty_accepted', drawnColumns: ['returned_qty'],
      requested: qtyReturned, ownPriorDraw: prevQty, what: 'PC Receive line',
    });
    if (capLock) return c.json(capLock, 409);
  }

  {
    const repoint = await unlinkedEditRefusal(sb, 'purchase-consignment-return', {
      parent: { table: 'purchase_consignment_returns', column: 'pc_receive_id', id: prId, companyId: co.companyId },
      storedLink: receiveItemId,
      storedCode: (prev as { item_code: string | null }).item_code,
      patchCode: it.itemCode,
    });
    if (repoint) return c.json(repoint, 409);
  }

  const { error } = await scopeToCompanyId(sb.from('purchase_consignment_return_items').update(updates).eq('id', itemId).eq('purchase_consignment_return_id', prId), co.companyId);
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  if (receiveItemId && delta !== 0) await adjustPcReceiveReturnedQty(sb, receiveItemId, delta);
  await recomputePcReturnTotals(sb, prId);
  try { await resyncPcReturnInventory(sb, prId, c.get('user')?.id ?? null); } catch { }

  return c.json({ ok: true });
});

purchaseConsignmentReturns.delete('/:id/items/:itemId', async (c) => {
  const prId = c.req.param('id'); const itemId = c.req.param('itemId');
  const sb = c.get('supabase');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  { const lock = await pcReturnLineLock(sb, prId); if (lock) return c.json(lock, 409); }
  const { data: line } = await scopeToCompanyId(sb.from('purchase_consignment_return_items')
    .select('qty_returned, pc_receive_item_id').eq('id', itemId).eq('purchase_consignment_return_id', prId), co.companyId).maybeSingle();
  if (!line) return c.json(NOT_THIS_COMPANY, 404);
  const { error } = await scopeToCompanyId(sb.from('purchase_consignment_return_items').delete().eq('id', itemId).eq('purchase_consignment_return_id', prId), co.companyId);
  if (error) return c.json({ error: 'delete_failed', reason: error.message }, 500);
  {
    const l = line as { qty_returned: number; pc_receive_item_id: string | null };
    if (l.pc_receive_item_id) await adjustPcReceiveReturnedQty(sb, l.pc_receive_item_id, -(l.qty_returned ?? 0));
  }
  await recomputePcReturnTotals(sb, prId);
  try { await resyncPcReturnInventory(sb, prId, c.get('user')?.id ?? null); } catch { }
  return c.body(null, 204);
});
