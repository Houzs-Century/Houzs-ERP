import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../env';
import { fakeSb, POSTAGE_ON, type Row } from './fake-postgrest';
import { ringPostageShortages } from './postage-short-bell';
import { recomputeSoStockAllocation } from './so-stock-allocation';
import { drainStockAllocationRecomputeWithClient } from './stock-allocation-job';

let tables: Record<string, Row[]>;
let notices: Map<string, { title: string; body: string; category: string; readers: number[]; source: string }>;
let managers: number[];
let noticeError: string | null;

const env = { DB: { prepare: (sql: string) => ({ bind: (...v: unknown[]) => ({
  run: async () => {
    if (noticeError && String(v[1]).includes(noticeError)) throw new Error('announcements is down');
    const id = String(v[0]);
    if (notices.has(id)) return { meta: { changes: 0 } };
    notices.set(id, { title: String(v[1]), body: String(v[2]), readers: JSON.parse(String(v[5])) as number[], category: String(v[6]), source: String(v[7]) });
    return { meta: { changes: 1 } };
  },
  all: async () => ({ results: sql.includes('position_capabilities') && v[0] === 'scm.do.courier_manage' ? managers.map((id) => ({ id })) : [] }),
  first: async () => null,
}) }) } } as unknown as Env;

const so = (docNo: string, extra: Row = {}) => tables.mfg_sales_orders!.push({
  doc_no: docNo, company_id: 1, status: 'CONFIRMED', version: 1, on_hold: false, customer_delivery_date: '2026-11-15', processing_date: '2026-11-01',
  created_at: '2026-10-01T00:00:00Z', delivery_message_status: 'Done Postage', postage_converted_at: null, edit_lease_token: null, edit_lease_expires_at: null, ...extra,
});
const item = (id: string, docNo: string, extra: Row = {}) => tables.mfg_sales_order_items!.push({
  id, doc_no: docNo, company_id: 1, item_code: 'PILLOW-1', description: 'Latex pillow', item_group: 'accessory', variants: null, qty: 2, warehouse_id: 'WH',
  stock_status: 'READY', stock_qty_ready: 2, allocated_batch_no: null, c2_order_bound: null, cancelled: false, line_no: 1, created_at: '2026-01-01T00:00:00.000Z',
  postage_short_at: null, postage_short_from: null, do_lines: [], do_items: [], ...extra,
});
const confirmSent = (docNo: string) => tables.wa_message_log!.push({
  id: `log-${docNo}`, doc_no: docNo, company_id: 2, source: 'delivery-planning', success: true, payload: JSON.stringify({ automation: 'Postage Confirm' }),
});
const stock = (qty: number, itemCode = 'PILLOW-1') => {
  tables.inventory_balances = [...tables.inventory_balances!.filter((r) => r.item_code !== itemCode), { warehouse_id: 'WH', item_code: itemCode, variant_key: '', qty, company_id: 1 }];
};
const lineOf = (id: string) => tables.mfg_sales_order_items!.find((r) => r.id === id)!;
const allocate = async () => { expect(await recomputeSoStockAllocation(fakeSb(tables))).toMatchObject({ ok: true }); };
const ringNow = () => ringPostageShortages(env, fakeSb(tables) as unknown as Parameters<typeof ringPostageShortages>[1]);
const ring = () => { vi.setSystemTime(Date.now() + 61_000); return ringNow(); };
const allocationQueued = (yes: boolean) => { tables.stock_allocation_recompute_queue = yes ? [{ job_key: 'GLOBAL', state: 'PENDING' }] : []; };
const allocateWhile2OfSo1Ship = async (left: number) => {
  const sb = fakeSb(tables);
  const from = sb.from.bind(sb);
  sb.from = (table: string) => {
    if (table === 'inventory_balances' && tables.delivery_orders!.length === 0) {
      tables.delivery_orders!.push({ id: 'DO-1', company_id: 1, so_doc_no: 'SO-1', status: 'CONFIRMED', delivery_type: 'POSTAGE', courier_tracking_no: 'SPXMY1', courier_status: null });
      tables.delivery_order_items!.push({ id: 'dl', delivery_order_id: 'DO-1', so_item_id: 'a', qty: 2, company_id: 1 });
      Object.assign(lineOf('a'), { do_items: [{ id: 'dl', qty: 2, delivery_order_id: 'DO-1' }], do_lines: [{ id: 'dl', qty: 2, parent: { status: 'CONFIRMED' } }] });
      stock(left);
    }
    return from(table);
  };
  expect(await recomputeSoStockAllocation(sb)).toMatchObject({ ok: true });
};
const later = () => vi.setSystemTime(Date.now() + 60_000);
const locked = () => { so('SO-1'); item('a', 'SO-1'); confirmSent('SO-1'); };
const rung = () => [...notices.values()];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-12T02:00:00Z') });
  notices = new Map();
  managers = [7, 8];
  noticeError = null;
  tables = Object.fromEntries(['mfg_sales_orders', 'mfg_sales_order_items', 'mfg_so_audit_log', 'mfg_so_status_changes', 'mfg_products', 'delivery_orders', 'delivery_order_items',
    'delivery_returns', 'delivery_return_items', 'wa_message_log', 'inventory_balances', 'inventory_lots', 'purchase_orders', 'purchase_order_items', 'purchase_order_item_allocations', 'state_warehouse_mappings', 'dead_stock_tags', 'staff'].map((t) => [t, []]));
  tables.warehouses = [{ id: 'WH', code: 'KL', name: 'KL WAREHOUSE', type: 'WAREHOUSE', company_id: 1 }];
  tables.stock_allocation_recompute_lock = [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }];
  tables.app_config = [POSTAGE_ON];
  stock(2);
  return () => { vi.useRealTimers(); };
});

