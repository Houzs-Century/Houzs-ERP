// doc-rack-sync — the rack ledger for every stock-in document that is not a GRN
// (owner 2026-12-02: 每个入库的地方都要能记 rack，不然 DO 拉不到 rack).
//
// A stock adjustment (increase), a stock transfer (receiving side) and a delivery
// return can each name a rack per line. The rack ledger (warehouse_rack_items /
// _movements) is placement only, separate from FIFO stock, so like the GRN sync
// (grn-rack-sync.ts) this is best-effort and never a reason to fail a post.
//
// SYNC, not place-once. What a document has put on (or taken off) a rack is read
// back from its OWN movements (source_doc_no + the document's reasons), and only
// the difference to what its lines now say is written. So the same call serves
// post, edit and cancel (cancel = nothing wanted), and a retry writes nothing.
// A spot is (rack, item code, canonical variant key).
/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows, as in grn-rack-sync.ts */
import { todayMyt } from './my-time';
import { refreshRackStatus } from './grn-rack-sync';
import { scopeToCompanyId } from './companyScope';
import { canonicalVariantKey } from '../shared';

export type RackWanted = {
  rack_id: string;
  item_code: string;
  variant_key: string;
  product_name: string | null;
  qty: number;
  /** The warehouse the line's goods are booked into; a rack of another warehouse is ignored. null = not checked. */
  warehouse_id: string | null;
};

export type RackMoveRow = {
  movement_type: string;
  rack_id: string | null;
  item_code: string | null;
  variant_key: string | null;
  product_name?: string | null;
  quantity: number;
  reason: string | null;
};

export type RackSpotDelta = { rack_id: string; item_code: string; variant_key: string; product_name: string | null; delta: number };

const spotKey = (rackId: string, itemCode: string, variantKey: string | null) =>
  JSON.stringify([rackId, itemCode, canonicalVariantKey(variantKey)]);

/** PURE. Per spot: + put this many more on, - take this many off. */
export function planDocRackDelta(
  wanted: readonly RackWanted[],
  history: readonly RackMoveRow[],
  reasons: { placed: string; removed: string },
): RackSpotDelta[] {
  const acc = new Map<string, RackSpotDelta>();
  const touch = (rackId: string, itemCode: string, variantKey: string | null, productName: string | null) => {
    const k = spotKey(rackId, itemCode, variantKey);
    let d = acc.get(k);
    if (!d) { d = { rack_id: rackId, item_code: itemCode, variant_key: variantKey ?? '', product_name: productName, delta: 0 }; acc.set(k, d); }
    return d;
  };
  for (const w of wanted) if (w.qty > 0) touch(w.rack_id, w.item_code, w.variant_key, w.product_name).delta += w.qty;
  for (const m of history) {
    if (!m.rack_id || !m.item_code) continue;
    const q = Number(m.quantity ?? 0);
    if (m.movement_type === 'STOCK_IN' && m.reason === reasons.placed) touch(m.rack_id, m.item_code, m.variant_key, m.product_name ?? null).delta -= q;
    else if (m.movement_type === 'STOCK_OUT' && m.reason === reasons.removed) touch(m.rack_id, m.item_code, m.variant_key, m.product_name ?? null).delta += q;
  }
  return [...acc.values()].filter((d) => d.delta !== 0);
}

export type RackPlacementRow = { id: string; rack_id: string; qty: number; variant_key: string | null; stocked_in_date: string | null };

/** PURE. Which rack rows goods of `variantKey` are taken from, oldest first.
 *  Rows holding the SAME variant (canonical compare) come first, then rows whose
 *  variant was never recorded (''). Only when no row holds the variant does any
 *  row of the item code qualify — the pre-variant behaviour. */
export function pickRackPlacements<R extends RackPlacementRow>(
  rows: readonly R[], variantKey: string | null, qty: number,
): Array<{ row: R; take: number }> {
  const want = canonicalVariantKey(variantKey);
  const byAge = [...rows].sort((a, b) => String(a.stocked_in_date ?? '').localeCompare(String(b.stocked_in_date ?? '')));
  const same = byAge.filter((r) => canonicalVariantKey(r.variant_key) === want);
  const candidates = same.length > 0
    ? [...same, ...byAge.filter((r) => want !== '' && canonicalVariantKey(r.variant_key) === '')]
    : byAge;
  const out: Array<{ row: R; take: number }> = [];
  let remaining = qty;
  for (const r of candidates) {
    if (remaining <= 0) break;
    const take = Math.min(Number(r.qty), remaining);
    if (take <= 0) continue;
    out.push({ row: r, take });
    remaining -= take;
  }
  return out;
}

