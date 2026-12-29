// ----------------------------------------------------------------------------
// /po-so-coverage/:type/:id — the "Assigned Sales Order" for a purchase document
// (PO / GRN / PI), per line, matched BY SKU.
//
// Owner's model (2026-07-25, refined again): a Sales Order knows (via MRP) which
// PO covers it, so the REVERSE must hold — a PO must show which SO(s) its supply
// is assigned to, plus that SO line's delivery date. And PO<->SO must be ONE
// mutually-consistent relationship: if SO-X shows "covered by PO-Y", then PO-Y
// must show "assigned to SO-X". "PO 关联的 SO、SO 关联的 PO 应该是一致且相互互通的".
//
// Owner 2026-12-01 ("Assigned SO should follow the LATEST"): the Assigned SO
// is where the PO's goods are NOW, per SKU, in this order of truth (see
// mergeAssignments):
//
//   1. shipped  — units a non-cancelled DO took from this PO's batch
//                 (batch_no = PO number): that DO line's SO, newest DO first,
//                 with qty. lib/po-goods-trace.ts over the shared ledger.
//   2. reserved — units on the shelf pinned by a live READY SO line
//                 (allocated_batch_no = PO number; lib/ready-batch-claims.ts),
//                 or, company 1, a hard-bound line READY / PARTIAL on this, its
//                 own received PO with no other batch pin (ownPoReadyClaims).
//   3. open qty — MRP's floating answer (computeMrp inverted by
//                 mrpReverseCoverage, the exact reverse of the SO detail's
//                 Assigned PO); when MRP has none and units are still to come,
//                 the live SO it was bought for (stored so_item_id / allocation
//                 slice / "From SOs:" note).
//   4. none     — STOCK.
//
// Never a CANCELLED SO (CLOSED only for already-shipped units: what was
// delivered on a closed order stands). The stored raise-link always rides
// beside the answer as `provenance` ("bought for"). One resolver,
// resolvePoSoCoveragePerSkuForPos, answers the single-doc route below, the PO /
// GRN / PI lists and the mobile detail, so they cannot disagree.
//
// Read-only + company-scoped: every doc read is scopeToCompany'd (a foreign id
// resolves to nothing); computeMrp is called with the active company id; every
// SO named is re-validated against company-owned mfg_sales_orders.
// Mounted on the coarse SCM read gate alongside /document-flow (same sensitivity
// class — SO doc no + delivery date; no cost, no margin).
//
//   GET /po-so-coverage/po/:id
//   GET /po-so-coverage/grn/:id   (resolves grns.purchase_order_id → PO)
//   GET /po-so-coverage/pi/:id    (resolves purchase_invoices.grn_id → GRN → PO)
// ----------------------------------------------------------------------------

import { Hono } from 'hono';
import type { Context } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { activeCompanyId, scopeToCompany } from '../lib/companyScope';
import { SO_LINK_DEAD_SQL } from '../lib/release-so-po-allocations';
import { effectiveSoDelivery } from '../shared';
import { parseProvenanceNote } from './document-flow';
import { mrpReverseCoverage } from './mrp';
import { tracePoDeliveredLedger } from '../lib/source-po-trace';
import { shelfStockOfPo, tracePoGoods, type PoGoodsTrace, type PoGoodsWhere, type ShelfStock } from '../lib/po-goods-trace';
import { sharedLiveMrp } from '../lib/live-mrp-memo';
import { coverageMrp, listMrpResult, type ListMrp } from '../lib/list-mrp-source';
import { chunkIn, UUID_CHUNK } from '../lib/paginate-all';
import { eager } from '../lib/concurrency';
import type { Env, Variables } from '../env';

export const poSoCoverage = new Hono<{ Bindings: Env; Variables: Variables }>();
poSoCoverage.use('*', supabaseAuth);

const TYPES = new Set(['po', 'grn', 'pi']);

const laterOf = (a: string | null, b: string | null): string | null =>
  (a && b ? (Date.parse(a) >= Date.parse(b) ? a : b) : a ?? b);

