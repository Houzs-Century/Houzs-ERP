import { describe, expect, test } from 'vitest';
import {
  buildOnLoanRows, isLoanWarehouseType, loanTakenByOtherDos, pickLoanExits, planLoanLeg, splitDoLineLegs, syncLoanLeg, type LoanDocMove,
} from './loan-warehouse';
import { isNonSellingWarehouseType, warehouseCanPromise } from './non-selling-warehouse';
import { fillStockAgainstDemand, locationKindOf, stockScopeKeeps } from './procurement-period';
import { stockBucketOf } from './stock-bucket';
import { ownWarehouseLegs, resolveDoLineStock, resolveDoLineWarehouses } from './do-line-warehouses';
import { DO_SHIPPED_STATES } from '../shared/do-shipped-states';

const LOAN = 'wh-loan';
const KL = 'wh-kl';

const mv = (p: Partial<LoanDocMove> & { id: string; movement_type: string; warehouse_id: string; qty: number }): LoanDocMove => ({
  item_code: 'MATT-A', variant_key: '', batch_no: null, unit_cost_sen: null, total_cost_sen: null, product_name: 'Mattress A', ...p,
});

describe('ON LOAN warehouse type', () => {
  test('loan stock is never promised to a sales order line', () => {
    expect(isLoanWarehouseType('loan')).toBe(true);
    expect(isNonSellingWarehouseType('loan')).toBe(true);
    expect(warehouseCanPromise(LOAN, new Set([LOAN]))).toBe(false);
  });

  test('loan stock is not dead stock, not MRP free stock, not in any stock scope', () => {
    expect(locationKindOf('loan')).toBe('loan');
    for (const scope of ['all', 'no_display', 'no_display_service', 'others', 'warehouse'] as const) {
      expect(stockScopeKeeps(scope, 'loan')).toBe(false);
    }
    const loanRow = { itemCode: 'MATT-A', variantKey: '', kind: 'loan' as const, qty: 3 };
    const whRow = { itemCode: 'MATT-A', variantKey: '', kind: 'warehouse' as const, qty: 1 };
    const fill = fillStockAgainstDemand([loanRow, whRow], new Map([['MATT-A|', { scheduled: 2, unscheduled: 0 }]]), () => 10);
    expect(fill.get(loanRow)).toEqual({ needed: 0, buffer: 0, dead: 0 });
    expect(fill.get(whRow)).toEqual({ needed: 1, buffer: 0, dead: 0 });
  });

  test('loan stock never lands in the customer closing stock', () => {
    expect(stockBucketOf({ type: 'loan', stock_bucket: null })).toBe('others');
  });
});

