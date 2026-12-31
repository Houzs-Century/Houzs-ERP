import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeSb, POSTAGE_ON, type Row } from './fake-postgrest';
import { todayMyt } from './my-time';
import { canMarkOver, syncToSendPostage } from './postage-to-send-mark';
import { recomputeSoStockAllocation } from './so-stock-allocation';

let tables: Record<string, Row[]>;

const so = (docNo: string, extra: Row = {}) => tables.mfg_sales_orders!.push({
  doc_no: docNo, company_id: 1, status: 'CONFIRMED', version: 1, on_hold: false, customer_delivery_date: '2026-11-15', processing_date: '2026-11-01',
  created_at: '2026-10-01T00:00:00Z', delivery_message_status: null, postage_converted_at: null, edit_lease_token: null, edit_lease_expires_at: null, ...extra,
});
const item = (id: string, docNo: string, group = 'accessory', extra: Row = {}) => tables.mfg_sales_order_items!.push({
  id, doc_no: docNo, company_id: 1, item_code: `${group}-1`, item_group: group, variants: null, qty: 1, warehouse_id: 'WH', stock_status: 'PENDING', stock_qty_ready: 0,
  allocated_batch_no: null, c2_order_bound: null, cancelled: false, line_no: 1, created_at: '2026-01-01T00:00:00.000Z', do_lines: [], do_items: [], ...extra,
});
const ship = (id: string, docNo: string, status: string, type: string, soItemId: string) => {
  tables.delivery_orders!.push({ id, do_number: `DO-${id}`, company_id: 1, so_doc_no: docNo, status, delivery_type: type });
  const own = tables.mfg_sales_order_items!.find((r) => r.id === soItemId)!;
  tables.delivery_order_items!.push({ id: `${id}-1`, delivery_order_id: id, so_item_id: soItemId, qty: 1, company_id: 1, parent: { status, delivery_type: type }, item: { doc_no: docNo, cancelled: false } });
  own.do_lines = [{ id: `${id}-1`, qty: 1, parent: { status } }];
  own.do_items = [{ id: `${id}-1`, qty: 1, delivery_order_id: id }];
};
const stock = (itemCode: string, qty: number) => tables.inventory_balances!.push({ warehouse_id: 'WH', item_code: itemCode, variant_key: '', qty, company_id: 1 });
const sentPostage = (docNo: string) => tables.wa_message_log!.push({
  id: `log-${docNo}`, doc_no: docNo, company_id: 2, source: 'delivery-planning', success: true, payload: JSON.stringify({ phone: '+60', name: 'A', automation: 'Postage Confirm', attributes: {} }),
});
const statusOf = (docNo: string) => tables.mfg_sales_orders!.find((r) => r.doc_no === docNo)!.delivery_message_status;
const sweep = async () => { expect(await recomputeSoStockAllocation(fakeSb(tables))).toMatchObject({ ok: true }); };

beforeEach(() => {
  tables = Object.fromEntries(['mfg_sales_orders', 'mfg_sales_order_items', 'mfg_so_audit_log', 'mfg_so_status_changes', 'mfg_products', 'delivery_orders', 'delivery_order_items',
    'delivery_returns', 'delivery_return_items', 'wa_message_log', 'inventory_balances', 'inventory_lots', 'purchase_orders', 'purchase_order_items', 'purchase_order_item_allocations', 'state_warehouse_mappings', 'dead_stock_tags', 'staff'].map((t) => [t, []]));
  tables.warehouses = [{ id: 'WH', code: 'KL', name: 'KL WAREHOUSE', type: 'WAREHOUSE', company_id: 1 }];
  tables.stock_allocation_recompute_lock = [{ lock_key: 'GLOBAL', locked_by: null, locked_until: null }];
  tables.app_config = [POSTAGE_ON];
  stock('accessory-1', 5);
});

it('while postage by SPX is off the system marks nothing, takes its own marks back and leaves the ones staff set', async () => {
  so('SO-1');
  item('a', 'SO-1');
  await sweep();
  expect(statusOf('SO-1')).toBe('To Send Postage');
  so('SO-2', { delivery_message_status: 'To Send Postage' });
  item('b', 'SO-2');
  so('SO-3');
  item('c', 'SO-3');
  tables.app_config = [];
  await sweep();
  expect(['SO-1', 'SO-2', 'SO-3'].map(statusOf)).toEqual([null, 'To Send Postage', null]);
});

it.each([['before', 2], ['while', 3]])('postage by SPX turned off %s an allocation sets its marks: none stays', async (_when, at) => {
  so('SO-1');
  item('a', 'SO-1');
  const sb = fakeSb(tables);
  const from = sb.from;
  let reads = 0;
  sb.from = (t: string) => {
    if (t === 'app_config' && ++reads === at) tables.app_config!.length = 0;
    return from(t);
  };
  expect(await recomputeSoStockAllocation(sb)).toMatchObject({ ok: true });
  expect([reads, statusOf('SO-1'), tables.mfg_so_audit_log!.filter((a) => a.field_changes[0].field === 'deliveryMessageStatus').length]).toEqual([at, null, at === 2 ? 0 : 2]);
});