describe('stock set aside for postage runs short', () => {
  it.each([[1, 'PARTIAL'], [0, 'PENDING']])('%i left: everyone who manages postage gets one bell with the SO, the item and the numbers', async (left, status) => {
    locked();
    stock(left);
    await allocate();
    expect(lineOf('a').stock_status).toBe(status);
    await ring();
    expect(rung()).toEqual([{
      title: 'Postage stock short: SO-1', body: `Latex pillow (PILLOW-1): 2 were set aside for this SO, ${left} now.`,
      category: 'WARNING', source: 'postage_short', readers: [7, 8],
    }]);
  });

  it('nobody is rung while postage by SPX is turned off', async () => {
    locked();
    stock(0);
    await allocate();
    tables.app_config = [];
    await ring();
    expect(rung()).toEqual([]);
  });

  it('names the tracking number of an SPX parcel of the SO that is not cancelled and has not arrived', async () => {
    locked();
    item('b', 'SO-1', { item_code: 'BOLSTER-1' });
    stock(2, 'BOLSTER-1');
    const parcel = (id: string, extra: Row) => {
      tables.delivery_orders!.push({ id, do_number: `DO-${id}`, company_id: 1, so_doc_no: 'SO-1', status: 'DRAFT', delivery_type: 'POSTAGE', courier_tracking_no: `SPXMY${id}`, courier_status: null, ...extra });
      tables.delivery_order_items!.push({ id: `${id}-1`, delivery_order_id: id, so_item_id: 'b', qty: 1, company_id: 1 });
    };
    parcel('1', {});
    parcel('2', { courier_status: 'CANCELLED' });
    parcel('3', { status: 'DELIVERED' });
    parcel('4', { status: 'CANCELLED' });
    parcel('5', { courier_tracking_no: null });
    parcel('6', { delivery_type: 'LORRY' });
    stock(0);
    await allocate();
    await ring();
    expect(rung().map((n) => n.body)).toEqual(['Latex pillow (PILLOW-1): 2 were set aside for this SO, 0 now.\nSPX tracking number of this SO: SPXMY1.']);
  });

  it.each<[string, () => void]>([
    ['Postage Confirm was not sent', () => { so('SO-1', { delivery_message_status: 'Done Send' }); item('a', 'SO-1'); }],
    ['the stock was released again', () => { locked(); tables.mfg_sales_orders![0]!.delivery_message_status = null; }],
    ['not an accessory', () => { so('SO-1'); item('a', 'SO-1', { item_group: 'mattress' }); confirmSent('SO-1'); }],
    ['another company', () => { so('SO-1', { company_id: 2 }); item('a', 'SO-1', { company_id: 2 }); confirmSent('SO-1'); }],
    ['never in stock', () => { locked(); Object.assign(lineOf('a'), { stock_status: 'PENDING', stock_qty_ready: 0 }); }],
  ])('no bell: %s', async (_name, build) => {
    build();
    stock(0);
    await allocate();
    await ring();
    expect(rung()).toEqual([]);
  });

  it.each([null, 'To Send Postage'])('rings for an SO converted to postage without a Postage Confirm (status %s), and not once that is undone', async (status) => {
    for (const [docNo, convertedAt] of [['SO-1', '2026-11-10T02:00:00Z'], ['SO-2', null]] as const) {
      so(docNo, { delivery_message_status: status, postage_converted_at: convertedAt });
      item(`line-${docNo}`, docNo);
    }
    stock(0);
    await allocate();
    await ring();
    expect(rung().map((n) => n.title)).toEqual(['Postage stock short: SO-1']);
  });

  it('rings for an SO converted to postage after its Postage Confirm', async () => {
    locked();
    tables.mfg_sales_orders![0]!.postage_converted_at = '2026-11-10T02:00:00Z';
    stock(0);
    await allocate();
    await ring();
    expect(rung().map((n) => n.title)).toEqual(['Postage stock short: SO-1']);
  });

  it('rings for a Postage Confirm that went out but could not be logged', async () => {
    so('SO-1');
    item('a', 'SO-1');
    stock(0);
    await allocate();
    await ring();
    expect(rung().map((n) => n.title)).toEqual(['Postage stock short: SO-1']);
  });

  it.each([
    ['is on hold', { on_hold: true }, 'The SO is on hold, so it gets no stock.'],
    ['has no Processing Date', { processing_date: null }, 'The SO has no Processing Date, so it gets no stock.'],
  ])('gives the reason when no stock left but the SO %s', async (_name, change, reason) => {
    locked();
    Object.assign(tables.mfg_sales_orders![0]!, change);
    await allocate();
    await ring();
    expect(rung().map((n) => n.body)).toEqual([`Latex pillow (PILLOW-1): 2 were set aside for this SO, 0 now. ${reason}`]);
  });

  it.each([[2, 'PENDING', null], [4, 'PARTIAL', 4]])('no bell for the 2 of %i that a DO shipped while the allocation ran', async (qty, status, markLeft) => {
    locked();
    Object.assign(lineOf('a'), { qty, stock_qty_ready: qty });
    stock(qty);
    await allocateWhile2OfSo1Ship(qty - 2);
    expect(lineOf('a')).toMatchObject({ stock_status: status, postage_short_from: qty });
    await ring();
    expect(rung()).toEqual([]);
    expect(lineOf('a').postage_short_from).toBe(markLeft);
    await allocate();
    await ring();
    expect(rung()).toEqual([]);
    expect(lineOf('a').postage_short_at).toBeNull();
  });

  it.each([['queued', true], ['about to be queued', false]])('no bell for an SO that looks short only until the allocation %s has run, because the parcel of another SO left', async (_name, queued) => {
    locked();
    so('SO-2');
    item('b', 'SO-2');
    confirmSent('SO-2');
    stock(4);
    await allocateWhile2OfSo1Ship(2);
    expect(lineOf('b')).toMatchObject({ stock_status: 'PENDING', postage_short_from: 2 });
    allocationQueued(queued);
    await (queued ? ring() : ringNow());
    expect(rung()).toEqual([]);
    await allocate();
    allocationQueued(false);
    await ring();
    expect(rung()).toEqual([]);
    expect(lineOf('b')).toMatchObject({ stock_status: 'READY', postage_short_at: null });
  });

  it('says so when the SO needs more, not when the stock dropped', async () => {
    locked();
    lineOf('a').qty = 3;
    await allocate();
    await ring();
    expect(rung().map((n) => n.body)).toEqual(['Latex pillow (PILLOW-1): 2 were set aside for this SO, 2 now. The SO needs more than that.']);
  });
});