describe('planLoanLeg: the ON LOAN warehouse mirrors the note exactly', () => {
  test('a shipped note puts the same units on loan at the value that left the warehouse', () => {
    const plan = planLoanLeg([
      mv({ id: 'o1', movement_type: 'OUT', warehouse_id: KL, qty: 2, total_cost_sen: 101, batch_no: 'B1' }),
    ], LOAN, 'note');
    expect(plan).toEqual([{ movement_type: 'IN', item_code: 'MATT-A', variant_key: '', product_name: 'Mattress A', qty: 2, unit_cost_sen: 51, batch_no: 'B1' }]);
  });

  test('a note already mirrored writes nothing (re-run is a no-op)', () => {
    expect(planLoanLeg([
      mv({ id: 'o1', movement_type: 'OUT', warehouse_id: KL, qty: 2, total_cost_sen: 100 }),
      mv({ id: 'i1', movement_type: 'IN', warehouse_id: LOAN, qty: 2, unit_cost_sen: 50, total_cost_sen: 100 }),
    ], LOAN, 'note')).toEqual([]);
  });

  test('a cancelled note takes every loaned unit back out of ON LOAN', () => {
    const plan = planLoanLeg([
      mv({ id: 'o1', movement_type: 'OUT', warehouse_id: KL, qty: 2, total_cost_sen: 100 }),
      mv({ id: 'i1', movement_type: 'IN', warehouse_id: LOAN, qty: 2, total_cost_sen: 100 }),
      mv({ id: 'r1', movement_type: 'IN', warehouse_id: KL, qty: 2, total_cost_sen: 100, reverses_movement_id: 'o1' }),
    ], LOAN, 'note');
    expect(plan).toEqual([{ movement_type: 'OUT', item_code: 'MATT-A', variant_key: '', product_name: 'Mattress A', qty: 2, unit_cost_sen: null, batch_no: null }]);
  });

  test('a return takes the returned units off loan; cancelling the return puts them back', () => {
    expect(planLoanLeg([mv({ id: 'ri', movement_type: 'IN', warehouse_id: KL, qty: 1, total_cost_sen: 50 })], LOAN, 'return'))
      .toEqual([{ movement_type: 'OUT', item_code: 'MATT-A', variant_key: '', product_name: 'Mattress A', qty: 1, unit_cost_sen: null, batch_no: null }]);
    expect(planLoanLeg([
      mv({ id: 'ri', movement_type: 'IN', warehouse_id: KL, qty: 1, total_cost_sen: 50 }),
      mv({ id: 'lo', movement_type: 'OUT', warehouse_id: LOAN, qty: 1, total_cost_sen: 50 }),
      mv({ id: 'ro', movement_type: 'OUT', warehouse_id: KL, qty: 1, total_cost_sen: 50 }),
    ], LOAN, 'return')).toEqual([{ movement_type: 'IN', item_code: 'MATT-A', variant_key: '', product_name: 'Mattress A', qty: 1, unit_cost_sen: null, batch_no: null }]);
  });
});

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>, inserted: Row[]) {
  const mk = (table: string) => {
    const state = { rows: [...(tables[table] ?? [])], single: false };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- chainable PostgREST fake
    const proxy: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') {
          const result = state.single ? { data: state.rows[0] ?? null, error: null, count: state.rows.length } : { data: state.rows, error: null, count: state.rows.length };
          return (f: (v: unknown) => unknown, r?: (e: unknown) => unknown) => Promise.resolve(result).then(f, r);
        }
        if (prop === 'eq') return (c: string, v: unknown) => { state.rows = state.rows.filter((x) => x[c] === v); return proxy; };
        if (prop === 'neq') return (c: string, v: unknown) => { state.rows = state.rows.filter((x) => x[c] !== v); return proxy; };
        if (prop === 'in') return (c: string, vs: unknown[]) => { state.rows = state.rows.filter((x) => vs.includes(x[c])); return proxy; };
        if (prop === 'gt') return (c: string, v: number) => { state.rows = state.rows.filter((x) => Number(x[c]) > v); return proxy; };
        if (prop === 'range') return (a: number, b: number) => { state.rows = state.rows.slice(a, b + 1); return proxy; };
        if (prop === 'limit') return (n: number) => { state.rows = state.rows.slice(0, n); return proxy; };
        if (prop === 'maybeSingle' || prop === 'single') return () => { state.single = true; return proxy; };
        if (prop === 'insert') return (p: Row | Row[]) => { const rs = Array.isArray(p) ? p : [p]; if (table === 'inventory_movements') inserted.push(...rs); state.rows = rs; return proxy; };
        return () => proxy;
      },
    });
    return proxy;
  };
  return { from: (t: string) => mk(t), rpc: () => Promise.resolve({ data: null, error: null }) };
}

