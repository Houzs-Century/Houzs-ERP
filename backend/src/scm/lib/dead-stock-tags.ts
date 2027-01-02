/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows */
// ----------------------------------------------------------------------------
// DS numbers (owner 2026-12-15). A DS number is one piece's own batch_no: a
// stock transfer relabels the piece's source batch to it, or a stock adjustment
// brings found stock in under it. Every stock path already carries batch_no, so
// the number follows the piece through FIFO, DOs, returns, transfers and stock
// takes. scm.dead_stock_tags records each number (where it was given, rack,
// the batch it replaced, the document that made it, ACTIVE / VOID, printing).
// ----------------------------------------------------------------------------
import { scopeToCompanyId } from './companyScope';
import { claimDocNoSuffix } from './doc-no';
import { chunkIn, paginateAll, readAll } from './paginate-all';
import { isConsignmentBatch } from './inventory-movements';

const DS_TAIL = /(?:^|-)DS(\d{3,})$/i;

/** A batch that is a DS number (HC-DS001, 2990-DS014, DS001). */
export function isDsBatch(batch: string | null | undefined): boolean {
  return DS_TAIL.test((batch ?? '').trim());
}

/** The DS series of a company doc prefix: `HC-` -> `HC-DS`, `2990-` -> `2990-DS`. */
export const dsSeries = (docPrefix: string): string => `${docPrefix}DS`;

/** PURE. `HC-DS` + 7 -> `HC-DS007`; past 999 the number simply grows. */
export const formatDsNo = (series: string, n: number): string => `${series}${String(n).padStart(3, '0')}`;

/** PURE. The highest number already used in a series, 0 for none. */
export function maxDsSuffix(series: string, existing: readonly string[]): number {
  let max = 0;
  for (const no of existing) {
    if (!no.startsWith(series)) continue;
    const tail = no.slice(series.length);
    if (!/^\d+$/.test(tail)) continue;
    max = Math.max(max, parseInt(tail, 10));
  }
  return max;
}

/** Claims `count` new DS numbers for one company, through the shared doc-number
 *  counter (never re-issued, also after a failed save). */
export async function mintDsNumbers(sb: any, companyId: number, docPrefix: string, count: number): Promise<string[]> {
  if (count <= 0) return [];
  const series = dsSeries(docPrefix);
  const { data, error } = await paginateAll<{ ds_no: string }>((from, to) => scopeToCompanyId(
    sb.from('dead_stock_tags').select('ds_no').like('ds_no', `${series}%`), companyId,
  ).order('ds_no').order('id').range(from, to));
  if (error) throw new Error(`DS numbers could not be read: ${error.message}`);
  let floor = maxDsSuffix(series, (data ?? []).map((r) => r.ds_no));
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    // eslint-disable-next-line no-await-in-loop -- each claim moves the shared counter by one
    const n = await claimDocNoSuffix(sb, series, floor);
    const next = n ?? floor + 1;
    out.push(formatDsNo(series, next));
    floor = next;
  }
  return out;
}

/** A lot a relabel may draw from. */
export type RelabelLot = { batch_no: string | null; qty_remaining: number; received_at: string | null; source_doc_type?: string | null; source_doc_no?: string | null; unit_cost_sen?: number | null };

/** PURE. Owner 2026-12-16: a DS number is never given to a piece with no cost. The picked batches whose open lots all carry a cost of 0 (or none). */
export function zeroCostBatches(lots: readonly RelabelLot[], picked: ReadonlyArray<string | null>): Array<string | null> {
  const out = new Set<string | null>();
  for (const b of picked) {
    const k = (b ?? '').trim();
    const mine = lots.filter((l) => (l.batch_no ?? '').trim() === k);
    if (!mine.some((l) => Number(l.unit_cost_sen ?? 0) > 0)) out.add(b);
  }
  return [...out];
}

/** PURE. Which source batch each of `qty` units is relabelled from: oldest lot
 *  first, never a lot that already carries a DS number, never consignment stock,
 *  never more of a batch than `held` (units live orders are bound to, per batch)
 *  leaves free. `wanted`: the batch the user named (null = any). Answers one
 *  entry per unit (null = an unbatched lot), or how many units were free. */
