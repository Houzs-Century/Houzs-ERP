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
    const q = Number(m.quantity);
    if (m.movement_type === 'STOCK_IN' && m.reason === reasons.placed) touch(m.rack_id, m.item_code, m.variant_key, m.product_name ?? null).delta -= q;
    else if (m.movement_type === 'STOCK_OUT' && m.reason === reasons.removed) touch(m.rack_id, m.item_code, m.variant_key, m.product_name ?? null).delta += q;
  }
  return [...acc.values()].filter((d) => d.delta !== 0);
}

export type RackPlacementRow = { id: string; rack_id: string; qty: number; variant_key: string | null; stocked_in_date: string | null };

/** PURE. Which rack rows goods of `variantKey` are taken from, oldest first.
 *  Rows holding the SAME variant (canonical compare) come first, then rows whose
 *  variant was never recorded (''). Never a row of ANOTHER variant: taking those
 *  off leaves the real goods on the ledger and removes units that are still on
 *  the shelf. A blank `variantKey` matches only blank rows. */
export function pickRackPlacements<R extends RackPlacementRow>(
  rows: readonly R[], variantKey: string | null, qty: number,
): Array<{ row: R; take: number }> {
  const want = canonicalVariantKey(variantKey);
  const byAge = [...rows].sort((a, b) => String(a.stocked_in_date ?? '').localeCompare(String(b.stocked_in_date ?? ''))
    || String(a.id).localeCompare(String(b.id)));
  const same = byAge.filter((r) => canonicalVariantKey(r.variant_key) === want);
  const candidates = want === '' ? same : [...same, ...byAge.filter((r) => canonicalVariantKey(r.variant_key) === '')];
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

/** Rack id -> its label, for a document's lines; this company's racks only.
 *  A failed read is returned, not thrown, so a caller can show the lines without it. */
export async function rackLabelsById(sb: any, companyId: number, rackIds: ReadonlyArray<string | null | undefined>): Promise<Map<string, string> | Error> {
  try {
    const racks = await readRacks(sb, companyId, [...new Set(rackIds.filter((x): x is string => !!x))]);
    return new Map([...racks.values()].filter((r) => !!r.rack).map((r) => [r.id, r.rack as string]));
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

async function readDocHistory(sb: any, companyId: number, docNo: string, reasons: string[]): Promise<RackMoveRow[]> {
  const { data, error } = await scopeToCompanyId(sb.from('warehouse_rack_movements')
    .select('movement_type, rack_id, item_code, variant_key, product_name, quantity, reason')
    .eq('source_doc_no', docNo).in('reason', reasons), companyId);
  if (error) throw new Error(error.message);
  return (data ?? []) as RackMoveRow[];
}

/* Write order (review of #6222), so a failed write never makes the next sync double-place or
   double-take. The sync plans from the document's own movements, so the movement
   goes in FIRST and the rack rows follow; when a rack-row write fails, the
   movement is cut back to what was actually applied (deleted when nothing was)
   before the error is thrown. Only a second failure inside that correction can
   leave the movement claiming more than happened, and that errs toward fewer
   units on a rack, never phantom ones. */
async function recordMovement(sb: any, row: Record<string, unknown>): Promise<string | null> {
  const { data, error } = await sb.from('warehouse_rack_movements').insert(row).select('id').single();
  if (error) throw new Error(`rack movement not recorded: ${(error as { message: string }).message}`);
  return ((data ?? null) as { id?: string } | null)?.id ?? null;
}

async function cutMovementTo(sb: any, companyId: number, id: string | null, applied: number): Promise<string | null> {
  if (!id) return 'movement id unknown';
  const q = applied <= 0
    ? sb.from('warehouse_rack_movements').delete().eq('id', id)
    : sb.from('warehouse_rack_movements').update({ quantity: applied }).eq('id', id);
  const { error } = await scopeToCompanyId(q, companyId);
  return error ? (error as { message: string }).message : null;
}

async function failAfterMovement(sb: any, companyId: number, id: string | null, applied: number, what: string, cause: string): Promise<never> {
  const undo = await cutMovementTo(sb, companyId, id, applied);
  throw new Error(undo ? `${what}: ${cause}; the movement could not be corrected (${undo})` : `${what}: ${cause}`);
}

async function applyTakes(sb: any, companyId: number, takes: ReadonlyArray<{ row: RackPlacementRow; take: number }>): Promise<{ applied: number; error: string | null }> {
  let applied = 0;
  for (const { row, take } of takes) {
    const q = take >= Number(row.qty)
      ? sb.from('warehouse_rack_items').delete().eq('id', row.id).eq('qty', row.qty).select('id')
      : sb.from('warehouse_rack_items').update({ qty: Number(row.qty) - take }).eq('id', row.id).eq('qty', row.qty).select('id');
    const { data, error } = await scopeToCompanyId(q, companyId);
    if (error) return { applied, error: (error as { message: string }).message };
    if (!data?.length) return { applied, error: 'another document changed this rack row at the same time; save again' };
    applied += take;
  }
  return { applied, error: null };
}

async function placeOnRack(sb: any, companyId: number, move: Record<string, unknown>, item: Record<string, unknown>, label: string): Promise<void> {
  const id = await recordMovement(sb, move);
  const { error } = await sb.from('warehouse_rack_items').insert(item);
  if (error) await failAfterMovement(sb, companyId, id, 0, `rack ${label}: goods not placed`, (error as { message: string }).message);
}

async function takeOffRack(sb: any, companyId: number, move: Record<string, unknown>, takes: ReadonlyArray<{ row: RackPlacementRow; take: number }>, label: string): Promise<number> {
  const total = takes.reduce((n, t) => n + t.take, 0);
  if (total <= 0) return 0;
  const id = await recordMovement(sb, { ...move, quantity: total });
  const res = await applyTakes(sb, companyId, takes);
  if (res.error) await failAfterMovement(sb, companyId, id, res.applied, `rack ${label}: goods not taken off`, res.error);
  return total;
}

export type DocRackSyncArgs = {
  companyId: number;
  docNo: string;
  performedBy: string;
  placedReason: string;
  removedReason: string;
  wanted: readonly RackWanted[];
};

export type DocRackSyncResult = { placed: number; removed: number; skipped: number; error: string | null };

/** The rack ledger for every stock-in document that is not a GRN (owner
 *  2026-12-02: every stock-in can record a rack, so the DO can bring it out).
 *  Brings the racks in line with what the document's lines now say: what it
 *  already placed is read back from its OWN movements (source_doc_no + reasons)
 *  and only the difference is written, so post, edit and cancel (nothing wanted)
 *  are one call and a retry writes nothing. Take-back removes only units this
 *  document still has on the rack (a DO may have picked some). A wanted line's
 *  rack outside its `warehouse_id` (when set) or company is ignored. Every write
 *  is checked: the first failure stops the sync and comes back in `error` (the
 *  document itself stays saved; saving it again retries only what is missing). */
export async function syncDocRacks(sb: any, args: DocRackSyncArgs): Promise<DocRackSyncResult> {
  const { companyId, docNo, performedBy, placedReason, removedReason } = args;
  const touched = new Set<string>();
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
    const base = rackMoveStamp(companyId, docNo, performedBy, null);
    const today = todayMyt();
    let placed = 0;
    let removed = 0;

    for (const d of plan) {
      const r = racks.get(d.rack_id);
      const label = r?.rack ?? d.rack_id;
      const move = {
        ...base, rack_id: d.rack_id, rack_label: r?.rack ?? null, warehouse_id: r?.warehouse_id ?? null,
        item_code: d.item_code, variant_key: d.variant_key, product_name: d.product_name,
      };
      if (d.delta > 0) {
        await placeOnRack(sb, companyId, { ...move, movement_type: 'STOCK_IN', quantity: d.delta, reason: placedReason }, {
          company_id: companyId, rack_id: d.rack_id, item_code: d.item_code, variant_key: d.variant_key,
          product_name: d.product_name, source_doc_no: docNo, qty: d.delta, stocked_in_date: today, notes: placedReason,
        }, label);
        placed += d.delta;
        touched.add(d.rack_id);
        continue;
      }
      const { data: mine, error: mErr } = await scopeToCompanyId(sb.from('warehouse_rack_items')
        .select('id, rack_id, qty, variant_key, stocked_in_date')
        .eq('rack_id', d.rack_id).eq('item_code', d.item_code).eq('source_doc_no', docNo).eq('notes', placedReason), companyId);
      if (mErr) throw new Error(mErr.message);
      const own = ((mine ?? []) as RackPlacementRow[])
        .filter((p) => canonicalVariantKey(p.variant_key) === canonicalVariantKey(d.variant_key))
        .sort((a, b) => String(b.stocked_in_date ?? '').localeCompare(String(a.stocked_in_date ?? '')));
      const takes: Array<{ row: RackPlacementRow; take: number }> = [];
      let left = -d.delta;
      for (const p of own) {
        if (left <= 0) break;
        const take = Math.min(Number(p.qty), left);
        if (take <= 0) continue;
        takes.push({ row: p, take });
        left -= take;
      }
      const took = await takeOffRack(sb, companyId, { ...move, movement_type: 'STOCK_OUT', reason: removedReason }, takes, label);
      if (took > 0) {
        removed += took;
        touched.add(d.rack_id);
      }
    }
    return { placed, removed, skipped: args.wanted.length - valid.length, error: null };
  } catch (e) {
    return { placed: 0, removed: 0, skipped: 0, error: e instanceof Error ? e.message : String(e) };
  } finally {
    for (const id of touched) await refreshRackStatus(sb, id);
  }
}

/** One line of a take-off. `rack_id`: the rack the line says the units come off,
 *  or null for any rack of the warehouse. */
export type TakeOffLine = { item_code: string; variant_key: string; product_name: string | null; qty: number; rack_id: string | null };

export type DocRackTakeOffArgs = {
  companyId: number;
  docNo: string;
  performedBy: string;
  warehouseId: string;
  outReason: string;
  backReason: string;
  wanted: readonly TakeOffLine[];
};

/** PURE. The units a take-off removes: rows on the named racks first, then (only
 *  when some line named no rack) the other racks of the warehouse; within each
 *  group same variant first and oldest first, never another variant. */
export function planTakeOff<R extends RackPlacementRow>(
  rows: readonly R[], variantKey: string | null, qty: number, named: ReadonlySet<string>, anyRack: boolean,
): Array<{ row: R; take: number }> {
  const first = pickRackPlacements(rows.filter((r) => named.has(r.rack_id)), variantKey, qty);
  const got = first.reduce((n, p) => n + p.take, 0);
  if (!anyRack || got >= qty) return first;
  return [...first, ...pickRackPlacements(rows.filter((r) => !named.has(r.rack_id)), variantKey, qty - got)];
}

/** Units taken off racks, never put on: the SOURCE side of a transfer, and a
 *  stock adjustment that writes stock off. Takes the goods off the racks they sit
 *  on in `warehouseId` (planTakeOff), or puts back what an edit or cancel no
 *  longer takes. Goods that were never on a rack are simply not taken off
 *  anything. Same write and error rules as syncDocRacks. */
export async function syncDocRackTakeOff(sb: any, args: DocRackTakeOffArgs): Promise<DocRackSyncResult> {
  const { companyId, docNo, performedBy, warehouseId, outReason, backReason } = args;
  const touched = new Set<string>();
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
      cur.qty += sign * Number(m.quantity);
      takenBySpot.set(k, cur);
    }
    const wantedByItem = new Map<string, { item_code: string; variant_key: string; product_name: string | null; qty: number; named: Set<string>; anyRack: boolean }>();
    for (const w of args.wanted) {
      if (w.qty <= 0) continue;
      const k = itemKey(w.item_code, w.variant_key);
      const cur = wantedByItem.get(k)
        ?? { item_code: w.item_code, variant_key: w.variant_key, product_name: w.product_name, qty: 0, named: new Set<string>(), anyRack: false };
      cur.qty += w.qty;
      if (w.rack_id) cur.named.add(w.rack_id);
      else cur.anyRack = true;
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
    const base = rackMoveStamp(companyId, docNo, performedBy, warehouseId);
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
        const byRack = new Map<string, Array<{ row: RackPlacementRow; take: number }>>();
        for (const p of planTakeOff((rows ?? []) as RackPlacementRow[], w.variant_key, delta, w.named, w.anyRack)) {
          (byRack.get(p.row.rack_id) ?? byRack.set(p.row.rack_id, []).get(p.row.rack_id)!).push(p);
        }
        for (const [rackId, takes] of byRack) {
          const took = await takeOffRack(sb, companyId, {
            ...base, movement_type: 'STOCK_OUT', rack_id: rackId, rack_label: racks.get(rackId)?.rack ?? null,
            item_code: w.item_code, variant_key: w.variant_key, product_name: w.product_name, reason: outReason,
          }, takes, racks.get(rackId)?.rack ?? rackId);
          removed += took;
          touched.add(rackId);
        }
      } else if (delta < 0) {
        let left = -delta;
        const today = todayMyt();
        for (const s of [...takenBySpot.values()].filter((t) => itemKey(t.item_code, t.variant_key) === k && t.qty > 0)) {
          if (left <= 0) break;
          const back = Math.min(s.qty, left);
          await placeOnRack(sb, companyId, {
            ...base, movement_type: 'STOCK_IN', rack_id: s.rack_id, rack_label: racks.get(s.rack_id)?.rack ?? null,
            item_code: s.item_code, variant_key: s.variant_key, product_name: s.product_name, quantity: back, reason: backReason,
          }, {
            company_id: companyId, rack_id: s.rack_id, item_code: s.item_code, variant_key: s.variant_key,
            product_name: s.product_name, source_doc_no: docNo, qty: back, stocked_in_date: today, notes: backReason,
          }, racks.get(s.rack_id)?.rack ?? s.rack_id);
          placed += back;
          left -= back;
          touched.add(s.rack_id);
        }
      }
    }
    return { placed, removed, skipped: 0, error: null };
  } catch (e) {
    return { placed: 0, removed: 0, skipped: 0, error: e instanceof Error ? e.message : String(e) };
  } finally {
    for (const id of touched) await refreshRackStatus(sb, id);
  }
}