async function resolvePo(
  sb: any,
  c: Context<any>,
  type: string,
  id: string,
): Promise<{ poId: string; poNumber: string; savedAt: string | null } | null> {
  if (type === 'po') {
    const { data } = await scopeToCompany(
      sb.from('purchase_orders').select('id, po_number, updated_at').eq('id', id), c,
    ).maybeSingle();
    return data?.id ? { poId: data.id, poNumber: data.po_number ?? '', savedAt: data.updated_at ?? null } : null;
  }
  if (type === 'grn') {
    const { data } = await scopeToCompany(
      sb.from('grns').select('purchase_order_id, updated_at').eq('id', id), c,
    ).maybeSingle();
    const po = data?.purchase_order_id ? await resolvePo(sb, c, 'po', data.purchase_order_id) : null;
    return po && { ...po, savedAt: laterOf(po.savedAt, data.updated_at ?? null) };
  }
  const { data } = await scopeToCompany(
    sb.from('purchase_invoices').select('grn_id').eq('id', id), c,
  ).maybeSingle();
  return data?.grn_id ? resolvePo(sb, c, 'grn', data.grn_id) : null;
}

export type OriginAssignment = {
  soDocNo: string;
  deliveryDate: string | null;
  locked?: boolean;
  source?: 'delivered' | 'reserved' | 'linked' | 'mrp';
  qty?: number;
  bindingKind?: 'po' | 'stock' | null;
};
export type SkuOrigin = {
  itemCode: string;
  assignments: OriginAssignment[];
  storedLink: boolean;
  provenance: OriginAssignment[];
};

type SoHeaderRow = {
  doc_no: string | null;
  customer_delivery_date: string | null;
  amended_delivery_date: string | null;
};
type SoLineRow = { doc_no: string | null; item_code: string | null };

const effectiveDeliveryDate = (h: SoHeaderRow): string | null => effectiveSoDelivery(h);

function ddByDocOf(soHeaders: SoHeaderRow[]): Map<string, string | null> {
  const ddByDoc = new Map<string, string | null>();
  for (const h of soHeaders ?? []) {
    if (h.doc_no) ddByDoc.set(h.doc_no, effectiveDeliveryDate(h));
  }
  return ddByDoc;
}

function sortAssignments(assignments: OriginAssignment[]): OriginAssignment[] {
  return assignments.sort((a, b) => {
    if (a.deliveryDate === b.deliveryDate) return a.soDocNo.localeCompare(b.soDocNo);
    if (!a.deliveryDate) return 1;
    if (!b.deliveryDate) return -1;
    return a.deliveryDate < b.deliveryDate ? -1 : 1;
  });
}

export function buildStoredOrigins(
  poSkus: Array<string | null | undefined>,
  soHeaders: SoHeaderRow[],
  soLines: SoLineRow[],
): Map<string, OriginAssignment[]> {
  const ddByDoc = ddByDocOf(soHeaders);
  const docsByCode = new Map<string, Set<string>>();
  for (const l of soLines ?? []) {
    const code = (l.item_code ?? '').trim();
    if (!code || !l.doc_no || !ddByDoc.has(l.doc_no)) continue;
    const set = docsByCode.get(code) ?? new Set<string>();
    set.add(l.doc_no);
    docsByCode.set(code, set);
  }
  const wantedSkus = new Set((poSkus ?? []).map((s) => (s ?? '').trim()).filter(Boolean));
  const out = new Map<string, OriginAssignment[]>();
  for (const code of wantedSkus) {
    const docs = docsByCode.get(code);
    if (!docs || docs.size === 0) continue;
    out.set(code, sortAssignments([...docs].map((soDocNo) => ({
      soDocNo, deliveryDate: ddByDoc.get(soDocNo) ?? null, locked: true, source: 'linked' as const,
    }))));
  }
  return out;
}

/**
 * Which SO docs a PO is a candidate for. The stored line link (so_item_id) is
 * the truth; the header note is free text from a transfer, so it counts only
 * when no line of the PO links to an SO.
 */
export function candidateDocsForPo(
  lineDocs: ReadonlySet<string>,
  headerDocs: readonly string[],
): Set<string> {
  return lineDocs.size > 0 ? new Set(lineDocs) : new Set(headerDocs);
}

export function effectiveStoredLinks(
  poLines: Array<{ id?: string | null; item_code: string | null; so_item_id: string | null }>,
  allocationsByItem: Map<string, Array<{ so_item_id: string | null }>>,
): { soItemIds: string[]; linkedSkus: Set<string> } {
  const soItemIds = new Set<string>();
  const linkedSkus = new Set<string>();
  for (const l of poLines ?? []) {
    const code = (l.item_code ?? '').trim();
    const allocs = l.id ? allocationsByItem.get(l.id) ?? [] : [];
    if (allocs.length > 0) {
      let linked = false;
      for (const a of allocs) {
        if (a.so_item_id) { soItemIds.add(a.so_item_id); linked = true; }
      }
      if (linked && code) linkedSkus.add(code);
    } else if (l.so_item_id) {
      soItemIds.add(l.so_item_id);
      if (code) linkedSkus.add(code);
    }
  }
  return { soItemIds: [...soItemIds], linkedSkus };
}

