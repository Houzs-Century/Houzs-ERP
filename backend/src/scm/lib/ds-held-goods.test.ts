import { describe, expect, it } from 'vitest';
import { boundPoClaims, heldByBatch, heldKey, heldOrderOf } from './ds-held-goods';
import { withArrowAliases } from './fake-postgrest';

type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>) {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let cols = '';
      const q = {
        select: (c?: string) => { cols = c ?? ''; return q; },
        eq: (col: string, v: unknown) => { filters.push((r) => r[col] === v); return q; },
        in: (col: string, vs: unknown[]) => {
          if (vs.some((v) => v == null)) throw new Error(`null in ${table}.${col} filter`);
          filters.push((r) => vs.includes(r[col]));
          return q;
        },
        order: () => q,
        range: () => q,
        then: (ok: (v: { data: Row[]; error: null }) => unknown) => ok({ data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))).map((r) => withArrowAliases(r, cols)), error: null }),
      };
      return q;
    },
  };
}

const base = (over: { soStatus?: string; cancelled?: boolean; group?: string; received?: number; poStatus?: string; delivered?: number; lineVariants?: Row } = {}) => fakeDb({
  purchase_orders: [{ id: 'po1', po_number: 'HC-PO-2611-130', status: over.poStatus ?? 'RECEIVED', company_id: 1 }],
  purchase_order_items: [{ id: 'pi1', purchase_order_id: 'po1', item_code: 'HILTON (A)-(Q)', item_group: 'bedframe', variants: { fabricCode: 'RED' }, qty: 1, received_qty: over.received ?? 1, so_item_id: 'line1', company_id: 1 }],
  purchase_order_item_allocations: [],
  mfg_sales_order_items: [{ id: 'line1', doc_no: 'HC-SO-009613', item_group: over.group ?? 'bedframe', item_code: 'HILTON (A)-(Q)', qty: 1, cancelled: over.cancelled ?? false, company_id: 1,
    variants: over.lineVariants ?? { fabricCode: 'RED' }, so: { status: over.soStatus ?? 'READY_TO_SHIP' },
    dos: over.delivered ? [{ qty: over.delivered, do: { status: 'DELIVERED' } }] : [] }],
  mfg_sales_orders: [{ doc_no: 'HC-SO-009613', status: over.soStatus ?? 'READY_TO_SHIP', company_id: 1 }],
});

describe('goods an order stands on never get a DS number (owner 2026-12-16)', () => {
  it('arrived goods of a live bound line are held by that order', async () => {
    const claims = await boundPoClaims(base(), 1, ['HC-PO-2611-130']);
    expect(claims).toEqual([{ soItemId: 'line1', soDocNo: 'HC-SO-009613', batchNo: 'HC-PO-2611-130', itemCode: 'HILTON (A)-(Q)', qty: 1 }]);
    const held = heldByBatch(claims);
    expect(heldOrderOf(held, 'HILTON (A)-(Q)', ['HC-PO-2611-130'])).toEqual({ batchNo: 'HC-PO-2611-130', soDocNo: 'HC-SO-009613' });
  });

  it('a free pile is not held: pooled group, cancelled line, finished order, nothing received, another company', async () => {
    expect(await boundPoClaims(base({ group: 'accessories' }), 1, ['HC-PO-2611-130'])).toEqual([]);
    expect(await boundPoClaims(base({ cancelled: true }), 1, ['HC-PO-2611-130'])).toEqual([]);
    expect(await boundPoClaims(base({ soStatus: 'DELIVERED', delivered: 1 }), 1, ['HC-PO-2611-130'])).toEqual([]);
    expect(await boundPoClaims(base({ soStatus: 'CLOSED' }), 1, ['HC-PO-2611-130'])).toEqual([]);
    expect(await boundPoClaims(base({ lineVariants: { fabricCode: 'BLUE' } }), 1, ['HC-PO-2611-130'])).toEqual([]);
    expect(await boundPoClaims(base({ received: 0, poStatus: 'SUBMITTED' }), 1, ['HC-PO-2611-130'])).toEqual([]);
    expect(await boundPoClaims(base(), 2, ['HC-PO-2611-130'])).toEqual([]);
    expect(heldOrderOf(heldByBatch([]), 'HILTON (A)-(Q)', ['HC-PO-2611-130', null])).toBeNull();
  });

  it('the one free-supply rule (owner 2026-12-16): a finished order still owing, or a DRAFT, keeps its goods', async () => {
    for (const soStatus of ['DELIVERED', 'DRAFT']) {
      expect((await boundPoClaims(base({ soStatus }), 1, ['HC-PO-2611-130'])).map((c) => c.qty)).toEqual([1]);
    }
  });

  it('2990 dining keeps the old rule (live order, cap at line qty): no variant or delivered-units check', async () => {
    const co2 = (over: { lineVariants?: Row; delivered?: number; soStatus?: string }) => fakeDb({
      purchase_orders: [{ id: 'po1', po_number: 'DC-PO-1', status: 'RECEIVED', company_id: 2 }],
      purchase_order_items: [{ id: 'pi1', purchase_order_id: 'po1', item_code: 'TABLE', item_group: 'dining', variants: { fabricCode: 'RED' }, qty: 2, received_qty: 2, so_item_id: 'line1', company_id: 2 }],
      purchase_order_item_allocations: [],
      mfg_sales_order_items: [{ id: 'line1', doc_no: 'DC-SO-1', item_group: 'dining', item_code: 'TABLE', qty: 2, cancelled: false, company_id: 2,
        variants: over.lineVariants ?? { fabricCode: 'RED' }, so: { status: over.soStatus ?? 'READY_TO_SHIP' },
        dos: over.delivered ? [{ qty: over.delivered, do: { status: 'DELIVERED' } }] : [] }],
      mfg_sales_orders: [{ doc_no: 'DC-SO-1', status: over.soStatus ?? 'READY_TO_SHIP', company_id: 2 }],
    });
    expect((await boundPoClaims(co2({ lineVariants: { fabricCode: 'BLUE' } }), 2, ['DC-PO-1'])).map((c) => c.qty)).toEqual([2]);
    expect((await boundPoClaims(co2({ delivered: 1 }), 2, ['DC-PO-1'])).map((c) => c.qty)).toEqual([2]);
    expect(await boundPoClaims(co2({ soStatus: 'CANCELLED' }), 2, ['DC-PO-1'])).toEqual([]);
  });

  it('an allocation slice with no order line binds nothing and breaks no read', async () => {
    const db = base();
    const tables = { slices: [{ id: 's1', purchase_order_item_id: 'pi1', so_item_id: null, qty: 1, company_id: 1 }] };
    const withSlice = { from: (t: string) => (t === 'purchase_order_item_allocations' ? fakeDb({ purchase_order_item_allocations: tables.slices }).from(t) : db.from(t)) };
    expect(await boundPoClaims(withSlice, 1, ['HC-PO-2611-130'])).toEqual([]);
  });

  it('DS lots and unbatched stock are never read as PO bindings', async () => {
    expect(await boundPoClaims(base(), 1, ['HC-DS431', null])).toEqual([]);
  });

  it('a line both READY-pinned and bound by its own PO counts once', () => {
    const one = { soItemId: 'line1', soDocNo: 'HC-SO-1', batchNo: 'HC-PO-1', itemCode: 'X', qty: 1 };
    const held = heldByBatch([one, { ...one, qty: 2 }, { ...one, soItemId: 'line2', soDocNo: 'HC-SO-2' }]);
    expect(held.get(heldKey('HC-PO-1', 'X'))).toEqual({ qty: 3, soDocNo: 'HC-SO-1' });
  });
});