export function pickRelabelSources(
  lots: readonly RelabelLot[], held: ReadonlyMap<string, number>, qty: number, wanted: string | null, splitDs = false,
): { ok: true; batches: Array<string | null> } | { ok: false; available: number } {
  const eligible = [...lots]
    .filter((l) => {
      const b = (l.batch_no ?? '').trim() || null;
      if (splitDs) return b != null && b === wanted && isDsBatch(b);
      return !isDsBatch(b) && !isConsignmentBatch(b) && !isConsignmentSourced(l) && (wanted == null || b === wanted);
    })
    .sort((a, b) => String(a.received_at ?? '').localeCompare(String(b.received_at ?? '')));
  const budget = new Map<string, number>();
  for (const l of eligible) {
    const k = (l.batch_no ?? '').trim();
    budget.set(k, (budget.get(k) ?? 0) + Math.max(0, Number(l.qty_remaining)));
  }
  for (const [k, v] of budget) budget.set(k, Math.max(0, v - (held.get(k) ?? 0)));
  const out: Array<string | null> = [];
  for (const l of eligible) {
    const k = (l.batch_no ?? '').trim();
    const take = Math.min(Math.max(0, Number(l.qty_remaining)), budget.get(k) ?? 0, qty - out.length);
    budget.set(k, (budget.get(k) ?? 0) - take);
    for (let i = 0; i < take; i += 1) out.push(k || null);
  }
  const available = out.length + [...budget.values()].reduce((a, v) => a + v, 0);
  return out.length >= qty ? { ok: true, batches: out } : { ok: false, available };
}

function isConsignmentSourced(l: RelabelLot): boolean {
  const t = String(l.source_doc_type ?? '').toUpperCase();
  return t === 'PC_RECEIVE' || t === 'PC_RETURN' || t === 'PURCHASE_CONSIGNMENT_NOTE' || /(?:^|-)PCR-/i.test(l.source_doc_no ?? '');
}

export type DsTagInsert = {
  company_id: number;
  ds_no: string;
  item_code: string;
  variant_key: string;
  product_name: string | null;
  warehouse_id: string;
  rack_id: string | null;
  source_batch_no: string | null;
  set_key: string | null;
  set_seq?: number;
  set_size?: number;
  qty?: number;
  source_doc_type: 'STOCK_TRANSFER' | 'ADJUSTMENT';
  source_doc_id: string;
  source_doc_no: string;
  created_by: string | null;
};

/** Owner 2026-12-16 (bulk option A): these categories carry one DS number per piece; every other category
 *  (accessories, bedlines, diffusers, carpets, ...) gets ONE DS number per line and batch, carrying its qty. */
export const PER_PIECE_DS_CATEGORIES: ReadonlySet<string> = new Set(['SOFA', 'BEDFRAME', 'MATTRESS', 'DINING']);

/** PURE. A product with no known category is numbered per piece, the safe side. */
export const isBulkDsCategory = (category: string | null | undefined): boolean =>
  !!category && !PER_PIECE_DS_CATEGORIES.has(String(category).toUpperCase());

/** PURE. A bulk line's picked source units grouped by batch, in first-seen order: one DS number each. */
export function bulkBuckets(sources: ReadonlyArray<string | null>): Array<{ batch: string | null; qty: number }> {
  const out: Array<{ batch: string | null; qty: number }> = [];
  for (const b of sources) {
    const hit = out.find((x) => x.batch === b);
    if (hit) hit.qty += 1; else out.push({ batch: b, qty: 1 });
  }
  return out;
}

/** The category of each item code (company-scoped); a failed read throws. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
export async function loadDsCategories(sb: any, companyId: number, codes: readonly string[]): Promise<Map<string, string | null>> {
  const res = await chunkIn<{ code: string; category: string | null }>([...new Set(codes)], (b, f, t) => scopeToCompanyId(sb.from('mfg_products').select('code, category'), companyId).in('code', b).order('code').range(f, t));
  if (res.error) throw new Error(`product categories: ${res.error.message}`);
  return new Map(res.data.map((r) => [r.code, r.category]));
}

/** PURE. The set-mates an order does not take when it takes one compartment: a mate goes with the order when the same order has a live line for its item. */
export function matesLeftBehind<M extends { item_code: string }>(mates: readonly M[], orderItems: ReadonlySet<string>): M[] {
  return mates.filter((m) => !orderItems.has(m.item_code));
}