it.each<[string, string, string]>([['on', 'PENDING', 'READY'], ['off', 'READY', 'PENDING']])('while postage by SPX is %s, an SO staff set to "To Send Postage" is %s against one due 3 days earlier', async (sw, marked, earlier) => {
  tables.app_config = sw === 'on' ? [POSTAGE_ON] : [];
  tables.inventory_balances = [];
  stock('accessory-1', 1);
  so('SO-1', { delivery_message_status: 'To Send Postage', customer_delivery_date: todayMyt(10) });
  item('a', 'SO-1');
  so('SO-2', { customer_delivery_date: todayMyt(7) });
  item('b', 'SO-2');
  await sweep();
  expect(['a', 'b'].map((id) => tables.mfg_sales_order_items!.find((l) => l.id === id)!.stock_status)).toEqual([marked, earlier]);
});

describe('a stock allocation puts "To Send Postage" on the SOs ready for Postage Confirm', () => {
  it.each<[string, () => void, string | null]>([
    ['accessories only, all in stock', () => { so('SO-1'); item('a', 'SO-1'); }, 'To Send Postage'],
    ['a service line does not count', () => { so('SO-1'); item('a', 'SO-1'); item('s', 'SO-1', 'service'); }, 'To Send Postage'],
    ['the lorry delivery is finished, a pillow left', () => {
      so('SO-1', { delivery_message_status: 'Done Delivered' }); item('a', 'SO-1'); item('b', 'SO-1', 'mattress'); ship('1', 'SO-1', 'DELIVERED', 'LORRY', 'b');
    }, 'To Send Postage'],
    ['the lorry brought the mattress after Driver Info was sent, a pillow left', () => {
      so('SO-1', { delivery_message_status: 'Done Driver Information' }); item('a', 'SO-1'); item('b', 'SO-1', 'mattress'); ship('1', 'SO-1', 'DELIVERED', 'LORRY', 'b');
    }, 'To Send Postage'],
    ['Driver Info was sent and no lorry DO has arrived', () => { so('SO-1', { delivery_message_status: 'Done Driver Information' }); item('a', 'SO-1'); }, 'Done Driver Information'],
    ['Postage Confirm went out while the status could not be saved', () => { so('SO-1'); item('a', 'SO-1'); sentPostage('SO-1'); }, null],
    ['one accessory not in stock', () => { so('SO-1'); item('a', 'SO-1'); item('b', 'SO-1', 'accessory', { item_code: 'NONE' }); }, null],
    ['a mattress still to deliver', () => { stock('mattress-1', 1); so('SO-1'); item('a', 'SO-1'); item('b', 'SO-1', 'mattress'); }, null],
    ['on hold', () => { so('SO-1', { on_hold: true }); item('a', 'SO-1'); }, null],
    ['no Processing Date', () => { so('SO-1', { processing_date: null }); item('a', 'SO-1'); }, null],
    ['another company', () => { so('SO-1', { company_id: 2 }); item('a', 'SO-1', 'accessory', { company_id: 2 }); }, null],
    ['converted to postage already', () => { so('SO-1', { postage_converted_at: '2026-12-28T02:00:00Z' }); item('a', 'SO-1'); }, null],
    ['on a draft postage DO already', () => { so('SO-1'); item('a', 'SO-1'); ship('1', 'SO-1', 'DRAFT', 'POSTAGE', 'a'); }, null],
    ['on a lorry DO', () => { so('SO-1'); item('a', 'SO-1'); ship('1', 'SO-1', 'DRAFT', 'LORRY', 'a'); }, null],
    ['a delivery date conversation is running', () => { so('SO-1', { delivery_message_status: 'Done Send' }); item('a', 'SO-1'); }, 'Done Send'],
    ['Postage Confirm was sent', () => { so('SO-1', { delivery_message_status: 'Done Postage' }); item('a', 'SO-1'); }, 'Done Postage'],
  ])('%s', async (_name, build, status) => {
    build();
    await sweep();
    expect(statusOf('SO-1')).toBe(status);
  });

  it('sends nothing and writes the change to the SO history once', async () => {
    const net = vi.fn();
    vi.stubGlobal('fetch', net);
    so('SO-1');
    item('a', 'SO-1');
    await sweep();
    await sweep();
    vi.unstubAllGlobals();
    expect(net).not.toHaveBeenCalled();
    const marks = tables.mfg_so_audit_log!.filter((r) => r.action === 'UPDATE_DETAILS');
    expect(marks).toMatchObject([{ so_doc_no: 'SO-1', source: 'auto-allocation', field_changes: [{ field: 'deliveryMessageStatus', from: null, to: 'To Send Postage' }] }]);
  });
});

