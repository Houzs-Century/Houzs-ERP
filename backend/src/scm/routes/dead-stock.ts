// ----------------------------------------------------------------------------
// /dead-stock — DS numbers (owner 2026-12-15). A DS number is given by a stock
// transfer line or a stock adjustment line ticked "Give DS number" (those
// routes mint it and write scm.dead_stock_tags); this router reads the numbers
// and manages them:
//   GET  /tags                 every number with where the piece is now, its
//                              rack, value and status (FREE / MATCHED /
//                              SHIPPED / VOID), the order it is matched to and
//                              the DO that shipped it. ?doc=<transfer or
//                              adjustment id> lists one document's numbers.
//   GET  /tags/:dsNo           one number, with its full stock history
//   POST /tags/:dsNo/rack      move the piece to another rack (rack ledger)
//   POST /tags/printed         stamp the stickers just printed
//   POST /tags/:dsNo/allocate  give the piece to one sales-order line by hand
//   POST /tags/:dsNo/release   undo that
// Status is worked out from the stock, never stored: on hand + an order line
// stands on it (allocated_batch_no) or holds it by hand = MATCHED; on hand
// otherwise = FREE; gone through a DO = SHIPPED; gone any other way (written
// off, counted short) or its transfer cancelled = VOID.
// ----------------------------------------------------------------------------
import { Hono, type Context } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { requireActiveCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { scmDb, companyIdScope, type ScopedDb } from '../lib/scopedDb';
import { chunkIn, paginateAll } from '../lib/paginate-all';
import { rackLabelsById, moveRackUnits } from '../lib/doc-rack-sync';
import { recordEntityAudit, compactChanges, fieldChange, assertAuditWritable, auditUnavailableBody } from '../lib/entity-audit';
import { dsStatusOf, type DsStatus } from '../lib/dead-stock-status';
import { SO_TERMINAL_STATES } from '../shared/so-terminal-states';

const SO_DONE: ReadonlySet<string> = new Set(SO_TERMINAL_STATES);

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export const deadStock = new Hono<{ Bindings: Env; Variables: Variables }>();
deadStock.use('*', supabaseAuth);

const TAG_COLS = 'id, company_id, ds_no, item_code, variant_key, product_name, warehouse_id, rack_id, source_batch_no, set_key, '
  + 'source_doc_type, source_doc_id, source_doc_no, status, void_reason, voided_at, printed_at, print_count, so_item_id, allocated_at, created_at';
const AUDIT_CLIENT = 'library hand-off: the audit writer takes the raw client and is told the company explicitly as companyId';

type TagRow = {
  id: string; company_id: number; ds_no: string; item_code: string; variant_key: string; product_name: string | null;
  warehouse_id: string; rack_id: string | null; source_batch_no: string | null; set_key: string | null;
  source_doc_type: string; source_doc_id: string; source_doc_no: string; status: string; void_reason: string | null;
  voided_at: string | null; printed_at: string | null; print_count: number; so_item_id: string | null; allocated_at: string | null; created_at: string;
};
type LotRow = { batch_no: string; warehouse_id: string; qty_remaining: number; unit_cost_sen: number | null };
type MoveRow = {
  batch_no: string; movement_type: string; warehouse_id: string; qty: number; unit_cost_sen: number | null; total_cost_sen: number | null;
  source_doc_type: string | null; source_doc_id: string | null; source_doc_no: string | null; created_at: string; movement_date: string | null;
};
type SoLineRow = { id: string; doc_no: string; item_code: string | null; stock_status: string | null; allocated_batch_no: string | null; cancelled: boolean | null };

export type DsTagView = {
  id: string; dsNo: string; itemCode: string; variantKey: string; productName: string | null; category: string | null;
  status: DsStatus; statusNote: string | null;
  warehouseId: string | null; warehouseCode: string | null; warehouseName: string | null;
  rackId: string | null; rackLabel: string | null; onHand: number; unitCostSen: number | null;
  sourceBatchNo: string | null; sourceDocType: string; sourceDocId: string; sourceDocNo: string;
  soDocNo: string | null; soItemId: string | null; matchedBy: 'allocator' | 'hand' | null;
  doNo: string | null; doId: string | null; printedAt: string | null; printCount: number; createdAt: string; voidReason: string | null;
};

async function loadViews(db: ScopedDb, companyId: number, tags: TagRow[]): Promise<{ views: DsTagView[]; moves: MoveRow[] } | Error> {
  const scope = companyIdScope(companyId);
  const dsNos = tags.map((t) => t.ds_no);
  if (dsNos.length === 0) return { views: [], moves: [] };
  const lots = await chunkIn<LotRow>(dsNos, (b, f, t) => db.from('v_inventory_lots_open', scope)
    .select('batch_no, warehouse_id, qty_remaining, unit_cost_sen').in('batch_no', b).gt('qty_remaining', 0).order('batch_no').range(f, t));
  if (lots.error) return new Error(`stock of the DS numbers: ${lots.error.message}`);
  const moves = await chunkIn<MoveRow>(dsNos, (b, f, t) => db.from('inventory_movements', scope)
    .select('batch_no, movement_type, warehouse_id, qty, unit_cost_sen, total_cost_sen, source_doc_type, source_doc_id, source_doc_no, created_at, movement_date')
    .in('batch_no', b).order('created_at').range(f, t));
  if (moves.error) return new Error(`stock history of the DS numbers: ${moves.error.message}`);
  const bound = await chunkIn<SoLineRow>(dsNos, (b, f, t) => db.from('mfg_sales_order_items', scope)
    .select('id, doc_no, item_code, stock_status, allocated_batch_no, cancelled').in('allocated_batch_no', b).order('id').range(f, t));
  if (bound.error) return new Error(`order lines on the DS numbers: ${bound.error.message}`);
  const handIds = [...new Set(tags.map((t) => t.so_item_id).filter((x): x is string => !!x))];
  const hand = await chunkIn<SoLineRow>(handIds, (b, f, t) => db.from('mfg_sales_order_items', scope)
    .select('id, doc_no, item_code, stock_status, allocated_batch_no, cancelled').in('id', b).order('id').range(f, t));
  if (hand.error) return new Error(`order lines holding the DS numbers: ${hand.error.message}`);
  const docs = [...new Set([...bound.data, ...hand.data].map((r) => r.doc_no))];
  const heads = await chunkIn<{ doc_no: string; status: string | null }>(docs, (b, f, t) => db.from('mfg_sales_orders', scope)
    .select('doc_no, status').in('doc_no', b).order('doc_no').range(f, t));
  if (heads.error) return new Error(`orders on the DS numbers: ${heads.error.message}`);
  const liveDoc = new Set(heads.data.filter((h) => !SO_DONE.has(String(h.status ?? '').toUpperCase())).map((h) => h.doc_no));
  const whIds = [...new Set([...tags.map((t) => t.warehouse_id), ...lots.data.map((l) => l.warehouse_id)])];
  const whs = await chunkIn<{ id: string; code: string | null; name: string | null }>(whIds, (b, f, t) => db.from('warehouses', scope)
    .select('id, code, name').in('id', b).order('id').range(f, t));
  if (whs.error) return new Error(`warehouses: ${whs.error.message}`);
  const whById = new Map(whs.data.map((w) => [w.id, w]));
  const codes = [...new Set(tags.map((t) => t.item_code))];
  const prods = await chunkIn<{ code: string; category: string | null }>(codes, (b, f, t) => db.from('mfg_products', scope)
    .select('code, category').in('code', b).order('code').range(f, t));
  const catOf = new Map((prods.error ? [] : prods.data).map((p) => [p.code, p.category]));
  const labels = await rackLabelsById(db.unscoped('library hand-off: the rack read filters by the companyId passed beside it'), companyId, tags.map((t) => t.rack_id));
  const rackLabel = labels instanceof Error ? new Map<string, string>() : labels;
  const rackWh = new Map<string, string>();
  const rackIds = [...new Set(tags.map((t) => t.rack_id).filter((x): x is string => !!x))];
  if (rackIds.length) {
    const r = await chunkIn<{ id: string; warehouse_id: string }>(rackIds, (b, f, t) => db.from('warehouse_racks', scope)
      .select('id, warehouse_id').in('id', b).order('id').range(f, t));
    if (!r.error) for (const x of r.data) rackWh.set(x.id, x.warehouse_id);
  }

  const views = tags.map((t): DsTagView => {
    const open = lots.data.filter((l) => l.batch_no === t.ds_no);
    const onHand = open.reduce((n, l) => n + Number(l.qty_remaining), 0);
    const whId = open[0]?.warehouse_id ?? null;
    const own = moves.data.filter((m) => m.batch_no === t.ds_no);
    const lastOut = [...own].reverse().find((m) => m.movement_type === 'OUT' || (m.movement_type === 'ADJUSTMENT' && Number(m.qty) < 0));
    const allocLine = bound.data.find((l) => l.allocated_batch_no === t.ds_no && !l.cancelled && liveDoc.has(l.doc_no) && ['READY', 'PARTIAL'].includes(String(l.stock_status ?? '')));
    const handLine = t.so_item_id ? hand.data.find((l) => l.id === t.so_item_id && !l.cancelled && liveDoc.has(l.doc_no)) ?? null : null;
    const shippedLine = bound.data.find((l) => l.allocated_batch_no === t.ds_no);
    const st = dsStatusOf({ voided: t.status === 'VOID', onHand, matched: !!(allocLine || handLine), lastOutDocType: lastOut?.source_doc_type ?? null });
    const line = handLine ?? allocLine ?? (st.status === 'SHIPPED' ? shippedLine ?? null : null);
    const wh = whId ? whById.get(whId) : null;
    const rackHere = t.rack_id && whId && rackWh.get(t.rack_id) === whId ? t.rack_id : null;
    return {
      id: t.id, dsNo: t.ds_no, itemCode: t.item_code, variantKey: t.variant_key, productName: t.product_name, category: catOf.get(t.item_code) ?? null,
      status: st.status, statusNote: st.status === 'VOID' && t.status !== 'VOID' && lastOut ? `Taken out by ${lastOut.source_doc_no ?? lastOut.source_doc_type ?? 'a stock move'}` : null,
      warehouseId: whId, warehouseCode: wh?.code ?? null, warehouseName: wh?.name ?? null,
      rackId: rackHere, rackLabel: rackHere ? rackLabel.get(rackHere) ?? null : null,
      onHand, unitCostSen: open[0]?.unit_cost_sen ?? own.find((m) => m.movement_type === 'IN' || (m.movement_type === 'ADJUSTMENT' && Number(m.qty) > 0))?.unit_cost_sen ?? null,
      sourceBatchNo: t.source_batch_no, sourceDocType: t.source_doc_type, sourceDocId: t.source_doc_id, sourceDocNo: t.source_doc_no,
      soDocNo: line?.doc_no ?? null, soItemId: line?.id ?? null, matchedBy: handLine ? 'hand' : allocLine ? 'allocator' : null,
      doNo: st.status === 'SHIPPED' ? lastOut?.source_doc_no ?? null : null, doId: st.status === 'SHIPPED' ? lastOut?.source_doc_id ?? null : null,
      printedAt: t.printed_at, printCount: Number(t.print_count ?? 0), createdAt: t.created_at, voidReason: t.void_reason,
    };
  });
  return { views, moves: moves.data };
}

deadStock.get('/tags', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = scmDb(c);
  const doc = c.req.query('doc');
  const res = await paginateAll<TagRow>((f, t) => {
    let q = db.from('dead_stock_tags', companyIdScope(co.companyId)).select(TAG_COLS);
    if (doc) q = q.eq('source_doc_id', doc);
    return q.order('created_at', { ascending: false }).order('ds_no', { ascending: false }).range(f, t) as unknown as PromiseLike<{ data: TagRow[] | null; error: { message: string } | null }>;
  });
  if (res.error) return c.json({ error: 'load_failed', reason: res.error.message }, 500);
  const out = await loadViews(db, co.companyId, (res.data ?? []) as TagRow[]);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  return c.json({ tags: out.views });
});