describe('syncLoanLeg: every reversing row names what it undoes (exact reversal)', () => {
  test('cancelling a note names the loan IN, so the trigger empties that very lot', async () => {
    const inserted: Row[] = [];
    const sb = fakeSb({
      inventory_movements: [
        { id: 'o1', source_doc_id: 'cn1', source_doc_type: 'CS_DO', company_id: 1, movement_type: 'OUT', warehouse_id: KL, item_code: 'MATT-A', variant_key: '', qty: 1, total_cost_sen: 70 },
        { id: 'i1', source_doc_id: 'cn1', source_doc_type: 'STOCK_TRANSFER', company_id: 1, movement_type: 'IN', warehouse_id: LOAN, item_code: 'MATT-A', variant_key: '', qty: 1, total_cost_sen: 70, created_at: '2026-12-08T01:00:00Z' },
        { id: 'r1', source_doc_id: 'cn1', source_doc_type: 'STOCK_TRANSFER', company_id: 1, movement_type: 'IN', warehouse_id: KL, item_code: 'MATT-A', variant_key: '', qty: 1, total_cost_sen: 70, reverses_movement_id: 'o1' },
      ],
    }, inserted);
    const res = await syncLoanLeg(sb, { mode: 'note', docId: 'cn1', docNo: 'HC-CN-1', cancelled: true, companyId: 1, loanWh: LOAN, performedBy: null, docTypes: ['CS_DO', 'STOCK_TRANSFER'], noteIds: [] });
    expect(res.errors).toEqual([]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ movement_type: 'OUT', warehouse_id: LOAN, qty: 1, reverses_movement_id: 'i1', source_doc_no: 'HC-CN-1-CANCEL', company_id: 1 });
  });

  test('a return names the note\'s loan IN, not whatever lot is oldest', async () => {
    const inserted: Row[] = [];
    const sb = fakeSb({
      inventory_movements: [
        { id: 'li', source_doc_id: 'cn1', source_doc_type: 'STOCK_TRANSFER', company_id: 1, movement_type: 'IN', warehouse_id: LOAN, item_code: 'MATT-A', variant_key: '', qty: 2, total_cost_sen: 140 },
        { id: 'ri', source_doc_id: 'cr1', source_doc_type: 'CS_DR', company_id: 1, movement_type: 'IN', warehouse_id: KL, item_code: 'MATT-A', variant_key: '', qty: 1, total_cost_sen: 70 },
      ],
    }, inserted);
    const res = await syncLoanLeg(sb, { mode: 'return', docId: 'cr1', docNo: 'HC-CR-1', cancelled: false, companyId: 1, loanWh: LOAN, performedBy: null, docTypes: ['CS_DR', 'STOCK_TRANSFER'], noteIds: ['cn1'] });
    expect(res.errors).toEqual([]);
    expect(inserted).toEqual([expect.objectContaining({ movement_type: 'OUT', warehouse_id: LOAN, qty: 1, reverses_movement_id: 'li', source_doc_id: 'cr1' })]);
  });
});

describe('exit A: the DO for a loaned-and-sold SO line ships from ON LOAN', () => {
  const heads = new Map([['cn1', { status: 'DISPATCHED', company_id: 1 }], ['cn2', { status: 'CANCELLED', company_id: 1 }]]);
  const loanByCo = new Map([[1, LOAN]]);
  const so = new Map([['so1', { item_code: 'MATT-A' }], ['so2', { item_code: 'MATT-B' }]]);

  test('a linked, shipped, on-loan note line of the same item sends the line to ON LOAN', () => {
    const cn = [{ id: 'l1', so_item_id: 'so1', item_code: 'MATT-A', qty: 1, consignment_delivery_order_id: 'cn1' }];
    expect(pickLoanExits(so, cn, heads, loanByCo, new Set(['cn1']), new Map(), DO_SHIPPED_STATES)).toEqual(new Map([['so1', { warehouseId: LOAN, lentQty: 1 }]]));
  });

  test('no exit for a different item, a cancelled note, a note never on loan, a fully returned line, or no ON LOAN warehouse', () => {
    const line = { id: 'l1', so_item_id: 'so1', item_code: 'MATT-A', qty: 1, consignment_delivery_order_id: 'cn1' };
    expect(pickLoanExits(so, [{ ...line, so_item_id: 'so2' }], heads, loanByCo, new Set(['cn1']), new Map(), DO_SHIPPED_STATES).size).toBe(0);
    expect(pickLoanExits(so, [{ ...line, consignment_delivery_order_id: 'cn2' }], heads, loanByCo, new Set(['cn2']), new Map(), DO_SHIPPED_STATES).size).toBe(0);
    expect(pickLoanExits(so, [line], heads, loanByCo, new Set(), new Map(), DO_SHIPPED_STATES).size).toBe(0);
    expect(pickLoanExits(so, [line], heads, loanByCo, new Set(['cn1']), new Map([['l1', 1]]), DO_SHIPPED_STATES).size).toBe(0);
    expect(pickLoanExits(so, [line], heads, new Map(), new Set(['cn1']), new Map(), DO_SHIPPED_STATES).size).toBe(0);
  });

  test('resolveDoLineWarehouses picks ON LOAN for the linked line and the SO warehouse for the rest', async () => {
    const sb = fakeSb({
      mfg_sales_order_items: [{ id: 'so1', warehouse_id: KL, item_code: 'MATT-A' }, { id: 'so2', warehouse_id: KL, item_code: 'MATT-B' }],
      consignment_delivery_order_items: [{ id: 'l1', so_item_id: 'so1', item_code: 'MATT-A', qty: 1, consignment_delivery_order_id: 'cn1' }],
      consignment_delivery_orders: [{ id: 'cn1', status: 'DISPATCHED', company_id: 1 }],
      warehouses: [{ id: LOAN, company_id: 1, code: 'ON LOAN', type: 'loan' }, { id: KL, company_id: 1, code: 'KL WAREHOUSE', type: 'warehouse' }],
      inventory_movements: [{ id: 'li', source_doc_id: 'cn1', warehouse_id: LOAN, movement_type: 'IN' }],
      consignment_delivery_return_items: [],
      consignment_delivery_returns: [],
    }, []);
    const out = await resolveDoLineWarehouses(sb, [{ id: 'd1', so_item_id: 'so1', qty: 1 }, { id: 'd2', so_item_id: 'so2', qty: 1 }], null, 1, 'do1');
    expect(out.get('d1')).toBe(LOAN);
    expect(out.get('d2')).toBe(KL);
  });
});