describe('the mark is taken back when the SO no longer qualifies', () => {
  const marked = async (was: string | null = null) => {
    so('SO-1', { delivery_message_status: was });
    item('a', 'SO-1');
    await sweep();
    expect(statusOf('SO-1')).toBe('To Send Postage');
    tables.mfg_so_audit_log!.forEach((r, i) => { r.id = i; r.created_at = `2026-12-01T00:00:0${i}Z`; });
  };

  it.each<[string, () => void]>([
    ['its stock went away', () => { tables.inventory_balances = []; }],
    ['a mattress was added', () => { item('b', 'SO-1', 'mattress'); }],
    ['it went on hold', () => { tables.mfg_sales_orders![0]!.on_hold = true; }],
    ['it was converted to postage', () => { tables.mfg_sales_orders![0]!.postage_converted_at = '2026-12-28T02:00:00Z'; }],
    ['it was cancelled', () => { tables.mfg_sales_orders![0]!.status = 'CANCELLED'; so('SO-9'); item('z', 'SO-9'); }],
  ])('%s', async (_name, change) => {
    await marked();
    change();
    await sweep();
    expect(statusOf('SO-1')).toBeNull();
  });

  it.each<[string, string | null]>([['To Send Delivery Date', 'To Send Delivery Date'], ['Done Delivered', null]])('%s before the mark comes back as %s, never as one that holds stock', async (was, back) => {
    await marked(was);
    tables.inventory_balances = [];
    await sweep();
    expect(statusOf('SO-1')).toBe(back);
  });

  it('not when Postage Confirm went out but the status could not be saved', async () => {
    await marked();
    sentPostage('SO-1');
    tables.inventory_balances = [];
    await sweep();
    expect(statusOf('SO-1')).toBe('To Send Postage');
  });

  it('a finished lorry delivery dated later does not swing between marked and unmarked while a nearer order wants the same unit', async () => {
    tables.inventory_balances = [];
    stock('accessory-1', 1);
    so('SO-1', { delivery_message_status: 'Done Delivered', customer_delivery_date: '2099-01-20' });
    item('a', 'SO-1');
    so('SO-2', { customer_delivery_date: '2099-01-18', delivery_message_status: 'Not Sent (D)' });
    item('b', 'SO-2');
    const seen: unknown[] = [];
    for (let i = 0; i < 6; i++) {
      await sweep();
      tables.mfg_so_audit_log!.forEach((r, n) => { r.id = n; r.created_at = `2026-12-01T00:00:${String(n).padStart(2, '0')}Z`; });
      seen.push([statusOf('SO-1'), tables.mfg_sales_order_items!.map((l) => l.stock_status).join()]);
    }
    expect(seen.slice(2)).toEqual(Array(4).fill(seen[2]));
  });

  it('not once Postage Confirm was sent, and not one that staff picked by hand', async () => {
    await marked();
    tables.mfg_sales_orders![0]!.delivery_message_status = 'Done Postage';
    so('SO-2', { delivery_message_status: 'To Send Postage' });
    item('c', 'SO-2', 'accessory', { item_code: 'NONE' });
    tables.mfg_so_audit_log!.push({ id: 99, company_id: 1, so_doc_no: 'SO-2', source: 'delivery-planning', created_at: '2026-12-02T00:00:00Z', field_changes: [{ field: 'deliveryMessageStatus', from: null, to: 'To Send Postage' }] });
    tables.inventory_balances = [];
    await sweep();
    expect([statusOf('SO-1'), statusOf('SO-2')]).toEqual(['Done Postage', 'To Send Postage']);
  });
});

it('an SO open in the editor is left for the next allocation', async () => {
  so('SO-1', { edit_lease_token: 't', edit_lease_expires_at: '2999-01-01T00:00:00Z' });
  item('a', 'SO-1');
  expect(await syncToSendPostage(fakeSb(tables), ['SO-1'])).toEqual({ marked: [], takenBack: [] });
  expect(statusOf('SO-1')).toBeNull();
});

it.each(['delivery_orders', 'mfg_sales_order_items'])('a failed read of %s changes nothing', async (broken) => {
  so('SO-1');
  item('a', 'SO-1');
  so('SO-2', { delivery_message_status: 'To Send Postage' });
  item('b', 'SO-2');
  tables.mfg_so_audit_log!.push({ id: 1, company_id: 1, so_doc_no: 'SO-2', source: 'auto-allocation', created_at: '2026-12-01T00:00:00Z', field_changes: [{ field: 'deliveryMessageStatus', from: null, to: 'To Send Postage' }] });
  const sb = fakeSb(tables);
  const from = sb.from;
  sb.from = (t: string) => {
    const q = from(t);
    if (t === broken) q.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'down' } }).then(resolve);
    return q;
  };
  await expect(syncToSendPostage(sb, ['SO-1', 'SO-2'])).rejects.toThrow();
  expect([statusOf('SO-1'), statusOf('SO-2')]).toEqual([null, 'To Send Postage']);
});

it('only a blank, unsent or finished status is written over', () => {
  expect([null, '', 'To Send Delivery Date', 'Done Delivered'].map((s) => canMarkOver(s, false))).toEqual([true, true, true, true]);
  expect(['Done Send', 'Done Scheduling', 'Not Sent (D)', 'Done Postage'].map((s) => canMarkOver(s, true))).toEqual([false, false, false, false]);
  expect([true, false].map((arrived) => canMarkOver('Done Driver Information', arrived))).toEqual([true, false]);
});