describe('once per drop', () => {
  it('stays quiet while it is short, also when it drops further, and when the stock is back; a new drop rings again', async () => {
    locked();
    for (const [left, bells] of [[1, 1], [1, 1], [0, 1], [2, 1], [1, 2], [1, 2]]) {
      stock(left!);
      await allocate();
      later();
      await ring();
      expect(notices.size, `${left} left`).toBe(bells);
    }
  });

  it('two allocations before the bell ask for one', async () => {
    locked();
    stock(1);
    await allocate();
    later();
    stock(0);
    await allocate();
    await ring();
    expect(rung().map((n) => n.body)).toEqual(['Latex pillow (PILLOW-1): 2 were set aside for this SO, 0 now.']);
  });

  it('no bell when the stock is back before it rang', async () => {
    locked();
    stock(0);
    await allocate();
    stock(2);
    await allocate();
    await ring();
    expect(rung()).toEqual([]);
    expect(lineOf('a')).toMatchObject({ postage_short_at: null, postage_short_from: null });
  });

  it('an allocation stopped right after the lines are saved keeps the bell, and the next one adds none', async () => {
    locked();
    tables.mfg_sales_orders![0]!.status = 'READY_TO_SHIP';
    stock(0);
    const sb = fakeSb(tables);
    const from = sb.from.bind(sb);
    sb.from = (table: string) => { if (table === 'mfg_sales_orders' && lineOf('a').stock_status === 'PENDING') throw new Error('stopped'); return from(table); };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await recomputeSoStockAllocation(sb)).toMatchObject({ ok: false, reason: 'stopped' });
    quiet.mockRestore();
    later();
    await ring();
    expect(notices.size).toBe(0);
    expect(await drainStockAllocationRecomputeWithClient(fakeSb(tables))).toMatchObject({ completed: true });
    await ring();
    await allocate();
    await ring();
    expect(notices.size).toBe(1);
  });

  it('a job stopped between the bell and its record does not ring it again', async () => {
    locked();
    stock(0);
    await allocate();
    const mark = { at: lineOf('a').postage_short_at, from: lineOf('a').postage_short_from };
    await ring();
    Object.assign(lineOf('a'), { postage_short_at: mark.at, postage_short_from: mark.from });
    await ring();
    expect(notices.size).toBe(1);
    expect(lineOf('a').postage_short_at).toBeNull();
  });
});

