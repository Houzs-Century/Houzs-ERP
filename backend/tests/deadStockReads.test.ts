import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { deadStock } from '../src/scm/routes/dead-stock';

const dead = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }));
vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); }, SCM_SYSTEM_STAFF_ID: 'sys' }));
vi.mock('../src/scm/routes/procurement-overview', () => ({ cachedDeadStockRows: () => Promise.resolve(dead.rows) }));

const WH = '11111111-1111-4111-8111-111111111111';
const WH2 = '22222222-2222-4222-8222-222222222222';
const base = (extra: Record<string, Row[]>): Record<string, Row[]> => ({
  warehouses: [{ id: WH, code: 'KL', name: 'KL', type: 'WAREHOUSE', company_id: 1 }, { id: WH2, code: 'PG', name: 'PG', type: 'WAREHOUSE', company_id: 1 }],
  inventory_movements: [], mfg_sales_order_items: [], mfg_sales_orders: [], warehouse_racks: [], warehouse_rack_items: [], purchase_orders: [],
  purchase_order_items: [], purchase_order_item_allocations: [], mfg_products: [], dead_stock_tags: [], dead_stock_seen: [], stock_transfers: [],
  inventory_lots: [], v_inventory_lots_open: [], ...extra,
});
const tag = (o: Row): Row => ({
  company_id: 1, ds_no: 'HC-DS001', variant_key: '', product_name: 'Piece', warehouse_id: WH, rack_id: null, source_batch_no: null, set_key: null,
  source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-0', source_doc_no: 'HC-ST-0', status: 'ACTIVE', void_reason: null, voided_at: null,
  printed_at: null, print_count: 0, so_item_id: null, allocated_at: null, created_at: '2026-12-15T00:00:00Z', condition: 'GOOD', set_seq: 1, set_size: 1, qty: 1, ...o,
});

async function open(sb: ReturnType<typeof fakeSb>, path: string): Promise<Row> {
  const app = new Hono();
  app.use('*', async (c, next) => {
    const set = (c as unknown as { set(k: string, v: unknown): void }).set.bind(c);
    set('supabase', sb);
    set('companyId', 1);
    set('companies', [{ id: 1, code: 'HC' }]);
    set('user', { id: 'sys' });
    set('houzsUser', { id: 9, name: 'Tester', permissions_set: new Set(['*']) });
    await next();
  });
  app.route('/dead-stock', deadStock);
  const res = await app.request(`/dead-stock${path}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Row;
}
const timesRead = (sb: ReturnType<typeof fakeSb>, table: string): number => sb.reads.filter((r) => r.table === table).length;

beforeEach(() => { dead.rows = []; });

describe('the DS number list', () => {
  test('a set names its live compartments in order and the rack shows, without asking for the set or the racks again', async () => {
    const sb = fakeSb(base({
      dead_stock_tags: [
        tag({ id: 't2', item_code: 'SOFA-CNR', set_seq: 2, set_size: 3 }), tag({ id: 't1', item_code: 'SOFA-2A', set_size: 3, rack_id: 'r1' }),
        tag({ id: 't3', item_code: 'SOFA-1B', set_seq: 3, set_size: 3, status: 'VOID' }),
      ],
      warehouse_racks: [{ id: 'r1', company_id: 1, rack: 'A1', warehouse_id: WH }],
      v_inventory_lots_open: [{ id: 'l1', company_id: 1, batch_no: 'HC-DS001', item_code: 'SOFA-2A', variant_key: '', warehouse_id: WH, qty_remaining: 1, unit_cost_sen: 100 }],
    }));
    const { tags } = await open(sb, '/tags');
    const first = (tags as Row[]).find((t) => t.id === 't1')!;
    expect(first).toMatchObject({ rackId: 'r1', rackLabel: 'A1' });
    expect(JSON.stringify(first)).toContain('["SOFA-2A","SOFA-CNR"]');
    expect(sb.reads.filter((r) => r.table === 'dead_stock_tags' && r.cols.includes('set_seq'))).toHaveLength(1);
    expect(timesRead(sb, 'warehouse_racks')).toBe(1);
  });
});

describe('the dead pieces', () => {
  const stock = (): Record<string, Row[]> => base({
    inventory_lots: [{ id: 'l1', company_id: 1, warehouse_id: WH, item_code: 'BED', variant_key: '', batch_no: null, qty_remaining: 1, unit_cost_sen: 100, received_at: '2026-06-01', source_doc_type: 'GRN', source_doc_no: 'G1', source_doc_id: null }],
    warehouse_rack_items: [{ company_id: 1, rack_id: 'r1', item_code: 'BED', variant_key: '', qty: 1 }, { company_id: 1, rack_id: 'r2', item_code: 'BED', variant_key: '', qty: 1 }],
    warehouse_racks: [{ id: 'r1', company_id: 1, rack: 'A1', warehouse_id: WH }, { id: 'r2', company_id: 1, rack: 'P9', warehouse_id: WH2 }],
    mfg_sales_orders: ['1', '2', '3'].map((n) => ({ company_id: 1, doc_no: `SO-${n}`, status: 'CONFIRMED', on_hold: false, processing_date: '2026-12-01', customer_delivery_date: null, amended_delivery_date: null })),
    mfg_sales_order_items: (['READY', 'DELIVERED', 'PENDING'] as const).map((s, i) => ({
      id: `line-${s}`, company_id: 1, doc_no: `SO-${i + 1}`, item_code: 'BED', item_group: 'BEDFRAME', variants: null, qty: 1, cancelled: false,
      stock_status: s, stock_qty_ready: 0, warehouse_id: WH, allocated_batch_no: null, line_delivery_date: null, line_delivery_date_overridden: false,
    })),
  });
  beforeEach(() => { dead.rows = [{ warehouse: 'KL', itemCode: 'BED', variantKey: '', qty: 1, name: 'Bed', category: 'BEDFRAME' }]; });

  test('a piece shows its own warehouse\'s racks and only the orders still waiting for stock', async () => {
    const { pieces } = await open(fakeSb(stock()), '/pieces');
    expect(pieces).toHaveLength(1);
    expect((pieces as Row[])[0]).toMatchObject({ itemCode: 'BED', racks: ['A1'] });
    const wanted = JSON.stringify((pieces as Row[])[0]!.wanted);
    expect(wanted).toContain('SO-3');
    expect(wanted).not.toMatch(/SO-[12]/);
  });

  test('a piece already dated keeps its date and is not written again; a new one is stamped once', async () => {
    const dated = stock();
    dated.dead_stock_seen = [{ company_id: 1, piece_key: 'KL|BED|', first_seen: '2026-12-20' }, { company_id: 1, piece_key: 'KL|OLD|', first_seen: '2026-12-16' }];
    const sb = fakeSb(dated);
    expect((await open(sb, '/pieces')).pieces[0].firstSeen).toBe('2026-12-20');
    expect(timesRead(sb, 'dead_stock_seen')).toBe(2);
    const fresh = stock();
    await open(fakeSb(fresh), '/pieces');
    expect(fresh.dead_stock_seen).toHaveLength(1);
  });
});
