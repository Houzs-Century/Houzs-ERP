/* company-scope-file: every read and write here carries the caller's company
   predicate (scopeToCompanyId); the rack rows are keyed by this GRN's id. */
import { scopeToCompanyId } from './companyScope';
import { pgrestIn } from './pgrest-in-list';
import { pairReversalRows, type DocMove } from './reversal-pairing';
import { refreshRackStatus } from './grn-rack-sync';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, untyped rows (same as the sibling stock libs). */
type Db = any;

export type RelocLine = {
  item_code: string;
  variant_key: string;
  product_name: string | null;
  qty: number;
  batch_no: string | null;
  fallback_cost_sen: number;
};

export type RelocCtx = { oldWh: string; newWh: string; grnId: string; grnNo: string; performedBy: string | null };

export type RelocRow = {
  id: string;
  movement_type: 'OUT' | 'IN';
  warehouse_id: string;
  item_code: string;
  variant_key: string;
  product_name: string | null;
  qty: number;
  batch_no: string | null;
  unit_cost_sen?: number;
  reverses_movement_id?: string | null;
  source_doc_type: 'GRN';
  source_doc_id: string;
  source_doc_no: string;
  performed_by: string | null;
  notes: string;
};

type OutPiece = RelocLine & { reverses_movement_id?: string | null };

/** The OUT side of a warehouse change, split across the GRN's own receipts
 *  in the old warehouse, each piece naming the receipt it takes back, so the
 *  FIFO trigger empties exactly the lot that receipt created (4A). */
export function relocationOutPieces(lines: ReadonlyArray<RelocLine>, ctx: RelocCtx, docMoves: ReadonlyArray<DocMove>): OutPiece[] {
  const rows = lines.map((l) => ({ ...l, movement_type: 'OUT' as const, warehouse_id: ctx.oldWh }));
  return pairReversalRows(rows, docMoves).map(({ movement_type: _m, warehouse_id: _w, ...rest }) => rest);
}

/**
 * OUT of the old warehouse, IN to the new one, as [OUT, IN] pairs. Each IN
 * carries the batch and the exact unit cost of the lot its OUT empties (the
 * receipt's own lot), falling back to the line's landed cost only for units no
 * receipt lot accounts for. The IN is deliberately unnamed: it is the GRN's
 * receipt in the new warehouse, so a later cancel or qty cut takes back out of
 * exactly its lot. Ids are minted here so the undo can name each row.
 */
export function relocationRows(
  pieces: ReadonlyArray<OutPiece>, lotCost: ReadonlyMap<string, number>, ctx: RelocCtx, newId: () => string,
): RelocRow[] {
  const out: RelocRow[] = [];
  for (const p of pieces) {
    const base = {
      item_code: p.item_code, variant_key: p.variant_key, product_name: p.product_name, qty: p.qty, batch_no: p.batch_no,
      source_doc_type: 'GRN' as const, source_doc_id: ctx.grnId, source_doc_no: ctx.grnNo, performed_by: ctx.performedBy,
    };
    const cost = p.reverses_movement_id ? lotCost.get(p.reverses_movement_id) : undefined;
    out.push(
      { ...base, id: newId(), movement_type: 'OUT', warehouse_id: ctx.oldWh, reverses_movement_id: p.reverses_movement_id ?? null, notes: 'GRN warehouse changed — out of old warehouse' },
      { ...base, id: newId(), movement_type: 'IN', warehouse_id: ctx.newWh, unit_cost_sen: cost ?? p.fallback_cost_sen, notes: 'GRN warehouse changed — into new warehouse' },
    );
  }
  return out;
}

/** Putting a relocation back after the header save failed: take each IN back
 *  out of the lot it created and put each OUT back into the lots it emptied. */
export function relocationUndoRows(rows: ReadonlyArray<RelocRow>, newId: () => string): RelocRow[] {
  return rows.map((r) => ({
    ...r,
    id: newId(),
    movement_type: r.movement_type === 'OUT' ? 'IN' as const : 'OUT' as const,
    unit_cost_sen: undefined,
    reverses_movement_id: r.id,
    notes: 'GRN warehouse change undone — header save failed',
  }));
}

