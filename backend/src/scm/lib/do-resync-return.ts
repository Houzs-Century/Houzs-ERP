// Giving units of a shipped DO back to stock when its lines are edited (qty
// lowered, line deleted, or the line's spec changed so its units move bucket).
// Used by resyncInventoryForDo (routes/delivery-orders-mfg.ts).
//
// The units go back to the lots that paid for them, through
// scm.fn_return_do_units_at_cost (mig 0291, fixed by 20261111T0100). There is no
// fallback any more. Until 2026-11-10 a failed call wrote a plain IN instead, and
// the FIFO trigger turned that IN into a NEW lot sourced from the DO: no GRN, no
// PO, and the original lot still consumed. The call failed every time (the route
// sent p_item_code, the function's parameter is p_product_code; and the function
// body ordered by a column that does not exist), so every shipped-DO edit since
// #2447 minted such a lot. 2990-DO-2611-016 then showed a rack but no PO.
//
// A failed return now writes nothing. The edit stands, an audit row names the
// buckets, and the next save of the DO recomputes the same delta and tries again.
// A ledger that lags an edit can be caught up; a lot with no origin cannot be
// traced back.

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST shim, as in the route */

export const DO_RETURN_NOTES = 'Resync: line qty reduced / line deleted (shipped DO).';
export const DO_RAISE_NOTES = 'Resync: line qty increased / line added (shipped DO).';
export const DO_REVERSE_NOTES = 'Delivery order reversed - stock returned to shelf.';

const DO_LINE_TAG = /\[DO line ([^\]]+)\]/;
/** A movement's note, naming the DO line whose edit caused it. */
export const noteForDoLine = (note: string, doLineId: string | null): string => (doLineId ? `${note} [DO line ${doLineId}]` : note);
const doLineOf = (notes: string | null | undefined): string | null => DO_LINE_TAG.exec(notes ?? '')?.[1] ?? null;

export type DoUnitReturn = {
  warehouse_id: string;
  item_code: string;
  variant_key: string;
  batch_no: string | null;
  qty: number;
  correction_seq: number;
};

export type DoStockMove = {
  movement_type: string; batch_no?: string | null; qty: number | null; correction_seq?: number | null; created_at?: string | null; notes?: string | null;
};
export type LineHolding = { id: string; qty: number; created_at?: string | null };

/** Which batches a return comes off when no line of the DO names one any more. A
 *  raise names its line, so a line that was not edited keeps the units it was raised
 *  by. Beyond those, each remaining line keeps the OLDEST units that left since it
 *  was added (a raise ships after the line's own units, and a line cannot hold a unit
 *  that left before it existed), never one raised for another line. What no line keeps
 *  goes back. fn_return_do_units_at_cost matches the batch exactly. */
export function splitReturnByBatch(
  moves: readonly DoStockMove[], lines: readonly LineHolding[], qty: number, editedLineId: string | null,
): Array<{ batch_no: string | null; qty: number }> {
  const at = (v: string | null | undefined, missing: number) => (v ? new Date(v).getTime() : missing);
  const oldestFirst = [...moves].sort((a, b) => Number(a.correction_seq ?? 0) - Number(b.correction_seq ?? 0));
  const held = oldestFirst.filter((m) => m.movement_type === 'OUT')
    .map((m) => ({ batch: m.batch_no ?? '', left: at(m.created_at, Infinity), qty: Number(m.qty ?? 0), raisedFor: doLineOf(m.notes) }));
  const take = (from: typeof held, want: number): number => {
    let need = want;
    for (const h of from) {
      const n = Math.max(0, Math.min(need, h.qty));
      h.qty -= n;
      need -= n;
    }
    return want - need;
  };
  for (const m of oldestFirst) {
    if (m.movement_type !== 'IN') continue;
    const line = doLineOf(m.notes);
    const newestOfBatch = held.filter((h) => h.batch === (m.batch_no ?? '')).reverse();
    const back = Number(m.qty ?? 0);
    take(newestOfBatch, back - take(newestOfBatch.filter((h) => line !== null && h.raisedFor === line), back));
  }
  let toKeep = held.reduce((sum, h) => sum + h.qty, 0) - qty;
  const newestLineFirst = lines.map((l) => ({ id: l.id, need: l.qty, added: at(l.created_at, 0) })).sort((a, b) => b.added - a.added);
  const keep = (l: (typeof newestLineFirst)[number], from: typeof held) => {
    const n = take(from, Math.min(l.need, toKeep));
    l.need -= n;
    toKeep -= n;
  };
  for (const l of newestLineFirst) if (l.id !== editedLineId) keep(l, held.filter((h) => h.raisedFor === l.id));
  for (const l of newestLineFirst) keep(l, held.filter((h) => h.left >= l.added && (h.raisedFor === null || h.raisedFor === l.id)));
  take(held, toKeep);
  const out = new Map<string, number>();
  for (const h of held) if (h.qty > 0) out.set(h.batch, (out.get(h.batch) ?? 0) + h.qty);
  return [...out].map(([batch, n]) => ({ batch_no: batch || null, qty: n }));
}

/** The RPC arguments, named EXACTLY as the SQL function's parameters. PostgREST
 *  matches a function by its argument names; one wrong name is "function not
 *  found", which is how this call failed for three months. Pinned by
 *  tests/doResyncReturnContract.test.ts against the latest migration. */
export function returnAtCostArgs(doId: string, r: DoUnitReturn, performedBy: string | null, notes: string): Record<string, unknown> {
  return {
    p_do_id: doId,
    p_warehouse_id: r.warehouse_id,
    p_product_code: r.item_code,
    p_variant_key: r.variant_key,
    p_batch_no: r.batch_no,
    p_qty: r.qty,
    p_correction_seq: r.correction_seq,
    p_performed_by: performedBy ?? null,
    p_notes: notes,
  };
}

/** Return each bucket's units at original lot cost. Buckets are independent, so
 *  one failure does not stop the rest. Never throws. */
export async function returnDoUnitsAtCost(
  sb: any, doId: string, returns: DoUnitReturn[], performedBy: string | null, notes: string,
): Promise<{ handled: DoUnitReturn[]; failed: Array<{ ret: DoUnitReturn; reason: string }> }> {
  const handled: DoUnitReturn[] = [];
  const failed: Array<{ ret: DoUnitReturn; reason: string }> = [];
  for (const r of returns) {
    try {
      const { error } = await sb.rpc('fn_return_do_units_at_cost', returnAtCostArgs(doId, r, performedBy, notes));
      if (error) failed.push({ ret: r, reason: error.message ?? 'unknown' });
      else handled.push(r);
    } catch (e) {
      failed.push({ ret: r, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return { handled, failed };
}

/** The movement-shaped row reconcileUncostedAfterIn reads for a returned bucket:
 *  the restored lots can retro-cost an earlier "ship anyway" OUT like any IN. */
export function returnedAsInRow(r: DoUnitReturn): { movement_type: 'IN'; warehouse_id: string; item_code: string; variant_key: string; qty: number } {
  return { movement_type: 'IN', warehouse_id: r.warehouse_id, item_code: r.item_code, variant_key: r.variant_key, qty: r.qty };
}

export function describeFailedReturns(failed: Array<{ ret: DoUnitReturn; reason: string }>): string {
  return failed
    .map((f) => `${f.ret.item_code} [${f.ret.variant_key || '-'}] x${f.ret.qty}: ${f.reason}`)
    .join('; ');
}