/** One piece's place in the DS numbering: which minted number it takes, and its 1/n counter. */
export type DsSlot = { slot: number; seq: number; size: number };

/**
 * PURE. Owner 2026-12-16 (option A, the Hookka rule): lines sharing a set group are the
 * compartments of one sofa set and share ONE DS number per set; the k-th unit of every
 * compartment in the group is set k. `key` names the compartment (its item code): two lines of the
 * same compartment are two units of it, so a 6-piece pile of a 3-piece set is 2 sets, not 1. With
 * `key` null each line is its own compartment. A line with no group gives each unit its own number.
 * Returns the count of numbers to mint and, per line, the slot and counter of each unit.
 */
export function planDsSlots(lines: ReadonlyArray<{ group: string | null; key: string | null; qty: number }>): { count: number; units: DsSlot[][] } {
  let count = 0;
  const groupSlots = new Map<string, number[]>();
  const sizes = new Map<string, number[]>();
  const starts = lines.map(() => 0);
  const used = new Map<string, number>();
  lines.forEach((l, i) => {
    if (!l.group) return;
    const ck = l.key === null ? null : `${l.group}\u0000${l.key}`;
    const start = ck === null ? 0 : used.get(ck) ?? 0;
    if (ck !== null) used.set(ck, start + l.qty);
    starts[i] = start;
    const per = sizes.get(l.group) ?? [];
    for (let k = start; k < start + l.qty; k += 1) per[k] = (per[k] ?? 0) + 1;
    sizes.set(l.group, per);
  });
  const seqAt = new Map<string, number[]>();
  const units = lines.map((l, i) => {
    const out: DsSlot[] = [];
    for (let u = 0; u < l.qty; u += 1) {
      if (!l.group) { out.push({ slot: count, seq: 1, size: 1 }); count += 1; continue; }
      const k = starts[i]! + u;
      const slots = groupSlots.get(l.group) ?? [];
      while (slots.length <= k) { slots.push(count); count += 1; }
      groupSlots.set(l.group, slots);
      const seqs = seqAt.get(l.group) ?? [];
      seqs[k] = (seqs[k] ?? 0) + 1;
      seqAt.set(l.group, seqs);
      out.push({ slot: slots[k]!, seq: seqs[k]!, size: sizes.get(l.group)![k]! });
    }
    return out;
  });
  return { count, units };
}

/** Writes the tags of one document. */
export async function insertDsTags(sb: any, rows: readonly DsTagInsert[]): Promise<string | null> {
  if (rows.length === 0) return null;
  const { error } = await sb.from('dead_stock_tags').insert(rows);
  return error ? (error.message as string) : null;
}

/** Voids every ACTIVE tag a document made (its transfer was cancelled, or its creation failed). */
export async function voidDsTagsOf(sb: any, companyId: number, sourceDocId: string, reason: string): Promise<string | null> {
  const { error } = await scopeToCompanyId(sb.from('dead_stock_tags')
    .update({ status: 'VOID', void_reason: reason, voided_at: new Date().toISOString() })
    .eq('source_doc_id', sourceDocId).eq('status', 'ACTIVE'), companyId);
  return error ? (error.message as string) : null;
}