/** Every DS number shown on an order line, for the SO list / detail / MRP / picking list: number -> rack + warehouse. */
deadStock.get('/lookup', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const db = scmDb(c);
  const nos = (c.req.query('ds') ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 500);
  if (!nos.length) return c.json({ tags: {} });
  const res = await chunkIn<TagRow>(nos, (b, f, t) => db.from('dead_stock_tags', companyIdScope(co.companyId)).select(TAG_COLS).in('ds_no', b).order('ds_no').range(f, t) as unknown as PromiseLike<{ data: TagRow[] | null; error: { message: string } | null }>);
  if (res.error) return c.json({ error: 'load_failed', reason: res.error.message }, 500);
  const out = await loadViews(db, co.companyId, res.data);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  return c.json({ tags: Object.fromEntries(out.views.map((v) => [v.dsNo, { rackLabel: v.rackLabel, warehouseCode: v.warehouseCode, status: v.status }])) });
});

async function oneTag(c: Ctx, companyId: number, dsNo: string): Promise<TagRow | null | Error> {
  const { data, error } = await scmDb(c).from('dead_stock_tags', companyIdScope(companyId)).select(TAG_COLS).eq('ds_no', dsNo).maybeSingle();
  if (error) return new Error(error.message);
  return (data as unknown as TagRow | null) ?? null;
}