describe('partial loan exit: a partly lent SO line splits (owner 2026-12-08)', () => {
  const world = (extra: Record<string, Row[]> = {}): Record<string, Row[]> => ({
    mfg_sales_order_items: [{ id: 'so1', warehouse_id: KL, item_code: 'MATT-A' }],
    consignment_delivery_order_items: [{ id: 'l1', so_item_id: 'so1', item_code: 'MATT-A', qty: 1, consignment_delivery_order_id: 'cn1' }],
    consignment_delivery_orders: [{ id: 'cn1', status: 'DISPATCHED', company_id: 1 }],
    warehouses: [{ id: LOAN, company_id: 1, code: 'ON LOAN', type: 'loan' }, { id: KL, company_id: 1, code: 'KL WAREHOUSE', type: 'warehouse' }],
    inventory_movements: [{ id: 'li', source_doc_id: 'cn1', warehouse_id: LOAN, movement_type: 'IN' }],
    consignment_delivery_return_items: [],
    consignment_delivery_returns: [],
    delivery_order_items: [{ id: 'd1', delivery_order_id: 'do1', so_item_id: 'so1', item_code: 'MATT-A', qty: 3 }],
    ...extra,
  });
  const failing = (tables: Record<string, Row[]>, table: string) => {
    const sb = fakeSb(tables, []);
    return { ...sb, from: (t: string) => (t === table
      ? new Proxy({}, { get: (_x, p) => (p === 'then'
        ? (f: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'boom' } }).then(f)
        : () => failing(tables, table).from(t)) })
      : sb.from(t)) };
  };

  test('a 3-unit DO line whose CN lent 1: 1 from ON LOAN, 2 from the SO warehouse', async () => {
    const r = await resolveDoLineStock(fakeSb(world(), []), [{ id: 'd1', so_item_id: 'so1', qty: 3 }], null, 1, 'do1');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.legs.get('d1')).toEqual([{ warehouseId: LOAN, qty: 1, fromLoan: true }, { warehouseId: KL, qty: 2, fromLoan: false }]);
    expect(r.primary.get('d1')).toBe(KL);
    const rack = ownWarehouseLegs(r.legs, [{ id: 'd1', qty: 3 }]);
    expect(rack.items).toEqual([{ id: 'd1', qty: 2 }]);
    expect(rack.lineWh.get('d1')).toBe(KL);
  });

  test('a fully lent line still ships all from ON LOAN', async () => {
    const r = await resolveDoLineStock(fakeSb(world(), []), [{ id: 'd1', so_item_id: 'so1', qty: 1 }], null, 1, 'do1');
    expect(r.ok && r.legs.get('d1')).toEqual([{ warehouseId: LOAN, qty: 1, fromLoan: true }]);
    expect(r.ok && r.primary.get('d1')).toBe(LOAN);
  });

  test('the lent unit already left ON LOAN on an earlier DO: this DO ships all from its warehouse', async () => {
    const tables = world({
      delivery_order_items: [
        { id: 'd0', delivery_order_id: 'do0', so_item_id: 'so1', item_code: 'MATT-A', qty: 1 },
        { id: 'd1', delivery_order_id: 'do1', so_item_id: 'so1', item_code: 'MATT-A', qty: 2 },
      ],
      inventory_movements: [
        { id: 'li', source_doc_id: 'cn1', warehouse_id: LOAN, movement_type: 'IN' },
        { id: 'o0', source_doc_type: 'DO', source_doc_id: 'do0', warehouse_id: LOAN, movement_type: 'OUT', item_code: 'MATT-A', qty: 1 },
      ],
    });
    const r = await resolveDoLineStock(fakeSb(tables, []), [{ id: 'd1', so_item_id: 'so1', qty: 2 }], null, 1, 'do1');
    expect(r.ok && r.legs.get('d1')).toEqual([{ warehouseId: KL, qty: 2, fromLoan: false }]);
  });

  test('a loan read that fails fails the post: never a silent fall back to the SO warehouse', async () => {
    for (const table of ['consignment_delivery_order_items', 'consignment_delivery_orders', 'consignment_delivery_return_items', 'delivery_order_items']) {
      const sb = failing(world(), table);
      const r = await resolveDoLineStock(sb, [{ id: 'd1', so_item_id: 'so1', qty: 3 }], null, 1, 'do1');
      expect(r.ok, table).toBe(false);
      if (!r.ok) expect(r.reason, table).toMatch(/on loan.*no stock was moved/);
      await expect(resolveDoLineWarehouses(sb, [{ id: 'd1', so_item_id: 'so1', qty: 3 }], null, 1, 'do1'), table).rejects.toThrow(/on loan/);
    }
  });

  test('splitDoLineLegs: two lines of one DO share what is left on loan in line order', () => {
    const exits = new Map([['so1', { warehouseId: LOAN, lentQty: 2 }]]);
    const legs = splitDoLineLegs([
      { id: 'a', soItemId: 'so1', qty: 1, ownWarehouseId: KL },
      { id: 'b', soItemId: 'so1', qty: 3, ownWarehouseId: KL },
      { id: 'c', soItemId: null, qty: 2, ownWarehouseId: KL },
    ], exits, new Map());
    expect(legs.get('a')).toEqual([{ warehouseId: LOAN, qty: 1, fromLoan: true }]);
    expect(legs.get('b')).toEqual([{ warehouseId: LOAN, qty: 1, fromLoan: true }, { warehouseId: KL, qty: 2, fromLoan: false }]);
    expect(legs.get('c')).toEqual([{ warehouseId: KL, qty: 2, fromLoan: false }]);
  });

  test('loanTakenByOtherDos: net OUT of ON LOAN per DO, capped by each line, a reversed ship counts nothing', () => {
    const taken = loanTakenByOtherDos(
      [{ deliveryOrderId: 'x', soItemId: 'so1', itemCode: 'A', qty: 1 }, { deliveryOrderId: 'y', soItemId: 'so1', itemCode: 'A', qty: 2 }],
      [
        { deliveryOrderId: 'x', itemCode: 'A', movementType: 'OUT', qty: 1 },
        { deliveryOrderId: 'y', itemCode: 'A', movementType: 'OUT', qty: 2 },
        { deliveryOrderId: 'y', itemCode: 'A', movementType: 'IN', qty: 2 },
      ],
    );
    expect(taken.get('so1')).toBe(1);
  });
});