/** Unit cost of the lot(s) each named receipt created, qty-weighted. */
export async function ownLotCosts(sb: Db, companyId: number, movementIds: ReadonlyArray<string>): Promise<Map<string, number> | Error> {
  const ids = [...new Set(movementIds.filter(Boolean))];
  if (ids.length === 0) return new Map();
  const { data, error } = await pgrestIn(scopeToCompanyId(sb.from('inventory_lots').select('movement_id, qty_received, unit_cost_sen'), companyId), 'movement_id', ids);
  if (error) return new Error((error as { message?: string }).message ?? String(error));
  const acc = new Map<string, { q: number; sen: number }>();
  for (const l of (data ?? []) as Array<{ movement_id: string; qty_received: number | null; unit_cost_sen: number | null }>) {
    const q = Math.max(0, Number(l.qty_received ?? 0));
    const cur = acc.get(l.movement_id) ?? { q: 0, sen: 0 };
    acc.set(l.movement_id, { q: cur.q + q, sen: cur.sen + q * Number(l.unit_cost_sen ?? 0) });
  }
  return new Map([...acc].filter(([, v]) => v.q > 0).map(([k, v]) => [k, Math.round(v.sen / v.q)]));
}

/**
 * The goods left the old warehouse, so they are no longer on its racks: take
 * this GRN's own placements there off (a STOCK_OUT each) and clear the line
 * rack choices that point at old-warehouse racks, so the receipt does not
 * name a rack its goods are not on. Placements on a new-warehouse rack stay.
 */
export async function takeGrnOffOldRacks(
  sb: Db, companyId: number, args: { grnId: string; grnNo: string; userId: string | null; oldWh: string },
): Promise<{ removed: number; error: string | null }> {
  try {
    const { data: racks, error: rErr } = await scopeToCompanyId(sb.from('warehouse_racks').select('id, rack').eq('warehouse_id', args.oldWh), companyId);
    if (rErr) throw new Error(rErr.message);
    const label = new Map(((racks ?? []) as Array<{ id: string; rack: string | null }>).map((r) => [r.id, r.rack]));
    if (label.size === 0) return { removed: 0, error: null };
    const { data: items, error: iErr } = await scopeToCompanyId(sb.from('warehouse_rack_items')
      .select('id, rack_id, item_code, variant_key, product_name, qty').eq('source_grn_id', args.grnId), companyId);
    if (iErr) throw new Error(iErr.message);
    const mine = ((items ?? []) as Array<{ id: string; rack_id: string; item_code: string; variant_key: string | null; product_name: string | null; qty: number }>)
      .filter((i) => label.has(i.rack_id));
    let removed = 0;
    if (mine.length > 0) {
      const { error: dErr } = await scopeToCompanyId(sb.from('warehouse_rack_items').delete().in('id', mine.map((i) => i.id)), companyId);
      if (dErr) throw new Error(dErr.message);
      const { error: mErr } = await sb.from('warehouse_rack_movements').insert(mine.map((i) => ({
        company_id: companyId, movement_type: 'STOCK_OUT', rack_id: i.rack_id, rack_label: label.get(i.rack_id) ?? null,
        warehouse_id: args.oldWh, item_code: i.item_code, variant_key: i.variant_key, product_name: i.product_name,
        source_doc_no: args.grnNo, quantity: i.qty, reason: 'GRN warehouse changed', performed_by: args.userId,
      })));
      if (mErr) throw new Error(mErr.message);
      removed = mine.reduce((s, i) => s + Number(i.qty), 0);
      for (const rackId of new Set(mine.map((i) => i.rack_id))) await refreshRackStatus(sb, rackId);
    }
    const oldRackIds = [...label.keys()];
    const { data: lines, error: lErr } = await scopeToCompanyId(sb.from('grn_items').select('id').eq('grn_id', args.grnId), companyId);
    if (lErr) throw new Error(lErr.message);
    const lineIds = ((lines ?? []) as Array<{ id: string }>).map((l) => l.id);
    if (lineIds.length > 0) {
      const { error: cErr } = await pgrestIn(scopeToCompanyId(sb.from('grn_items').update({ rack_id: null }).eq('grn_id', args.grnId), companyId), 'rack_id', oldRackIds);
      if (cErr) throw new Error(cErr.message);
      const { error: sErr } = await pgrestIn(scopeToCompanyId(sb.from('grn_item_racks').delete().in('grn_item_id', lineIds), companyId), 'rack_id', oldRackIds);
      if (sErr) throw new Error(sErr.message);
    }
    return { removed, error: null };
  } catch (e) {
    return { removed: 0, error: e instanceof Error ? e.message : String(e) };
  }
}