deadStock.get('/tags/:dsNo', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const out = await loadViews(db, co.companyId, [tag]);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const whIds = [...new Set(out.moves.map((m) => m.warehouse_id))];
  const whs = await chunkIn<{ id: string; code: string | null }>(whIds, (b, f, t) => db.from('warehouses', companyIdScope(co.companyId)).select('id, code').in('id', b).order('id').range(f, t));
  const whCode = new Map((whs.error ? [] : whs.data).map((w) => [w.id, w.code]));
  const { data: variantRow } = await db.from('mfg_products', companyIdScope(co.companyId)).select('name, category').eq('code', tag.item_code).maybeSingle();
  return c.json({
    tag: out.views[0],
    productMasterName: (variantRow as { name?: string | null } | null)?.name ?? null,
    history: out.moves.map((m) => ({
      at: m.movement_date ?? m.created_at, type: m.movement_type, qty: Number(m.qty), warehouseCode: whCode.get(m.warehouse_id) ?? null,
      docType: m.source_doc_type, docNo: m.source_doc_no, docId: m.source_doc_id, unitCostSen: m.unit_cost_sen,
    })),
  });
});

deadStock.post('/tags/:dsNo/rack', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { rackId?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const rackId = typeof body.rackId === 'string' && body.rackId ? body.rackId : null;
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const out = await loadViews(db, co.companyId, [tag]);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const view = out.views[0]!;
  if (view.onHand <= 0 || !view.warehouseId) return c.json({ error: 'not_in_stock', message: `${tag.ds_no} is not in stock (${view.status}), so it has no rack to change.` }, 409);
  if (rackId) {
    const { data: r, error } = await db.from('warehouse_racks', companyIdScope(co.companyId)).select('id').eq('id', rackId).eq('warehouse_id', view.warehouseId).maybeSingle();
    if (error) return c.json({ error: 'rack_check_failed', message: error.message }, 500);
    if (!r) return c.json({ error: 'rack_not_in_warehouse', message: `That rack is not in ${view.warehouseCode ?? 'the warehouse'} where ${tag.ds_no} is now.` }, 400);
  }
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const { error: upErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).update({ rack_id: rackId }).eq('id', tag.id);
  if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);
  const user = c.get('user') as { id: string };
  const rackError = await moveRackUnits(db.unscoped('library hand-off: the rack ledger filters every read and write by the companyId passed beside it'), {
    companyId: co.companyId, docNo: tag.ds_no, performedBy: user.id, fromRackId: view.rackId, toRackId: rackId,
    item_code: tag.item_code, variant_key: tag.variant_key, product_name: tag.product_name, qty: view.onHand,
  });
  const labels = await rackLabelsById(db.unscoped('library hand-off: the rack read filters by the companyId passed beside it'), co.companyId, [view.rackId, rackId]);
  const name = (id: string | null) => (id ? (labels instanceof Error ? id : labels.get(id) ?? id) : null);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: rackError ? `Rack ledger not updated: ${rackError}` : undefined,
    fieldChanges: compactChanges([fieldChange('rack', name(view.rackId), name(rackId))]),
  });
  return c.json({ ok: true, rackError: rackError ?? undefined });
});