async function loadAllocationLinksForItems(
  sb: any,
  itemIds: Array<string | null | undefined>,
): Promise<Map<string, Array<{ so_item_id: string | null }>>> {
  const out = new Map<string, Array<{ so_item_id: string | null }>>();
  const ids = [...new Set(itemIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return out;
  try {
    for (let i = 0; i < ids.length; i += UUID_CHUNK) {
      const chunk = ids.slice(i, i + UUID_CHUNK);
      if (chunk.length === 0) continue;
      const { data, error } = await sb.from('purchase_order_item_allocations')
        .select('purchase_order_item_id, so_item_id')
        .in('purchase_order_item_id', chunk);
      if (error) return new Map();
      for (const r of (data ?? []) as Array<{ purchase_order_item_id: string; so_item_id: string | null }>) {
        const arr = out.get(r.purchase_order_item_id) ?? [];
        arr.push({ so_item_id: r.so_item_id });
        out.set(r.purchase_order_item_id, arr);
      }
    }
  } catch {
    return new Map();
  }
  return out;
}

/** PURE: the goods trace (lib/po-goods-trace.ts) as per-SKU assignments.
   shipped  — one row per SO the PO's goods went out to, newest DO first, with
              the units shipped (`qty`), source 'delivered'.
   reserved — one row per live SO line holding the PO's batch on the shelf,
              source 'reserved'. */
export function goodsAssignments(
  where: PoGoodsWhere | undefined,
  deliveryDateBySo: Map<string, string | null>,
): { shipped: Map<string, OriginAssignment[]>; reserved: Map<string, OriginAssignment[]> } {
  const fold = (
    hops: Array<{ itemCode: string; soDocNo: string; qty: number }>,
    source: 'delivered' | 'reserved',
  ): Map<string, OriginAssignment[]> => {
    const out = new Map<string, Map<string, OriginAssignment>>();
    for (const h of hops) {
      const byDoc = out.get(h.itemCode) ?? new Map<string, OriginAssignment>();
      const prev = byDoc.get(h.soDocNo);
      if (prev) prev.qty = (prev.qty ?? 0) + h.qty;
      else byDoc.set(h.soDocNo, { soDocNo: h.soDocNo, deliveryDate: deliveryDateBySo.get(h.soDocNo) ?? null, locked: true, source, qty: h.qty });
      out.set(h.itemCode, byDoc);
    }
    return new Map([...out.entries()].map(([code, byDoc]) => [code, [...byDoc.values()]]));
  };
  return { shipped: fold(where?.shipped ?? [], 'delivered'), reserved: fold(where?.reserved ?? [], 'reserved') };
}

/** PURE merge — each PO SKU's Assigned SO(s) = where its goods are NOW
   (owner 2026-12-01), in this order of truth, deduped by SO:
     1. shipped   — the SO(s) whose DO took this PO's batch (newest first).
     2. reserved  — the live SO line holding the batch on the shelf.
     3. open qty  — MRP's assignment of the PO's outstanding supply; when MRP
                    has none and the SKU still has units to receive, the live
                    SO it was bought for (stored link / allocation slice).
     4. nothing   — Stock (the SKU is absent and the UI shows STOCK).
   A received, unreserved unit never falls back to the order it was bought for:
   that order may have been cancelled or served from elsewhere, and naming it
   sent the owner hunting for goods that were somewhere else.
   `provenance` (the stored raise-link) rides beside the answer unchanged. */
export function mergeAssignments(
  poSkus: Array<string | null | undefined>,
  goods: { shipped: Map<string, OriginAssignment[]>; reserved: Map<string, OriginAssignment[]> },
  storedOrigin: Map<string, OriginAssignment[]>,
  floating: Map<string, OriginAssignment[]>,
  linkedSkus: Set<string>,
  openSkus: Set<string>,
): SkuOrigin[] {
  const wantedSkus = new Set((poSkus ?? []).map((s) => (s ?? '').trim()).filter(Boolean));
  const out: SkuOrigin[] = [];
  for (const code of wantedSkus) {
    const mrp = floating.get(code)?.length ? floating.get(code)! : null;
    const stored = openSkus.has(code) && storedOrigin.get(code)?.length ? storedOrigin.get(code)! : null;
    const picked = new Map<string, OriginAssignment>();
    for (const a of [...(goods.shipped.get(code) ?? []), ...(goods.reserved.get(code) ?? []), ...(mrp ?? stored ?? [])]) {
      if (!picked.has(a.soDocNo)) picked.set(a.soDocNo, a);
    }
    if (picked.size === 0) continue;
    out.push({
      itemCode: code,
      assignments: [...picked.values()],
      storedLink: linkedSkus.has(code),
      provenance: storedOrigin.get(code) ?? [],
    });
  }
  return out.sort((a, b) => a.itemCode.localeCompare(b.itemCode));
}

/** PURE (owner 2026-12-02): marks each Assigned SO holding or awaiting this
   PO's goods as a hard binding ('po': the PO was raised for that order) or a
   soft binding ('stock': the order holds the batch from pooled stock). Both
   companies tell them apart by the PO's own link (provenance), owner
   2026-12-18 ("两个系统都统一"). Shipped history and MRP projections carry none. */
export function markBindingKinds(origins: SkuOrigin[], companyId: number | null): SkuOrigin[] {
  for (const o of origins) {
    const raisedFor = new Set((o.provenance ?? []).map((p) => p.soDocNo));
    for (const a of o.assignments) {
      if (a.source === 'reserved') {
        a.bindingKind = companyId != null && raisedFor.has(a.soDocNo) ? 'po' : 'stock';
      } else if (a.source === 'linked' && companyId != null) {
        a.bindingKind = 'po';
      }
    }
  }
  return origins;
}

/** PURE: the SKUs with units still to receive on a live PO — the only SKUs whose
   Assigned SO may fall back to the order they were bought for. */
export function openSkusOf(
  poStatus: string | null | undefined,
  lines: Array<{ item_code: string | null; qty: number | null; received_qty: number | null }>,
): Set<string> {
  const out = new Set<string>();
  if (['CANCELLED', 'CLOSED'].includes((poStatus ?? '').toUpperCase())) return out;
  for (const l of lines ?? []) {
    const code = (l.item_code ?? '').trim();
    if (code && Number(l.qty ?? 0) - Number(l.received_qty ?? 0) > 0) out.add(code);
  }
  return out;
}

poSoCoverage.get('/:type/:id', async (c) => {
  const type = c.req.param('type');
  const id = c.req.param('id');
  if (!TYPES.has(type)) return c.json({ error: 'bad_type' }, 400);

  const sb = c.get('supabase');
  try {
    const po = await resolvePo(sb, c, type, id);
    if (!po) {
      return c.json({ poNumber: null, poId: null, origins: [] as SkuOrigin[], delivered: [] as Array<{ itemCode: string; dos: DeliveredDo[] }>, onShelf: [] as ShelfStock[] });
    }
    const plan = coverageMrp(sb, c, po.savedAt, Date.now).then((result) => ({ result }), () => ({ result: null }));
    const [perSku, deliveredBySku, onShelf] = await Promise.all([
      resolvePoSoCoveragePerSkuForPos(sb, c, [po.poId], plan),
      resolveDeliveredBySkuForPo(sb, c, po.poNumber),
      shelfStockOfPo(sb, c, po.poNumber),
    ]);
    const origins = perSku.get(po.poId) ?? [];
    const delivered: Array<{ itemCode: string; dos: DeliveredDo[] }> = [...deliveredBySku.entries()]
      .map(([itemCode, dos]) => ({ itemCode, dos }))
      .sort((a, b) => a.itemCode.localeCompare(b.itemCode));
    return c.json({ poNumber: po.poNumber, poId: po.poId, origins, delivered, onShelf });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
});

export type PoAssignedSummary = {
  assignedSos: OriginAssignment[];
  sourceLinked: boolean;
  provenanceSos: OriginAssignment[];
};

function goodsFirst(rows: OriginAssignment[]): OriginAssignment[] {
  const rank = (a: OriginAssignment) => (a.source === 'delivered' ? 0 : a.source === 'reserved' ? 1 : 2);
  const goods = rows.filter((a) => rank(a) < 2).sort((a, b) => rank(a) - rank(b));
  return [...goods, ...sortAssignments(rows.filter((a) => rank(a) === 2))];
}

export function summarizeOrigins(origins: SkuOrigin[]): PoAssignedSummary {
  const byDoc = new Map<string, OriginAssignment>();
  const provByDoc = new Map<string, OriginAssignment>();
  let sourceLinked = false;
  for (const o of origins) {
    if (o.storedLink) sourceLinked = true;
    for (const a of o.assignments) {
      const prev = byDoc.get(a.soDocNo);
      if (prev && prev.source === a.source && a.qty != null) prev.qty = (prev.qty ?? 0) + a.qty;
      else if (!prev || (prev.locked === false && a.locked)) byDoc.set(a.soDocNo, { ...a });
    }
    for (const p of o.provenance ?? []) {
      if (!provByDoc.has(p.soDocNo)) provByDoc.set(p.soDocNo, p);
    }
  }
  return {
    assignedSos: goodsFirst([...byDoc.values()]),
    sourceLinked,
    provenanceSos: sortAssignments([...provByDoc.values()]),
  };
}

export async function resolvePoSoCoverageForPos(
  sb: any,
  c: Context<any>,
  poIds: Array<string | null | undefined>,
  listMrp: Promise<ListMrp> | null,
): Promise<Map<string, PoAssignedSummary>> {
  const perSku = await resolvePoSoCoveragePerSkuForPos(sb, c, poIds, listMrp);
  const out = new Map<string, PoAssignedSummary>();
  for (const [id, origins] of perSku.entries()) out.set(id, summarizeOrigins(origins));
  return out;
}

export async function resolvePoSoCoveragePerSkuForPos(
  sb: any,
  c: Context<any>,
  poIds: Array<string | null | undefined>,
  listMrp: Promise<Pick<ListMrp, 'result'>> | null,
): Promise<Map<string, SkuOrigin[]>> {
  const out = new Map<string, SkuOrigin[]>();
  const ids = [...new Set(poIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return out;

  const { data: poHdrs } = await chunkIn<{ id: string; po_number: string | null; notes: string | null; status: string | null }>(
    ids,
    (batch, from, to) => scopeToCompany(
      sb.from('purchase_orders').select('id, po_number, notes, status'), c,
    ).in('id', batch).order('id').range(from, to),
  );
  const poNumberById = new Map<string, string>();
  const notesById = new Map<string, string | null>();
  const statusById = new Map<string, string | null>();
  for (const h of poHdrs) {
    poNumberById.set(h.id, h.po_number ?? '');
    notesById.set(h.id, h.notes ?? null);
    statusById.set(h.id, h.status ?? null);
  }
  const validIds = [...poNumberById.keys()];
  if (validIds.length === 0) return out;
  const poNumbers = [...new Set([...poNumberById.values()].filter(Boolean))];

  /* PERF (2026-08-17). The two most expensive reads in this function — the MRP
     engine (section c, ~100 round trips of its own) and the goods trace
     (section a) — take NOTHING from the stored-origin chain that runs between
     here and their old call sites. computeMrp keys off the company alone;
     tracePoGoods keys off `poNumbers`, which is known on the line
     above. They were nonetheless issued only after six serial reads had
     finished, so the whole stored-origin chain was dead time on the critical
     path of the PO list, the GRN list and the PI list alike.

     ISSUED here, AWAITED at their original sites. Neither query text, filter,
     nor argument changes; `eager` keeps the rejection attached from the moment
     it is created, so a failure still surfaces inside the same try/catch that
     caught it before and still degrades to the same empty map. The set of
     requests that run either read is unchanged too — both sit after the same
     two early returns they always sat after.

     HC-0002 (2026-10-22): the run is the one lib/live-mrp-memo.ts shares with
     the SO list and SO detail — the identical options (no filters, undated
     included, active company, stored lead buffers) — so the PO / GRN / PI lists
     no longer pay for their own. A failed run still rejects into the same catch. */
  const mrpProm = eager(listMrp ? listMrpResult(listMrp) : sharedLiveMrp(sb, c.env.DB, activeCompanyId(c)).result);
  const goodsProm = eager(tracePoGoods(sb, c, poNumbers, null));

  type PoLineLinkRow = { id: string; purchase_order_id: string; item_code: string | null; so_item_id: string | null; qty: number | null; received_qty: number | null };
  const { data: poLines } = await chunkIn<PoLineLinkRow>(
    validIds,
    (batch, from, to) => scopeToCompany(
      sb.from('purchase_order_items').select('id, purchase_order_id, item_code, so_item_id, qty, received_qty'), c,
    ).in('purchase_order_id', batch).order('id').range(from, to),
  );
  const lineRowsByPo = new Map<string, PoLineLinkRow[]>();
  const skusByPo = new Map<string, Array<string | null>>();
  for (const l of poLines) {
    const arr = skusByPo.get(l.purchase_order_id) ?? [];
    arr.push(l.item_code);
    skusByPo.set(l.purchase_order_id, arr);
    const rows = lineRowsByPo.get(l.purchase_order_id) ?? [];
    rows.push(l);
    lineRowsByPo.set(l.purchase_order_id, rows);
  }
  const allocationsByItem = await loadAllocationLinksForItems(
    sb, poLines.map((l) => l.id),
  );
  const linkedSkusByPo = new Map<string, Set<string>>();
  const soItemToPos = new Map<string, Set<string>>();
  const allSoItemIds = new Set<string>();
  for (const id of validIds) {
    const eff = effectiveStoredLinks(lineRowsByPo.get(id) ?? [], allocationsByItem);
    linkedSkusByPo.set(id, eff.linkedSkus);
    for (const soItemId of eff.soItemIds) {
      allSoItemIds.add(soItemId);
      const s = soItemToPos.get(soItemId) ?? new Set<string>();
      s.add(id);
      soItemToPos.set(soItemId, s);
    }
  }

  const soItemDoc = new Map<string, string>();
  const soItemArr = [...allSoItemIds];
  for (let k = 0; k < soItemArr.length; k += UUID_CHUNK) {
    const chunk = soItemArr.slice(k, k + UUID_CHUNK);
    if (chunk.length === 0) continue;
    const { data: rows } = await scopeToCompany(
      sb.from('mfg_sales_order_items').select('id, doc_no'), c,
    ).in('id', chunk);
    for (const r of (rows ?? []) as Array<{ id: string; doc_no: string | null }>) {
      if (r.doc_no) soItemDoc.set(r.id, r.doc_no);
    }
  }
  const lineDocsByPo = new Map<string, Set<string>>();
  for (const id of validIds) lineDocsByPo.set(id, new Set<string>());
  for (const [soItemId, pos] of soItemToPos.entries()) {
    const doc = soItemDoc.get(soItemId);
    if (!doc) continue;
    for (const poId of pos) lineDocsByPo.get(poId)!.add(doc);
  }
  const candidateDocsByPo = new Map<string, Set<string>>();
  const allCandidateDocs = new Set<string>();
  for (const id of validIds) {
    const docs = candidateDocsForPo(
      lineDocsByPo.get(id)!, parseProvenanceNote(notesById.get(id) ?? null),
    );
    candidateDocsByPo.set(id, docs);
    for (const doc of docs) allCandidateDocs.add(doc);
  }
  const ddByDoc = new Map<string, string | null>();
  const validDocs = new Set<string>();
  const soHeaderByDoc = new Map<string, SoHeaderRow>();
  const soLinesByDoc = new Map<string, SoLineRow[]>();
  const candArr = [...allCandidateDocs];
  for (let k = 0; k < candArr.length; k += UUID_CHUNK) {
    const chunk = candArr.slice(k, k + UUID_CHUNK);
    if (chunk.length === 0) continue;
    const { data: soHeaders } = await scopeToCompany(
      sb.from('mfg_sales_orders').select('doc_no, customer_delivery_date, amended_delivery_date'), c,
    ).in('doc_no', chunk).not('status', 'in', SO_LINK_DEAD_SQL);
    for (const h of (soHeaders ?? []) as SoHeaderRow[]) {
      if (!h.doc_no) continue;
      validDocs.add(h.doc_no);
      ddByDoc.set(h.doc_no, effectiveDeliveryDate(h));
      soHeaderByDoc.set(h.doc_no, h);
    }
  }
  const validDocArr = [...validDocs];
  for (let k = 0; k < validDocArr.length; k += UUID_CHUNK) {
    const chunk = validDocArr.slice(k, k + UUID_CHUNK);
    if (chunk.length === 0) continue;
    const { data: soLines } = await sb.from('mfg_sales_order_items')
      .select('doc_no, item_code').in('doc_no', chunk);
    for (const l of (soLines ?? []) as SoLineRow[]) {
      if (!l.doc_no) continue;
      const arr = soLinesByDoc.get(l.doc_no) ?? [];
      arr.push(l);
      soLinesByDoc.set(l.doc_no, arr);
    }
  }

  const floatingByPo = new Map<string, Map<string, OriginAssignment[]>>();
  try {
    const mrpResult = (await mrpProm)();
    const reverse = mrpReverseCoverage(mrpResult);
    for (const poNum of poNumbers) {
      const forPo = reverse.get(poNum) ?? [];
      if (forPo.length === 0) continue;
      const byCode = new Map<string, Map<string, string | null>>();
      for (const a of forPo) {
        const code = (a.itemCode ?? '').trim();
        if (!code || !a.soDocNo) continue;
        const inner = byCode.get(code) ?? new Map<string, string | null>();
        if (!inner.has(a.soDocNo) || (a.deliveryDate && (inner.get(a.soDocNo) ?? null) === null)) {
          inner.set(a.soDocNo, a.deliveryDate ?? null);
        }
        byCode.set(code, inner);
      }
      const m = new Map<string, OriginAssignment[]>();
      for (const [code, inner] of byCode.entries()) {
        m.set(code, sortAssignments([...inner.entries()].map(([soDocNo, deliveryDate]) => ({
          soDocNo, deliveryDate, locked: false, source: 'mrp' as const,
        }))));
      }
      floatingByPo.set(poNum, m);
    }
  } catch { }

  let goods: PoGoodsTrace = { byPo: new Map(), deliveryDateBySo: new Map() };
  try {
    goods = (await goodsProm)();
  } catch (e) {
    console.error('[po-so-coverage] goods trace failed — shipped / reserved Assigned SO omitted:', e instanceof Error ? e.message : e);
  }
  for (const id of validIds) {
    const poNum = poNumberById.get(id) ?? '';
    const skus = skusByPo.get(id) ?? [];
    const where = goodsAssignments(goods.byPo.get(poNum), goods.deliveryDateBySo);
    let storedOrigin = new Map<string, OriginAssignment[]>();
    const cand = candidateDocsByPo.get(id);
    if (cand && cand.size > 0) {
      const hdrs: SoHeaderRow[] = [];
      const lines: SoLineRow[] = [];
      for (const doc of cand) {
        if (!validDocs.has(doc)) continue;
        const h = soHeaderByDoc.get(doc);
        if (h) hdrs.push(h);
        for (const l of soLinesByDoc.get(doc) ?? []) lines.push(l);
      }
      if (hdrs.length > 0) storedOrigin = buildStoredOrigins(skus, hdrs, lines);
    }
    const floating = floatingByPo.get(poNum) ?? new Map<string, OriginAssignment[]>();
    const origins = mergeAssignments(
      skus, where, storedOrigin, floating, linkedSkusByPo.get(id) ?? new Set(),
      openSkusOf(statusById.get(id), lineRowsByPo.get(id) ?? []),
    );
    out.set(id, markBindingKinds(origins, activeCompanyId(c) ?? null));
  }
  return out;
}

export type DeliveredDo = {
  doNo: string;
  qty: number;
  /* The Sales Order this DO belongs to (delivery_orders.so_doc_no) — pairs each
     delivered chip with its Assigned-SO row in the drill's per-SO sub-table
     (owner 2026-08-02: one row per SO, not three unaligned stacks). Null for an
     ad-hoc DO with no SO. */
  soDocNo?: string | null;
};
export type PoDeliveredSummary = { deliveredDos: DeliveredDo[] };

const sortDeliveredDos = (dos: DeliveredDo[]): DeliveredDo[] =>
  dos.sort((a, b) => a.doNo.localeCompare(b.doNo, undefined, { numeric: true }));


async function nonCancelledDoNumbers(
  sb: any,
  c: Context<any>,
  doIds: string[],
): Promise<Map<string, { doNo: string; soDocNo: string | null }>> {
  const doNoById = new Map<string, { doNo: string; soDocNo: string | null }>();
  for (let k = 0; k < doIds.length; k += UUID_CHUNK) {
    const chunk = doIds.slice(k, k + UUID_CHUNK);
    if (chunk.length === 0) continue;
    const { data: doHdrs } = await scopeToCompany(
      sb.from('delivery_orders').select('id, do_number, status, so_doc_no'), c,
    ).in('id', chunk);
    for (const d of (doHdrs ?? []) as Array<{ id: string; do_number: string | null; status: string | null; so_doc_no: string | null }>) {
      if (d.do_number && (d.status ?? '').toUpperCase() !== 'CANCELLED') {
        doNoById.set(d.id, { doNo: d.do_number, soDocNo: d.so_doc_no ?? null });
      }
    }
  }
  return doNoById;
}

export async function resolveDeliveredDosForPos(
  sb: any,
  c: Context<any>,
  poIds: Array<string | null | undefined>,
): Promise<Map<string, PoDeliveredSummary>> {
  const out = new Map<string, PoDeliveredSummary>();
  const ids = [...new Set(poIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return out;
  const { data: poHdrs } = await chunkIn<{ id: string; po_number: string | null }>(
    ids,
    (batch, from, to) => scopeToCompany(
      sb.from('purchase_orders').select('id, po_number'), c,
    ).in('id', batch).order('id').range(from, to),
  );
  const poNumberById = new Map<string, string>();
  for (const h of poHdrs) {
    poNumberById.set(h.id, h.po_number ?? '');
  }
  const poNumbers = [...new Set([...poNumberById.values()].filter(Boolean))];
  if (poNumbers.length === 0) return out;
  const { qtyByPoDo, doIds } = await tracePoDeliveredLedger(sb, poNumbers);
  if (doIds.size === 0) return out;
  const doNoById = await nonCancelledDoNumbers(sb, c, [...doIds]);
  for (const id of poNumberById.keys()) {
    const poNum = poNumberById.get(id) ?? '';
    const inner = qtyByPoDo.get(poNum);
    if (!inner) continue;
    const dos: DeliveredDo[] = [];
    for (const [doId, qty] of inner.entries()) {
      const hdr = doNoById.get(doId);
      if (!hdr) continue;
      dos.push({ doNo: hdr.doNo, qty, soDocNo: hdr.soDocNo });
    }
    if (dos.length > 0) out.set(id, { deliveredDos: sortDeliveredDos(dos) });
  }
  return out;
}

export async function resolveDeliveredByCodeForPos(
  sb: any,
  c: Context<any>,
  poIds: Array<string | null | undefined>,
): Promise<Map<string, Map<string, DeliveredDo[]>>> {
  const out = new Map<string, Map<string, DeliveredDo[]>>();
  const ids = [...new Set(poIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return out;
  const { data: poHdrs } = await chunkIn<{ id: string; po_number: string | null }>(
    ids,
    (batch, from, to) => scopeToCompany(
      sb.from('purchase_orders').select('id, po_number'), c,
    ).in('id', batch).order('id').range(from, to),
  );
  const poNumberById = new Map<string, string>();
  for (const h of poHdrs) {
    poNumberById.set(h.id, h.po_number ?? '');
  }
  const poNumbers = [...new Set([...poNumberById.values()].filter(Boolean))];
  if (poNumbers.length === 0) return out;
  const { qtyByPoDoCode, doIds } = await tracePoDeliveredLedger(sb, poNumbers);
  if (doIds.size === 0) return out;
  const doNoById = await nonCancelledDoNumbers(sb, c, [...doIds]);
  for (const id of poNumberById.keys()) {
    const byDo = qtyByPoDoCode.get(poNumberById.get(id) ?? '');
    if (!byDo) continue;
    const byCode = new Map<string, Map<string, DeliveredDo>>();
    for (const [doId, codeQty] of byDo.entries()) {
      const hdr = doNoById.get(doId);
      if (!hdr) continue;
      for (const [code, qty] of codeQty.entries()) {
        const inner = byCode.get(code) ?? new Map<string, DeliveredDo>();
        const prev = inner.get(hdr.doNo);
        if (prev) prev.qty += qty;
        else inner.set(hdr.doNo, { doNo: hdr.doNo, qty, soDocNo: hdr.soDocNo });
        byCode.set(code, inner);
      }
    }
    if (byCode.size > 0) {
      out.set(id, new Map([...byCode.entries()].map(([code, inner]) =>
        [code, sortDeliveredDos([...inner.values()])])));
    }
  }
  return out;
}

async function resolveDeliveredBySkuForPo(
  sb: any,
  c: Context<any>,
  poNumber: string,
): Promise<Map<string, DeliveredDo[]>> {
  const out = new Map<string, DeliveredDo[]>();
  if (!poNumber) return out;
  const { qtyByPoDoCode, doIds } = await tracePoDeliveredLedger(sb, [poNumber]);
  if (doIds.size === 0) return out;
  const doNoById = await nonCancelledDoNumbers(sb, c, [...doIds]);
  const byDo = qtyByPoDoCode.get(poNumber);
  if (!byDo) return out;
  const byCode = new Map<string, Map<string, DeliveredDo>>();
  for (const [doId, codeQty] of byDo.entries()) {
    const hdr = doNoById.get(doId);
    if (!hdr) continue;
    for (const [code, qty] of codeQty.entries()) {
      const inner = byCode.get(code) ?? new Map<string, DeliveredDo>();
      const prev = inner.get(hdr.doNo);
      if (prev) prev.qty += qty;
      else inner.set(hdr.doNo, { doNo: hdr.doNo, qty, soDocNo: hdr.soDocNo });
      byCode.set(code, inner);
    }
  }
  for (const [code, inner] of byCode.entries()) {
    out.set(code, sortDeliveredDos([...inner.values()]));
  }
  return out;
}

export default poSoCoverage;
