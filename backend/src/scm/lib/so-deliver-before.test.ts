import { describe, expect, test } from 'vitest';
import {
  earliestDeliverBefore,
  poLineDeliverBefore,
  poLinesWithAllocations,
  poListDeliverBefore,
  stampDeliverBeforeFromSo,
} from './so-deliver-before';

type Row = Record<string, unknown>;

class FakeQuery {
  private predicates: Array<(row: Row) => boolean> = [];
  private from = 0;
  private to = Number.MAX_SAFE_INTEGER;
  constructor(private readonly rows: Row[], private readonly reads: string[], private readonly table: string) {}
  select() { return this; }
  eq(col: string, val: unknown) { this.predicates.push((r) => String(r[col]) === String(val)); this.reads.push(`${this.table}.eq.${col}=${String(val)}`); return this; }
  in(col: string, vals: unknown[]) { this.predicates.push((r) => vals.map(String).includes(String(r[col]))); return this; }
  not(col: string, op: string, list: string) {
    const banned = list.replace(/[()"]/g, '').split(',');
    this.predicates.push((r) => !banned.includes(String(r[col])));
    return this;
  }
  order() { return this; }
  range(from: number, to: number) { this.from = from; this.to = to; return this; }
  then(resolve: (v: { data: Row[]; error: null }) => unknown) {
    const data = this.rows.filter((r) => this.predicates.every((p) => p(r))).slice(this.from, this.to + 1);
    return Promise.resolve({ data, error: null }).then(resolve);
  }
}

function fakeDb(tables: Record<string, Row[]>) {
  const reads: string[] = [];
  return { sb: { from: (t: string) => new FakeQuery(tables[t] ?? [], reads, t) }, reads };
}

const ctx = (companyId: number) => ({ get: (k: string) => (k === 'companyId' ? companyId : undefined) });

const tables = (): Record<string, Row[]> => ({
  mfg_sales_orders: [
    { doc_no: 'SO-A', company_id: 1, status: 'CONFIRMED', customer_deliver_by_date: '2026-12-20' },
    { doc_no: 'SO-B', company_id: 1, status: 'IN_PRODUCTION', customer_deliver_by_date: '2026-12-18' },
    { doc_no: 'SO-C', company_id: 1, status: 'CONFIRMED', customer_deliver_by_date: null },
    { doc_no: 'SO-X', company_id: 2, status: 'CONFIRMED', customer_deliver_by_date: '2026-12-01' },
    { doc_no: 'SO-Z', company_id: 1, status: 'CANCELLED', customer_deliver_by_date: '2026-12-02' },
  ],
  mfg_sales_order_items: [
    { id: 'a1', doc_no: 'SO-A' }, { id: 'b1', doc_no: 'SO-B' }, { id: 'c1', doc_no: 'SO-C' },
    { id: 'x1', doc_no: 'SO-X' }, { id: 'z1', doc_no: 'SO-Z' },
  ],
  purchase_order_items: [
    { id: 'p1l1', purchase_order_id: 'PO-1', so_item_id: 'a1' },
    { id: 'p1l2', purchase_order_id: 'PO-1', so_item_id: null },
    { id: 'p2l1', purchase_order_id: 'PO-2', so_item_id: 'c1' },
    { id: 'p3l1', purchase_order_id: 'PO-3', so_item_id: 'x1' },
    { id: 'p4l1', purchase_order_id: 'PO-4', so_item_id: 'z1' },
  ],
  purchase_order_item_allocations: [
    { purchase_order_item_id: 'p1l2', so_item_id: 'b1' },
  ],
});

describe('earliestDeliverBefore', () => {
  test('picks the earliest date and ignores blanks', () => {
    expect(earliestDeliverBefore(['2026-12-20', null, '', '2026-12-18T00:00:00Z', undefined])).toBe('2026-12-18');
  });
  test('no date at all is null, not an empty string', () => {
    expect(earliestDeliverBefore([null, undefined, ''])).toBeNull();
  });
});

describe('poLinesWithAllocations', () => {
  test('a line carries its own source SO line plus every allocated SO line', () => {
    expect(poLinesWithAllocations(
      [{ id: 'L1', so_item_id: 's1' }, { id: 'L2', so_item_id: null }],
      [{ purchase_order_item_id: 'L1', so_item_id: 's2' }, { purchase_order_item_id: 'L2', so_item_id: null }],
    )).toEqual([{ poItemId: 'L1', soItemIds: ['s1', 's2'] }, { poItemId: 'L2', soItemIds: [null] }]);
  });
});

describe('PO Deliver Before = earliest Deliver Before of the linked SOs', () => {
  test('the PO list value is the earliest across source and allocated SO lines', async () => {
    const { sb } = fakeDb(tables());
    const byPo = await poListDeliverBefore(sb, ctx(1), ['PO-1', 'PO-2']);
    expect(byPo.get('PO-1')).toBe('2026-12-18');
    expect(byPo.has('PO-2')).toBe(false);
  });

  test('an SO of another company is never read into this company\'s PO', async () => {
    const { sb, reads } = fakeDb(tables());
    const byPo = await poListDeliverBefore(sb, ctx(1), ['PO-3']);
    expect(byPo.has('PO-3')).toBe(false);
    expect(reads).toContain('mfg_sales_orders.eq.company_id=1');
  });

  test('a cancelled SO does not set the date', async () => {
    const { sb } = fakeDb(tables());
    expect((await poListDeliverBefore(sb, ctx(1), ['PO-4'])).has('PO-4')).toBe(false);
  });

  test('each PO line gets the Deliver Before of its own SOs; unlinked lines stay blank', async () => {
    const { sb } = fakeDb(tables());
    const byLine = await poLineDeliverBefore(sb, ctx(1), [
      { poItemId: 'L-src', soItemIds: ['a1'] },
      { poItemId: 'L-both', soItemIds: ['a1', 'b1'] },
      { poItemId: 'L-none', soItemIds: [null] },
      { poItemId: 'L-blank-so', soItemIds: ['c1'] },
    ]);
    expect(Object.fromEntries(byLine)).toEqual({ 'L-src': '2026-12-20', 'L-both': '2026-12-18' });
  });
});

describe('DO Deliver Before comes from its SO', () => {
  test('stamps the SO date, blank when the SO has none or is another company', async () => {
    const { sb } = fakeDb(tables());
    const rows: Row[] = [{ so_doc_no: 'SO-A' }, { so_doc_no: 'SO-C' }, { so_doc_no: 'SO-X' }, { so_doc_no: null }];
    await stampDeliverBeforeFromSo(sb, ctx(1), rows);
    expect(rows.map((r) => r.customer_deliver_by_date)).toEqual(['2026-12-20', null, null, null]);
  });
});
