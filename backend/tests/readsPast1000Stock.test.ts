import { afterEach, describe, expect, it, vi } from 'vitest';
import { dedicatedlyCoveredSoItemIds } from '../src/scm/lib/check-stock-availability';
import { damagedDsLots } from '../src/scm/lib/dead-stock-tags';
import { mintNextDpNo } from '../src/scm/lib/dp-no-mint';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { resolveWarehouseLotBatches, resolveWarehouseLotCosts } from '../src/scm/lib/inventory-movements';
import { applyStockTakeRacks } from '../src/scm/lib/stock-take-racks';
import { reconcileUncostedOuts } from '../src/scm/lib/oversell-retrocost';
import { recomputePcoReceived } from '../src/scm/routes/purchase-consignment-receives';

const CO = 1;
const N = 1_300;
const pad = (n: number) => String(n).padStart(6, '0');
const many = (n: number, make: (i: number) => Row): Row[] => Array.from({ length: n }, (_, i) => ({ id: pad(i), company_id: CO, ...make(i) }));
const capped = (tables: Record<string, Row[]>) => fakeSb(tables, {}, [], [], 1_000);
const failing = (table: string, sb: ReturnType<typeof fakeSb>) => ({
  ...sb,
  from: (t: string) => {
    if (t !== table) return sb.from(t);
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'not', 'gt', 'order', 'range']) q[m] = () => q;
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok);
    return q;
  },
});
afterEach(() => vi.restoreAllMocks());

describe('stock and order reads behind a server that answers at most 1,000 rows', () => {
  const receipts = () => ({
    purchase_consignment_order_items: [{ id: 'line-1', company_id: CO, qty: 2_000, received_qty: 7, purchase_consignment_order_id: 'pco-1' }],
    purchase_consignment_receive_items: many(N, () => ({ pc_order_item_id: 'line-1', qty_accepted: 1, returned_qty: 0, returned_closed_qty: 0, pc_receive_id: 'rcv-1' })),
    purchase_consignment_receives: [{ id: 'rcv-1', company_id: CO, status: 'POSTED' }],
    purchase_consignment_orders: [{ id: 'pco-1', company_id: CO, status: 'SUBMITTED' }],
  });

  it('the received quantity of a consignment order counts every receipt line', async () => {
    const sb = capped(receipts());
    expect(await recomputePcoReceived(sb, ['line-1'])).toEqual({ ok: true });
    expect(sb.tables.purchase_consignment_order_items![0]!.received_qty).toBe(N);
  });

  it('a receipt read that fails leaves the received quantity as it was', async () => {
    const sb = capped(receipts());
    expect(await recomputePcoReceived(failing('purchase_consignment_receive_items', sb), ['line-1'])).toMatchObject({ ok: false });
    expect(sb.tables.purchase_consignment_order_items![0]!.received_qty).toBe(7);
  });

  const lots = (batchOf: (i: number) => string) => many(N, (i) => ({
    warehouse_id: 'wh-1', item_code: 'SKU', variant_key: '', batch_no: batchOf(i), qty_remaining: 1, unit_cost_sen: i < 1_000 ? 100 : 400,
  }));

  it('a loan moves at the cost of every lot in the warehouse', async () => {
    const costs = await resolveWarehouseLotCosts(capped({ v_inventory_lots_open: lots(() => 'B1') }), 'wh-1');
    expect(costs.get('SKU::')).toBe(Math.round((1_000 * 100 + 300 * 400) / N));
  });

  it('a batch is named only when every lot carries it, the ones past 1,000 included', async () => {
    const batches = await resolveWarehouseLotBatches(capped({ v_inventory_lots_open: lots((i) => (i < 1_000 ? 'B1' : 'B2')) }), 'wh-1');
    expect(batches.get('SKU::')).toBeNull();
  });

  it('a lot read that fails is written to the log', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await resolveWarehouseLotCosts(failing('v_inventory_lots_open', capped({})), 'wh-1');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('lot costs read failed'), 'timeout');
  });

  it('a late cost reaches the delivery orders past the first 1,000 movements', async () => {
    const sb = capped({ inventory_movements: many(N, (i) => ({
      movement_type: 'OUT', source_doc_type: 'DO', source_doc_id: `do-${i}`, item_code: 'SKU', warehouse_id: 'wh-1', variant_key: '', created_at: '2026-07-10T00:00:00.000Z',
    })) });
    const r = await reconcileUncostedOuts({ from: sb.from, rpc: () => Promise.resolve({ data: 1, error: null }) }, [{ warehouse_id: 'wh-1', item_code: 'SKU', variant_key: '' }], '2026-08-01T00:00:00.000Z', null);
    expect(r.affectedDoIds).toHaveLength(N);
  });

  it('every damaged piece is held back from planning', async () => {
    const sb = capped({
      dead_stock_tags: many(N, (i) => ({ ds_no: `DS-${pad(i)}`, status: 'ACTIVE', condition: 'DAMAGED' })),
      v_inventory_lots_open: many(N, (i) => ({ warehouse_id: 'wh-1', item_code: 'SKU', variant_key: '', batch_no: `DS-${pad(i)}`, qty_remaining: 1 })),
    });
    expect(await damagedDsLots(sb, CO)).toHaveLength(N);
  });

  it('a stock take of more than 1,000 lines moves the last counted item to its rack', async () => {
    const sb = capped({
      stock_take_lines: many(N, (i) => ({ stock_take_id: 't-1', item_code: `SKU-${pad(i)}`, variant_key: '', product_name: 'TEST', counted_qty: 1, rack_id: 'r-1' })),
      warehouse_racks: [{ id: 'r-1', company_id: CO, warehouse_id: 'wh-1', rack: 'A1' }],
      warehouse_rack_items: [],
      warehouse_rack_movements: [],
    });
    const r = await applyStockTakeRacks(sb, { takeId: 't-1', takeNo: 'ST-TEST', warehouseId: 'wh-1', companyId: CO, performedBy: 'u-1' });
    expect(r).toMatchObject({ moved: N, error: null });
  });

  it('the stock of a line is found when the warehouses together hold more than 1,000 specs of it', async () => {
    const sb = capped({
      purchase_order_items: [{ id: 'p-1', company_id: CO, so_item_id: 'so-1', received_qty: 1, purchase_order_id: 'po-1' }],
      purchase_orders: [{ id: 'po-1', company_id: 2, status: 'RECEIVED' }],
      inventory_balances: many(N, (i) => ({ item_code: 'SKU', warehouse_id: i === N - 1 ? 'wh-9' : 'wh-1', variant_key: pad(i), qty: 1 })),
    });
    const line = { soItemId: 'so-1', itemCode: 'SKU', itemGroup: 'dining', qty: 1, warehouseId: 'wh-9' };
    expect([...await dedicatedlyCoveredSoItemIds(sb, [line], 2)]).toEqual(['so-1']);
  });

  it('a delivery plan number is never issued twice', async () => {
    const stops = many(N, (i) => ({ dp_no: `DP-260718-WPX${String(i + 1).padStart(2, '0')}` }));
    const q = (rows: Row[]) => {
      const b = { select: () => b, like: () => b, order: () => b, range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, Math.min(to + 1, from + 1_000)), error: null }), then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows.slice(0, 1_000), error: null }).then(ok) };
      return b;
    };
    const sb = { from: (t: string) => q(t === 'trip_stops' ? stops : []) } as unknown as Parameters<typeof mintNextDpNo>[0];
    expect(await mintNextDpNo(sb, { tripDate: '2026-07-18', plate: 'WPX 1234' })).toBe(`DP-260718-WPX${N + 1}`);
  });
});