deadStock.post('/tags/printed', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { dsNos?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const nos = Array.isArray(body.dsNos) ? body.dsNos.filter((x): x is string => typeof x === 'string').slice(0, 500) : [];
  if (!nos.length) return c.json({ error: 'nothing_to_print' }, 400);
  const db = scmDb(c);
  const { data, error } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).select('id, print_count').in('ds_no', nos);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const at = new Date().toISOString();
  for (const r of (data ?? []) as Array<{ id: string; print_count: number | null }>) {
    // eslint-disable-next-line no-await-in-loop -- one small update per printed sticker
    const { error: upErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId)).update({ printed_at: at, print_count: Number(r.print_count ?? 0) + 1 }).eq('id', r.id);
    if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);
  }
  return c.json({ ok: true, printed: (data ?? []).length });
});

deadStock.post('/tags/:dsNo/allocate', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: { soItemId?: unknown };
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const soItemId = typeof body.soItemId === 'string' ? body.soItemId : '';
  if (!soItemId) return c.json({ error: 'so_item_required' }, 400);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  const db = scmDb(c);
  const { data: lineRow, error: lErr } = await db.from('mfg_sales_order_items', companyIdScope(co.companyId))
    .select('id, doc_no, item_code, item_group, variants, cancelled, warehouse_id').eq('id', soItemId).maybeSingle();
  if (lErr) return c.json({ error: 'load_failed', reason: lErr.message }, 500);
  if (!lineRow) return c.json(NOT_THIS_COMPANY, 404);
  const line = lineRow as unknown as { id: string; doc_no: string; item_code: string; item_group: string | null; variants: Record<string, unknown> | null; cancelled: boolean | null };
  const { data: so, error: soErr } = await db.from('mfg_sales_orders', companyIdScope(co.companyId)).select('status').eq('doc_no', line.doc_no).maybeSingle();
  if (soErr) return c.json({ error: 'load_failed', reason: soErr.message }, 500);
  if (line.cancelled || !so || SO_DONE.has(String((so as { status?: string }).status ?? '').toUpperCase())) {
    return c.json({ error: 'line_not_live', message: `${line.doc_no}: this line is cancelled or the order is closed.` }, 409);
  }
  const { computeVariantKey, canonicalVariantKey } = await import('../shared');
  const lineVk = computeVariantKey(line.item_group ?? null, (line.variants ?? null) as Parameters<typeof computeVariantKey>[1]);
  if (line.item_code !== tag.item_code || canonicalVariantKey(lineVk) !== canonicalVariantKey(tag.variant_key)) {
    return c.json({ error: 'not_same_goods', message: `${tag.ds_no} is ${tag.item_code}${tag.variant_key ? ` (${tag.variant_key})` : ''}; the order line wants ${line.item_code}${lineVk ? ` (${lineVk})` : ''}.` }, 409);
  }
  const out = await loadViews(db, co.companyId, [tag]);
  if (out instanceof Error) return c.json({ error: 'load_failed', reason: out.message }, 500);
  const view = out.views[0]!;
  if (view.status !== 'FREE' && !(view.status === 'MATCHED' && view.soItemId === soItemId)) {
    return c.json({ error: 'not_free', message: `${tag.ds_no} is ${view.status}${view.soDocNo ? ` (${view.soDocNo})` : ''}. Only a FREE piece can be allocated.` }, 409);
  }
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const user = c.get('user') as { id: string };
  const { data: won, error: upErr } = await db.from('dead_stock_tags', companyIdScope(co.companyId))
    .update({ so_item_id: soItemId, allocated_at: new Date().toISOString(), allocated_by: user.id })
    .eq('id', tag.id).eq('status', 'ACTIVE').is('so_item_id', null).select('id').maybeSingle();
  if (upErr) return c.json({ error: 'update_failed', reason: upErr.message }, 500);
  if (!won) return c.json({ error: 'changed_meanwhile', message: `${tag.ds_no} was allocated or voided a moment ago. Open it again.` }, 409);
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: `Allocated by hand to ${line.doc_no}`, fieldChanges: compactChanges([fieldChange('allocatedTo', null, line.doc_no)]),
  });
  await recomputeAfter(c, 'ds-allocate');
  return c.json({ ok: true });
});