type RackRow = { id: string; rack: string | null; warehouse_id: string | null };

async function readRacks(sb: any, companyId: number, rackIds: string[]): Promise<Map<string, RackRow>> {
  if (rackIds.length === 0) return new Map();
  const { data, error } = await scopeToCompanyId(sb.from('warehouse_racks').select('id, rack, warehouse_id').in('id', rackIds), companyId);
  if (error) throw new Error(error.message);
  return new Map(((data ?? []) as RackRow[]).map((r) => [r.id, r]));
}

async function readDocHistory(sb: any, companyId: number, docNo: string, reasons: string[]): Promise<RackMoveRow[]> {
  const { data, error } = await scopeToCompanyId(sb.from('warehouse_rack_movements')
    .select('movement_type, rack_id, item_code, variant_key, product_name, quantity, reason')
    .eq('source_doc_no', docNo).in('reason', reasons), companyId);
  if (error) throw new Error(error.message);
  return (data ?? []) as RackMoveRow[];
}

export type DocRackSyncArgs = {
  companyId: number;
  docNo: string;
  performedBy: string;
  /** Movement reason + rack item note for what this document puts on a rack. */
  placedReason: string;
  /** Movement reason for what an edit or cancel of this document takes back off. */
  removedReason: string;
  wanted: readonly RackWanted[];
};

export type DocRackSyncResult = { placed: number; removed: number; skipped: number; error: string | null };