/** The document reasons, one place so post / edit / cancel agree. */
/** Who, which company and which document every rack movement row is stamped with — one home for the
    rack-ledger syncs (documents and stock take). */
export function rackMoveStamp(companyId: number, docNo: string, performedBy: string | null, warehouseId: string | null): {
  company_id: number; source_doc_no: string; performed_by: string | null; warehouse_id: string | null;
} {
  return { company_id: companyId, source_doc_no: docNo, performed_by: performedBy, warehouse_id: warehouseId };
}

export const RACK_REASONS = {
  adjustment: { placed: 'Stock adjustment', removed: 'Stock adjustment edited' },
  transferIn: { placed: 'Stock transfer in', removed: 'Stock transfer in reversed' },
  transferOut: { out: 'Stock transfer out', back: 'Stock transfer out reversed' },
  adjustmentOut: { out: 'Stock adjustment write-off', back: 'Stock adjustment write-off reversed' },
  deliveryReturn: { placed: 'Delivery return', removed: 'Delivery return reversed' },
  dsRack: { out: 'DS piece moved off rack', in: 'DS piece moved onto rack' },
} as const;

/** A numbered piece changes rack (owner 2026-12-15): its units come off
 *  `fromRackId` (when it was on one) and go onto `toRackId` (when one is
 *  given), each a rack movement stamped with the DS number. */