deadStock.post('/tags/:dsNo/release', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const tag = await oneTag(c, co.companyId, c.req.param('dsNo'));
  if (tag instanceof Error) return c.json({ error: 'load_failed', reason: tag.message }, 500);
  if (!tag) return c.json(NOT_THIS_COMPANY, 404);
  if (!tag.so_item_id) return c.json({ ok: true, alreadyReleased: true });
  const db = scmDb(c);
  const { data: lineRow } = await db.from('mfg_sales_order_items', companyIdScope(co.companyId)).select('doc_no').eq('id', tag.so_item_id).maybeSingle();
  const pf = await assertAuditWritable(db.unscoped(AUDIT_CLIENT), { entityType: 'DS_NUMBER', entityId: tag.id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);
  const { error } = await db.from('dead_stock_tags', companyIdScope(co.companyId))
    .update({ so_item_id: null, allocated_at: null, allocated_by: null }).eq('id', tag.id);
  if (error) return c.json({ error: 'update_failed', reason: error.message }, 500);
  const docNo = (lineRow as { doc_no?: string } | null)?.doc_no ?? tag.so_item_id;
  await recordEntityAudit(db.unscoped(AUDIT_CLIENT), {
    entityType: 'DS_NUMBER', entityId: tag.id, entityDocNo: tag.ds_no, action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    note: `Released from ${docNo}`, fieldChanges: compactChanges([fieldChange('allocatedTo', docNo, null)]),
  });
  await recomputeAfter(c, 'ds-release');
  return c.json({ ok: true });
});

async function recomputeAfter(c: Ctx, reason: string): Promise<void> {
  try {
    const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
    await recomputeAllocationAfterSave(scmDb(c).unscoped('library hand-off: the B2C allocation walker is a system-wide recompute across both companies by design'), reason);
  } catch (e) { /* eslint-disable-next-line no-console */ console.error(`[so-allocation] ${reason} failed:`, e); }
}
