/* 4A (owner 2026-12-02): when the per-DO SQL reversal (fn_reverse_do_out) is
   not available, the DO cancel used to write an un-batched ADJUSTMENT (or a
   batched IN) at the average consumed cost, so the FIFO trigger minted a new
   lot instead of refilling the lots the shipment drew. The fallback now returns
   each bucket through fn_return_do_units_at_cost (exact lots), and a bucket it
   cannot return writes nothing and is reported. */
import { describe, expect, test } from 'vitest';
import { reverseInventoryForDo } from '../src/scm/routes/delivery-orders-mfg';

type Result = { data?: unknown; count?: number | null; error: { message: string } | null };

const MOVES = [
  { movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'SOFA-X', variant_key: 'fabric=bf-01', batch_no: 'DYE-77', qty: 2, correction_seq: null },
  { movement_type: 'OUT', warehouse_id: 'wh-1', item_code: 'CHAIR-A', variant_key: '', batch_no: null, qty: 4, correction_seq: null },
];

function fakeSb(returnRpc: (args: Record<string, unknown>) => { error: { message: string } | null }) {
  const inserts: unknown[] = [];
  const rpcs: Array<{ name: string; args: Record<string, unknown> }> = [];
  const builder = (table: string) => {
    let head = false;
    const q: Record<string, unknown> = {};
    const result = (): Result => {
      if (table === 'inventory_movements') return head ? { count: 0, error: null } : { data: MOVES, error: null };
      if (table === 'delivery_orders') return { data: { do_number: 'DO-2612-001', warehouse_id: 'wh-1', is_dropship: false, company_id: 2 }, error: null };
      return { data: [], error: null };
    };
    Object.assign(q, {
      select: (_c: string, opts?: { head?: boolean }) => { head = Boolean(opts?.head); return q; },
      eq: () => q, in: () => q, gt: () => q, is: () => q, order: () => q, limit: () => q,
      insert: (rows: unknown) => { inserts.push({ table, rows }); return Promise.resolve({ error: null }); },
      maybeSingle: () => Promise.resolve(result()),
      then: (res: (v: Result) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej),
    });
    return q;
  };
  return {
    sb: {
      from: builder,
      rpc: async (name: string, args: Record<string, unknown>) => {
        rpcs.push({ name, args });
        if (name === 'fn_reverse_do_out') return { data: null, error: { message: 'function fn_reverse_do_out does not exist' } };
        if (name === 'fn_return_do_units_at_cost') return { data: null, ...returnRpc(args) };
        return { data: null, error: null };
      },
    },
    inserts,
    rpcs,
  };
}

const movementInserts = (inserts: unknown[]) => inserts.filter((i) => (i as { table: string }).table === 'inventory_movements');

describe('DO cancel when fn_reverse_do_out is not available', () => {
  test('every bucket goes back to its exact lots through fn_return_do_units_at_cost; no averaged add-back is written', async () => {
    const h = fakeSb(() => ({ error: null }));
    const errors = await reverseInventoryForDo(h.sb, 'do-1', 'u1');
    expect(errors).toEqual([]);
    const returns = h.rpcs.filter((r) => r.name === 'fn_return_do_units_at_cost').map((r) => r.args);
    expect(returns).toHaveLength(2);
    expect(returns).toContainEqual(expect.objectContaining({ p_do_id: 'do-1', p_product_code: 'SOFA-X', p_variant_key: 'fabric=bf-01', p_batch_no: 'DYE-77', p_qty: 2, p_correction_seq: 1, p_notes: 'Delivery order reversed - stock returned to shelf.' }));
    expect(returns).toContainEqual(expect.objectContaining({ p_product_code: 'CHAIR-A', p_batch_no: null, p_qty: 4, p_correction_seq: 1 }));
    expect(movementInserts(h.inserts)).toEqual([]);
  });

  test('a bucket that cannot be returned exactly writes nothing and is reported', async () => {
    const h = fakeSb((args) => (args.p_product_code === 'SOFA-X' ? { error: { message: 'lot locked' } } : { error: null }));
    const errors = await reverseInventoryForDo(h.sb, 'do-1', 'u1');
    expect(errors).toEqual([expect.stringMatching(/could not be returned to its original lots .*SOFA-X.*lot locked/)]);
    expect(movementInserts(h.inserts)).toEqual([]);
    const audit = h.inserts.find((i) => JSON.stringify(i).includes('RECOUNT_FAILED'));
    expect(audit).toBeTruthy();
  });
});