/** Bring the racks in line with what the document's lines now say. Best-effort. */
export async function syncDocRacks(sb: any, args: DocRackSyncArgs): Promise<DocRackSyncResult> {
  const { companyId, docNo, performedBy, placedReason, removedReason } = args;
  try {
    const history = await readDocHistory(sb, companyId, docNo, [placedReason, removedReason]);
    const racks = await readRacks(sb, companyId, [...new Set([
      ...args.wanted.map((w) => w.rack_id),
      ...history.map((h) => h.rack_id).filter((x): x is string => !!x),
    ])]);
    const valid = args.wanted.filter((w) => {
      const r = racks.get(w.rack_id);
      return !!r && (w.warehouse_id == null || r.warehouse_id === w.warehouse_id);
    });
    const plan = planDocRackDelta(valid, history, { placed: placedReason, removed: removedReason });
    const base = { company_id: companyId, source_doc_no: docNo, performed_by: performedBy };
    const today = todayMyt();
    const touched = new Set<string>();
    let placed = 0;
    let removed = 0;

    for (const d of plan) {
      const r = racks.get(d.rack_id);
      if (d.delta > 0) {
        const { error } = await sb.from('warehouse_rack_items').insert({
          company_id: companyId, rack_id: d.rack_id, item_code: d.item_code, variant_key: d.variant_key,
          product_name: d.product_name, source_doc_no: docNo, qty: d.delta, stocked_in_date: today, notes: placedReason,
        });
        if (error) throw new Error(error.message);
        await sb.from('warehouse_rack_movements').insert({
          ...base, movement_type: 'STOCK_IN', rack_id: d.rack_id, rack_label: r?.rack ?? null, warehouse_id: r?.warehouse_id ?? null,
          item_code: d.item_code, variant_key: d.variant_key, product_name: d.product_name, quantity: d.delta, reason: placedReason,
        });
        placed += d.delta;
        touched.add(d.rack_id);
        continue;
      }
      /* Take back off only what this document itself put there and is still
         there: a DO may already have picked some, and those are gone. */
      const { data: mine, error: mErr } = await scopeToCompanyId(sb.from('warehouse_rack_items')
        .select('id, rack_id, qty, variant_key, stocked_in_date')
        .eq('rack_id', d.rack_id).eq('item_code', d.item_code).eq('source_doc_no', docNo).eq('notes', placedReason), companyId);
      if (mErr) throw new Error(mErr.message);
      const own = ((mine ?? []) as RackPlacementRow[])
        .filter((p) => canonicalVariantKey(p.variant_key) === canonicalVariantKey(d.variant_key));
      let left = -d.delta;
      let took = 0;
      for (const p of own.sort((a, b) => String(b.stocked_in_date ?? '').localeCompare(String(a.stocked_in_date ?? '')))) {
        if (left <= 0) break;
        const take = Math.min(Number(p.qty), left);
        const q = take >= Number(p.qty)
          ? sb.from('warehouse_rack_items').delete().eq('id', p.id)
          : sb.from('warehouse_rack_items').update({ qty: Number(p.qty) - take }).eq('id', p.id);
        const { error } = await scopeToCompanyId(q, companyId);
        if (error) throw new Error((error as { message: string }).message);
        left -= take;
        took += take;
      }
      if (took > 0) {
        await sb.from('warehouse_rack_movements').insert({
          ...base, movement_type: 'STOCK_OUT', rack_id: d.rack_id, rack_label: r?.rack ?? null, warehouse_id: r?.warehouse_id ?? null,
          item_code: d.item_code, variant_key: d.variant_key, product_name: d.product_name, quantity: took, reason: removedReason,
        });
        removed += took;
        touched.add(d.rack_id);
      }
    }
    for (const id of touched) await refreshRackStatus(sb, id);
    return { placed, removed, skipped: args.wanted.length - valid.length, error: null };
  } catch (e) {
    return { placed: 0, removed: 0, skipped: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

export type DocRackTakeOffArgs = {
  companyId: number;
  docNo: string;
  performedBy: string;
  /** The warehouse whose racks the goods leave. */
  warehouseId: string;
  outReason: string;
  backReason: string;
  wanted: ReadonlyArray<{ item_code: string; variant_key: string; product_name: string | null; qty: number }>;
};

/** The SOURCE side of a transfer: take the goods off the racks they sit on in
 *  the sending warehouse (variant first, oldest first), or put back what an edit
 *  or cancel no longer moves. Goods that were never on a rack are simply not
 *  taken off anything. Best-effort, same sync rule as syncDocRacks. */
export async function syncDocRackTakeOff(sb: any, args: DocRackTakeOffArgs): Promise<DocRackSyncResult> {
  const { companyId, docNo, performedBy, warehouseId, outReason, backReason } = args;
  try {
    const history = await readDocHistory(sb, companyId, docNo, [outReason, backReason]);
    const itemKey = (code: string, vk: string | null) => JSON.stringify([code, canonicalVariantKey(vk)]);
    const takenBySpot = new Map<string, { rack_id: string; item_code: string; variant_key: string; product_name: string | null; qty: number }>();
    for (const m of history) {
      if (!m.rack_id || !m.item_code) continue;
      const sign = m.movement_type === 'STOCK_OUT' && m.reason === outReason ? 1
        : m.movement_type === 'STOCK_IN' && m.reason === backReason ? -1 : 0;
      if (sign === 0) continue;
      const k = spotKey(m.rack_id, m.item_code, m.variant_key);
      const cur = takenBySpot.get(k) ?? { rack_id: m.rack_id, item_code: m.item_code, variant_key: m.variant_key ?? '', product_name: m.product_name ?? null, qty: 0 };
      cur.qty += sign * Number(m.quantity ?? 0);
      takenBySpot.set(k, cur);
    }
    const wantedByItem = new Map<string, { item_code: string; variant_key: string; product_name: string | null; qty: number }>();
    for (const w of args.wanted) {
      if (w.qty <= 0) continue;
      const k = itemKey(w.item_code, w.variant_key);
      const cur = wantedByItem.get(k) ?? { ...w, qty: 0 };
      cur.qty += w.qty;
      wantedByItem.set(k, cur);
    }
    const takenByItem = new Map<string, number>();
    for (const s of takenBySpot.values()) {
      const k = itemKey(s.item_code, s.variant_key);
      takenByItem.set(k, (takenByItem.get(k) ?? 0) + s.qty);
    }

    const { data: whRacks, error: rErr } = await scopeToCompanyId(sb.from('warehouse_racks')
      .select('id, rack, warehouse_id').eq('warehouse_id', warehouseId), companyId);
    if (rErr) throw new Error(rErr.message);
    const racks = new Map(((whRacks ?? []) as RackRow[]).map((r) => [r.id, r]));
    const base = { company_id: companyId, source_doc_no: docNo, performed_by: performedBy, warehouse_id: warehouseId };
    const touched = new Set<string>();
    let placed = 0;
    let removed = 0;

    for (const k of new Set([...wantedByItem.keys(), ...takenByItem.keys()])) {
      const w = wantedByItem.get(k);
      const delta = (w?.qty ?? 0) - (takenByItem.get(k) ?? 0);
      if (delta > 0 && w && racks.size > 0) {
        const { data: rows, error } = await scopeToCompanyId(sb.from('warehouse_rack_items')
          .select('id, rack_id, qty, variant_key, stocked_in_date')
          .in('rack_id', [...racks.keys()]).eq('item_code', w.item_code), companyId);
        if (error) throw new Error(error.message);
        const outByRack = new Map<string, number>();
        for (const { row, take } of pickRackPlacements((rows ?? []) as RackPlacementRow[], w.variant_key, delta)) {
          const q = take >= Number(row.qty)
            ? sb.from('warehouse_rack_items').delete().eq('id', row.id)
            : sb.from('warehouse_rack_items').update({ qty: Number(row.qty) - take }).eq('id', row.id);
          const { error: wErr } = await scopeToCompanyId(q, companyId);
          if (wErr) throw new Error((wErr as { message: string }).message);
          outByRack.set(row.rack_id, (outByRack.get(row.rack_id) ?? 0) + take);
        }
        for (const [rackId, qty] of outByRack) {
          await sb.from('warehouse_rack_movements').insert({
            ...base, movement_type: 'STOCK_OUT', rack_id: rackId, rack_label: racks.get(rackId)?.rack ?? null,
            item_code: w.item_code, variant_key: w.variant_key, product_name: w.product_name, quantity: qty, reason: outReason,
          });
          removed += qty;
          touched.add(rackId);
        }
      } else if (delta < 0) {
        let left = -delta;
        const today = todayMyt();
        for (const s of [...takenBySpot.values()].filter((t) => itemKey(t.item_code, t.variant_key) === k && t.qty > 0)) {
          if (left <= 0) break;
          const back = Math.min(s.qty, left);
          const { error } = await sb.from('warehouse_rack_items').insert({
            company_id: companyId, rack_id: s.rack_id, item_code: s.item_code, variant_key: s.variant_key,
            product_name: s.product_name, source_doc_no: docNo, qty: back, stocked_in_date: today, notes: backReason,
          });
          if (error) throw new Error(error.message);
          await sb.from('warehouse_rack_movements').insert({
            ...base, movement_type: 'STOCK_IN', rack_id: s.rack_id, rack_label: racks.get(s.rack_id)?.rack ?? null,
            item_code: s.item_code, variant_key: s.variant_key, product_name: s.product_name, quantity: back, reason: backReason,
          });
          placed += back;
          left -= back;
          touched.add(s.rack_id);
        }
      }
    }
    for (const id of touched) await refreshRackStatus(sb, id);
    return { placed, removed, skipped: 0, error: null };
  } catch (e) {
    return { placed: 0, removed: 0, skipped: 0, error: e instanceof Error ? e.message : String(e) };
  }
}

/** The document reasons, one place so post / edit / cancel agree. */
export const RACK_REASONS = {
  adjustment: { placed: 'Stock adjustment', removed: 'Stock adjustment edited' },
  transferIn: { placed: 'Stock transfer in', removed: 'Stock transfer in reversed' },
  transferOut: { out: 'Stock transfer out', back: 'Stock transfer out reversed' },
  deliveryReturn: { placed: 'Delivery return', removed: 'Delivery return reversed' },
} as const;

/** Rack ids a request's lines name that are not racks of `warehouseId` in this company. */
export async function racksNotInWarehouse(sb: any, companyId: number, warehouseId: string | null, rackIds: ReadonlyArray<string | null>): Promise<string[] | Error> {
  const ids = [...new Set(rackIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return [];
  let q = scopeToCompanyId(sb.from('warehouse_racks').select('id').in('id', ids), companyId);
  if (warehouseId) q = q.eq('warehouse_id', warehouseId);
  const { data, error } = await q;
  if (error) return new Error(error.message);
  const ok = new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id));
  return ids.filter((id) => !ok.has(id));
}