describe('nothing is lost', () => {
  it('Postage Confirm goes out while the allocation runs: the bell waits for its record', async () => {
    so('SO-1', { delivery_message_status: 'To Send Postage' });
    item('a', 'SO-1');
    stock(0);
    await allocate();
    await ring();
    expect(notices.size).toBe(0);
    tables.mfg_sales_orders![0]!.delivery_message_status = 'Done Postage';
    confirmSent('SO-1');
    await ring();
    expect(notices.size).toBe(1);
  });

  it('a mark that is about no locked SO goes after ten minutes', async () => {
    so('SO-1', { delivery_message_status: null });
    item('a', 'SO-1');
    stock(0);
    await allocate();
    await ring();
    expect(lineOf('a').postage_short_at).not.toBeNull();
    vi.setSystemTime(Date.now() + 11 * 60_000);
    await ring();
    expect(lineOf('a').postage_short_at).toBeNull();
  });

  it('one bell that fails is tried again next time and does not stop the others', async () => {
    locked();
    so('SO-2');
    item('b', 'SO-2');
    confirmSent('SO-2');
    tables.inventory_balances = [];
    await allocate();
    noticeError = 'SO-1';
    await expect(ring()).rejects.toThrow('announcements is down');
    expect(rung().map((n) => n.title)).toEqual(['Postage stock short: SO-2']);
    noticeError = null;
    await ring();
    expect(notices.size).toBe(2);
  });

  it('waits while an allocation is queued or running, at most fifteen minutes', async () => {
    locked();
    stock(0);
    await allocate();
    allocationQueued(true);
    await ring();
    expect(notices.size).toBe(0);
    vi.setSystemTime(Date.now() + 16 * 60_000);
    await ring();
    expect(notices.size).toBe(1);
  });

  it('waits while nobody may manage postage', async () => {
    locked();
    stock(0);
    managers = [];
    await allocate();
    await ring();
    managers = [9];
    await ring();
    expect(rung().map((n) => n.readers)).toEqual([[9]]);
  });

  it.each([['cancelled line', () => { lineOf('a').cancelled = true; }], ['cancelled SO', () => { tables.mfg_sales_orders![0]!.status = 'CANCELLED'; }], ['delivered line', () => { lineOf('a').stock_status = 'READY'; }]])(
    'drops the mark of a %s', async (_name, change) => {
      locked();
      stock(0);
      await allocate();
      change();
      await ring();
      expect(notices.size).toBe(0);
      expect(lineOf('a').postage_short_at).toBeNull();
    });
});