export async function moveRackUnits(sb: any, args: {
  companyId: number; docNo: string; performedBy: string; fromRackId: string | null; toRackId: string | null;
  item_code: string; variant_key: string; product_name: string | null; qty: number;
}): Promise<string | null> {
  const { companyId, docNo, performedBy } = args;
  const touched = new Set<string>();
  try {
    const racks = await readRacks(sb, companyId, [args.fromRackId, args.toRackId].filter((x): x is string => !!x));
    const base = rackMoveStamp(companyId, docNo, performedBy, null);
    const spot = { item_code: args.item_code, variant_key: args.variant_key, product_name: args.product_name };
    if (args.fromRackId && racks.has(args.fromRackId)) {
      const r = racks.get(args.fromRackId)!;
      const { data, error } = await scopeToCompanyId(sb.from('warehouse_rack_items')
        .select('id, rack_id, qty, variant_key, stocked_in_date').eq('rack_id', r.id).eq('item_code', args.item_code), companyId);
      if (error) throw new Error(error.message);
      const takes = pickRackPlacements((data ?? []) as RackPlacementRow[], args.variant_key, args.qty);
      await takeOffRack(sb, companyId, { ...base, ...spot, warehouse_id: r.warehouse_id, movement_type: 'STOCK_OUT', rack_id: r.id, rack_label: r.rack, reason: RACK_REASONS.dsRack.out }, takes, r.rack ?? r.id);
      touched.add(r.id);
    }
    if (args.toRackId) {
      const r = racks.get(args.toRackId);
      if (!r) throw new Error('the new rack is not one of this company\'s racks');
      await placeOnRack(sb, companyId, { ...base, ...spot, warehouse_id: r.warehouse_id, movement_type: 'STOCK_IN', rack_id: r.id, rack_label: r.rack, quantity: args.qty, reason: RACK_REASONS.dsRack.in }, {
        company_id: companyId, rack_id: r.id, ...spot, source_doc_no: docNo, qty: args.qty, stocked_in_date: todayMyt(), notes: RACK_REASONS.dsRack.in,
      }, r.rack ?? r.id);
      touched.add(r.id);
    }
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    for (const id of touched) await refreshRackStatus(sb, id);
  }
}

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