/** PURE. The DS numbers a cancelled transfer moves pieces back onto: lines that took a piece off a DS number (return to supplier, a set split). */
export function dsNumbersPutBack(lines: ReadonlyArray<{ item_code: string; batch_no?: string | null; relabel_batch_no?: string | null }>): Array<{ dsNo: string; itemCode: string }> {
  const seen = new Set<string>();
  const out: Array<{ dsNo: string; itemCode: string }> = [];
  for (const l of lines) {
    const from = (l.batch_no ?? '').trim();
    const to = (l.relabel_batch_no ?? '').trim();
    if (!isDsBatch(from) || !to || to === from) continue;
    const k = `${from}\u0000${l.item_code}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ dsNo: from, itemCode: l.item_code });
  }
  return out;
}

/** A cancelled transfer put its pieces back on their DS numbers: the tag it voided comes back ACTIVE, unless one already is. Returns the numbers revived. */
export async function reviveDsTagsOf(sb: any, companyId: number, lines: ReadonlyArray<{ item_code: string; batch_no?: string | null; relabel_batch_no?: string | null }>): Promise<{ revived: Array<{ id: string; dsNo: string }>; error: string | null }> {
  const revived: Array<{ id: string; dsNo: string }> = [];
  for (const { dsNo, itemCode } of dsNumbersPutBack(lines)) {
    // eslint-disable-next-line no-await-in-loop -- a handful of lines per transfer; each check depends on the tag it reads
    const { data, error } = await scopeToCompanyId(sb.from('dead_stock_tags').select('id, status, voided_at')
      .eq('ds_no', dsNo).eq('item_code', itemCode), companyId);
    if (error) return { revived, error: error.message as string };
    const rows = (data ?? []) as Array<{ id: string; status: string; voided_at: string | null }>;
    if (rows.some((r) => r.status === 'ACTIVE')) continue;
    const last = rows.filter((r) => r.status === 'VOID').sort((a, b) => String(b.voided_at ?? '').localeCompare(String(a.voided_at ?? ''))).at(0);
    if (!last) continue;
    // eslint-disable-next-line no-await-in-loop -- see above
    const up = await scopeToCompanyId(sb.from('dead_stock_tags').update({ status: 'ACTIVE', void_reason: null, voided_at: null }).eq('id', last.id), companyId);
    if (up.error) return { revived, error: up.error.message as string };
    revived.push({ id: last.id, dsNo });
  }
  return { revived, error: null };
}

/** PURE. The set size a DS number's live tags should carry once a cancel revived some: how many there are, or null when it is no set. */
export function restoredSetSize(active: ReadonlyArray<{ set_size: number | null }>): number | null {
  return active.length > 1 ? active.length : null;
}

/** After a cancelled split revived compartments of a sofa set, every live tag of that number reads n/N again (security review of #6558). */
export async function restoreDsSetSize(sb: any, companyId: number, dsNos: readonly string[]): Promise<string | null> {
  for (const dsNo of new Set(dsNos)) {
    // eslint-disable-next-line no-await-in-loop -- one read per revived number, usually one
    const { data, error } = await scopeToCompanyId(sb.from('dead_stock_tags').select('id, set_size').eq('ds_no', dsNo).eq('status', 'ACTIVE'), companyId);
    if (error) return error.message as string;
    const rows = (data ?? []) as Array<{ id: string; set_size: number | null }>;
    const size = restoredSetSize(rows);
    if (size == null || rows.every((r) => Number(r.set_size) === size)) continue;
    // eslint-disable-next-line no-await-in-loop -- see above
    const up = await sb.from('dead_stock_tags').update({ set_size: size }).eq('company_id', companyId).eq('ds_no', dsNo).eq('status', 'ACTIVE');
    if (up.error) return up.error.message as string;
  }
  return null;
}

/** PURE. The qty a lone DS tag should carry: the pieces its lots hold, or its last qty once they are gone (shipped or written off keeps the record). */
export function dsTagQtyFor(lastQty: number, onHand: number): number {
  return onHand > 0 ? onHand : lastQty;
}

/** Keeps a lone (non-set) ACTIVE tag's qty equal to the pieces it holds, after a split, a write-off or a cancel moved some. */
export async function syncDsTagQty(sb: any, companyId: number, pairs: ReadonlyArray<{ dsNo: string; itemCode: string }>): Promise<string | null> {
  for (const { dsNo, itemCode } of pairs) {
    // eslint-disable-next-line no-await-in-loop -- a handful of numbers per document; each update depends on its own read
    const lots = await scopeToCompanyId(sb.from('inventory_lots').select('qty_remaining').eq('batch_no', dsNo).eq('item_code', itemCode).gt('qty_remaining', 0), companyId);
    if (lots.error) return lots.error.message as string;
    const onHand = ((lots.data ?? []) as Array<{ qty_remaining: number }>).reduce((n, l) => n + Number(l.qty_remaining), 0);
    // eslint-disable-next-line no-await-in-loop -- see above
    const tags = await scopeToCompanyId(sb.from('dead_stock_tags').select('id, qty, set_size').eq('ds_no', dsNo).eq('item_code', itemCode).eq('status', 'ACTIVE'), companyId);
    if (tags.error) return tags.error.message as string;
    for (const t of (tags.data ?? []) as Array<{ id: string; qty: number; set_size: number | null }>) {
      if (Number(t.set_size ?? 1) > 1) continue;
      const want = dsTagQtyFor(Number(t.qty), onHand);
      if (want === Number(t.qty)) continue;
      // eslint-disable-next-line no-await-in-loop -- see above
      const up = await scopeToCompanyId(sb.from('dead_stock_tags').update({ qty: want }).eq('id', t.id), companyId);
      if (up.error) return up.error.message as string;
    }
  }
  return null;
}

/** `split`: renumber pieces of a sofa set's DS number (owner 2026-12-16, splitting a set); batch_no is that DS number. */
export type DsRelabelRequest = { item_code: string; variant_key: string; qty: number; batch_no: string | null; split: boolean };

/** For each requested line, the source batch of every unit it relabels, read
 *  from the open lots of `fromWarehouseId` in this company. Units live READY
 *  order lines are bound to (allocated_batch_no) are never taken. */
export async function planDsRelabel(
  sb: any, c: any, companyId: number, fromWarehouseId: string, lines: readonly DsRelabelRequest[],
): Promise<{ ok: true; sources: Array<Array<string | null>> } | { ok: false; message: string; heldBy?: string }> {
  const { heldGoods, heldOrderOf, heldKey } = await import('./ds-held-goods');
  const sources: Array<Array<string | null>> = [];
  const used = new Map<string, number>();
  for (const l of lines) {
    // eslint-disable-next-line no-await-in-loop -- one read per relabel line, a handful per document
    const { data, error } = await scopeToCompanyId(sb.from('v_inventory_lots_open')
      .select('batch_no, qty_remaining, received_at, source_doc_type, source_doc_no, unit_cost_sen')
      .eq('warehouse_id', fromWarehouseId).eq('item_code', l.item_code).eq('variant_key', l.variant_key)
      .gt('qty_remaining', 0), companyId);
    if (error) return { ok: false, message: `Could not read the stock of ${l.item_code}: ${error.message}` };
    const lots = (data ?? []) as RelabelLot[];
    const batches = [...new Set(lots.map((x) => (x.batch_no ?? '').trim()).filter(Boolean))];
    let orders: Awaited<ReturnType<typeof heldGoods>>;
    try {
      // eslint-disable-next-line no-await-in-loop -- see above
      orders = await heldGoods(sb, c, companyId, batches);
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
    const held = new Map<string, number>();
    for (const [k, n] of used) if (k.startsWith(`${l.item_code}|${l.variant_key}|`)) held.set(k.slice(`${l.item_code}|${l.variant_key}|`.length), n);
    for (const b of batches) {
      const h = orders.get(heldKey(b, l.item_code));
      if (h) held.set(b, (held.get(b) ?? 0) + h.qty);
    }
    const pick = pickRelabelSources(lots, held, l.qty, l.batch_no, l.split);
    if (!pick.ok) {
      const by = heldOrderOf(orders, l.item_code, l.batch_no ? [l.batch_no] : batches);
      if (by) return { ok: false, heldBy: by.soDocNo, message: `${l.item_code}${l.variant_key ? ` (${l.variant_key})` : ''}: ${by.batchNo} is held by ${by.soDocNo}. Goods an order stands on cannot get a DS number.` };
      return { ok: false, message: `${l.item_code}${l.variant_key ? ` (${l.variant_key})` : ''}: ${l.qty} to number, only ${pick.available} free at the source warehouse${l.batch_no ? ` in batch ${l.batch_no}` : ''} (consignment stock, pieces that already have a DS number and goods bound to an order are left out).` };
    }
    const noCost = zeroCostBatches(lots, pick.batches);
    if (noCost.length) {
      return { ok: false, message: `${l.item_code}${l.variant_key ? ` (${l.variant_key})` : ''}: no cost on ${noCost.map((b) => b ?? 'the unbatched stock').join(', ')}. Set a value first (Edit value), then give the DS number.` };
    }
    for (const b of pick.batches) {
      const k = `${l.item_code}|${l.variant_key}|${b ?? ''}`;
      used.set(k, (used.get(k) ?? 0) + 1);
    }
    sources.push(pick.batches);
  }
  return { ok: true, sources };
}

/** What the allocator needs about DS numbers, every company at once (it is a
 *  system-wide walk): each ACTIVE number's set key and hand allocation, and its
 *  open lots. */
export type DsAllocInfo = {
  setKeyByDs: Map<string, string | null>;
  handByDs: Map<string, string>;
  handBySoItem: Map<string, string[]>;
  damaged: Set<string>;
  lots: Array<{ dsNo: string; companyId: number | null; warehouseId: string; itemCode: string; variantKey: string; qty: number }>;
};

export async function loadDsAllocInfo(sb: any): Promise<DsAllocInfo> {
  const { data, error } = await paginateAll<{ ds_no: string; set_key: string | null; so_item_id: string | null; condition: string | null }>((from, to) => sb
    .from('dead_stock_tags').select('ds_no, set_key, so_item_id, condition').eq('status', 'ACTIVE').order('ds_no').order('id').range(from, to));
  if (error) throw new Error(`DS number load failed: ${error.message}`);
  const info: DsAllocInfo = { setKeyByDs: new Map(), handByDs: new Map(), handBySoItem: new Map(), damaged: new Set(), lots: [] };
  for (const r of data ?? []) {
    info.setKeyByDs.set(r.ds_no, r.set_key);
    if (r.condition === 'DAMAGED') info.damaged.add(r.ds_no);
    if (r.so_item_id) {
      info.handByDs.set(r.ds_no, r.so_item_id);
      info.handBySoItem.set(r.so_item_id, [...(info.handBySoItem.get(r.so_item_id) ?? []), r.ds_no]);
    }
  }
  const nos = [...info.setKeyByDs.keys()];
  for (let i = 0; i < nos.length; i += 150) {
    // eslint-disable-next-line no-await-in-loop -- a few chunks of DS numbers
    const { data: lots, error: lotErr } = await sb.from('v_inventory_lots_open')
      .select('company_id, warehouse_id, item_code, variant_key, batch_no, qty_remaining').in('batch_no', nos.slice(i, i + 150)).gt('qty_remaining', 0);
    if (lotErr) throw new Error(`DS lot load failed: ${lotErr.message}`);
    for (const l of (lots ?? []) as Array<{ company_id: number | null; warehouse_id: string; item_code: string; variant_key: string | null; batch_no: string; qty_remaining: number }>) {
      info.lots.push({ dsNo: l.batch_no, companyId: l.company_id ?? null, warehouseId: l.warehouse_id, itemCode: l.item_code, variantKey: l.variant_key ?? '', qty: Number(l.qty_remaining) });
    }
  }
  return info;
}

/** One company's ACTIVE DS numbers for sofa-set matching: each number's set key
 *  and the numbers allocated to an order by hand (they keep their own batch). */
export async function loadDsSetKeys(sb: any, companyId: number): Promise<{ setKeyByDs: Map<string, string | null>; hand: Set<string> }> {
  const { data, error } = await paginateAll<{ ds_no: string; set_key: string | null; so_item_id: string | null }>((from, to) => scopeToCompanyId(
    sb.from('dead_stock_tags').select('ds_no, set_key, so_item_id').eq('status', 'ACTIVE'), companyId,
  ).order('ds_no').order('id').range(from, to));
  if (error) throw new Error(`DS set keys could not be read: ${error.message}`);
  const rows = data ?? [];
  return { setKeyByDs: new Map(rows.map((r) => [r.ds_no, r.set_key])), hand: new Set(rows.filter((r) => r.so_item_id).map((r) => r.ds_no)) };
}

/** DS number -> its rack label, for the screens that show "DS014 · Rack L16.2"
 *  next to an order line. One company; numbers not found are left out. */
export async function dsRackLabels(sb: any, companyId: number, dsNos: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const nos = [...new Set(dsNos.filter((b) => isDsBatch(b)))];
  if (!nos.length) return out;
  const { data, error } = await scopeToCompanyId(sb.from('dead_stock_tags').select('ds_no, rack_id').in('ds_no', nos), companyId);
  if (error) return out;
  const rows = (data ?? []) as Array<{ ds_no: string; rack_id: string | null }>;
  const rackIds = [...new Set(rows.map((r) => r.rack_id).filter((x): x is string => !!x))];
  const labels = new Map<string, string>();
  if (rackIds.length) {
    const { data: racks, error: rErr } = await scopeToCompanyId(sb.from('warehouse_racks').select('id, rack').in('id', rackIds), companyId);
    if (rErr) return out;
    for (const r of (racks ?? []) as Array<{ id: string; rack: string | null }>) if (r.rack) labels.set(r.id, r.rack);
  }
  for (const r of rows) out.set(r.ds_no, r.rack_id ? labels.get(r.rack_id) ?? null : null);
  return out;
}

export const DS_CONDITIONS = ['GOOD', 'MINOR_DEFECT', 'DAMAGED'] as const;
export type DsCondition = (typeof DS_CONDITIONS)[number];
export const isDsCondition = (v: unknown): v is DsCondition => typeof v === 'string' && (DS_CONDITIONS as readonly string[]).includes(v);

/** The open lots of one company's DAMAGED DS pieces, which MRP must not count as
 *  supply (owner 2026-12-15: a damaged piece is never given to an order). */
export async function damagedDsLots(sb: any, companyId: number): Promise<Array<{ warehouseId: string; itemCode: string; variantKey: string; qty: number }>> {
  const { data, error } = await readAll((from, to) => scopeToCompanyId(sb.from('dead_stock_tags').select('ds_no'), companyId).eq('status', 'ACTIVE').eq('condition', 'DAMAGED').order('id').range(from, to));
  if (error) throw new Error(`damaged DS load failed: ${error.message}`);
  const nos = ((data ?? []) as Array<{ ds_no: string }>).map((r) => r.ds_no);
  const out: Array<{ warehouseId: string; itemCode: string; variantKey: string; qty: number }> = [];
  for (let i = 0; i < nos.length; i += 150) {
    // eslint-disable-next-line no-await-in-loop -- a few chunks of DS numbers
    const { data: lots, error: lotErr } = await readAll((from, to) => scopeToCompanyId(sb.from('v_inventory_lots_open').select('warehouse_id, item_code, variant_key, qty_remaining'), companyId)
      .in('batch_no', nos.slice(i, i + 150)).gt('qty_remaining', 0).order('id').range(from, to));
    if (lotErr) throw new Error(`damaged DS lot load failed: ${lotErr.message}`);
    for (const l of (lots ?? []) as Array<{ warehouse_id: string; item_code: string; variant_key: string | null; qty_remaining: number }>) {
      out.push({ warehouseId: l.warehouse_id, itemCode: l.item_code, variantKey: l.variant_key ?? '', qty: Number(l.qty_remaining) });
    }
  }
  return out;
}

/** Why these DS pieces may not be taken out of stock by an adjustment: a piece
 *  an order line holds (by hand, or the allocator stands the line on it). Null
 *  when none is held. */
export async function dsHeldRefusal(sb: any, companyId: number, dsNos: readonly string[]): Promise<string | null> {
  const nos = [...new Set(dsNos.filter((b) => isDsBatch(b)))];
  if (!nos.length) return null;
  const { data: tags, error } = await scopeToCompanyId(sb.from('dead_stock_tags').select('ds_no, so_item_id'), companyId).in('ds_no', nos);
  if (error) return `The DS numbers could not be checked: ${error.message}`;
  const hand = ((tags ?? []) as Array<{ ds_no: string; so_item_id: string | null }>).find((t) => t.so_item_id);
  if (hand) return `${hand.ds_no} is allocated to an order. Release it on the Dead & Extra Stock page first.`;
  const { data: lines, error: lErr } = await scopeToCompanyId(sb.from('mfg_sales_order_items').select('doc_no, allocated_batch_no, stock_status'), companyId)
    .in('allocated_batch_no', nos).eq('cancelled', false).in('stock_status', ['READY', 'PARTIAL']).limit(1);
  if (lErr) return `The order lines could not be checked: ${lErr.message}`;
  const held = ((lines ?? []) as Array<{ doc_no: string; allocated_batch_no: string }>).at(0);
  return held ? `${held.allocated_batch_no} is matched to ${held.doc_no}. It cannot be written off while an order stands on it.` : null;
}