describe('buildOnLoanRows', () => {
  test('one row per note and item, traced through the lot to its note, with the linked SO', () => {
    const rows = buildOnLoanRows(
      [
        { movement_id: 'm1', item_code: 'MATT-A', variant_key: '', qty_remaining: 1, unit_cost_sen: 70, received_at: '2026-12-02' },
        { movement_id: 'm1', item_code: 'MATT-A', variant_key: '', qty_remaining: 1, unit_cost_sen: 70, received_at: '2026-12-01' },
        { movement_id: 'm9', item_code: 'MATT-B', variant_key: '', qty_remaining: 0, unit_cost_sen: 10, received_at: null },
      ],
      new Map([['m1', { source_doc_id: 'cn1', product_name: 'Mattress A' }]]),
      new Map([['cn1', { do_number: 'HC-CN-1', do_date: '2026-12-01', debtor_code: 'C1', debtor_name: 'Customer One' }]]),
      new Map([['cn1::MATT-A', ['HC-SO-1']]]),
    );
    expect(rows).toEqual([{
      noteId: 'cn1', noteNo: 'HC-CN-1', noteDate: '2026-12-01', debtorCode: 'C1', debtorName: 'Customer One',
      itemCode: 'MATT-A', variantKey: '', description: 'Mattress A', qtyOnLoan: 2, since: '2026-12-01', soDocNos: ['HC-SO-1'], valueSen: 140,
    }]);
  });
});
