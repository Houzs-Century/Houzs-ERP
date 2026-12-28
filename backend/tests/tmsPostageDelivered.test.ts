import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH = id(901);

const tables: Record<string, Row[]> = {};
const failReads = new Set<string>();
const state = { stock: {} as Record<string, number>, stockAt: WH, inTx: null as (() => void) | null, failCommit: false, afterShip: null as (() => void) | null, transactions: 0 };

function balances(): Row[] {
  return Object.entries(state.stock).map(([itemCode, units]) => {
    const out = (tables.inventory_movements ?? []).filter((m) => m.item_code === itemCode && m.movement_type === 'OUT').reduce((sum, m) => sum + Number(m.qty), 0);
    return { company_id: 1, warehouse_id: state.stockAt, item_code: itemCode, variant_key: '', qty: units - out };
  });
}
function client() {
  const sb = fakeSb(tables, {}, [], [], null);
  const from = sb.from;
  sb.from = (t: string) => {
    if (t === 'inventory_balances') tables.inventory_balances = balances();
    const q = from(t);
    if (!failReads.has(t)) return q;
    const failed: unknown = new Proxy({}, {
      get: (_t, prop) => (prop === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'connection lost' } }).then(ok) : () => failed),
    });
    return failed as typeof q;
  };
  return sb;
}
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => client() }));
vi.mock('../src/db/pg', () => ({ resolveDatabaseUrl: (e: { DATABASE_URL?: string }) => e.DATABASE_URL ?? '', getSql: () => ({}) }));
const email = vi.hoisted(() => vi.fn());
vi.mock('../src/scm/lib/do-email', async (orig) => ({ ...(await orig<Record<string, unknown>>().catch(() => ({}))), maybeSendDeliveryOrderEmail: email }));
vi.mock('../src/scm/lib/stock-post-tx', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  stockTxOver: () => async (work: (tx: unknown) => Promise<{ ok: boolean }>) => {
    state.transactions += 1;
    const before = structuredClone(tables);
    const rollback = () => { for (const k of Object.keys(tables)) delete tables[k]; Object.assign(tables, before); };
    state.inTx?.();
    if (state.failCommit) return { ok: false, reason: 'stock_tx_rolled_back' };
    const out = await work(client());
    if (!out.ok) rollback();
    state.afterShip?.();
    return out;
  },
}));

const { tmsInternalApp } = await import('../src/scm/routes/tms-internal-app');
const env = { TMS_SERVICE_TOKEN: 't', DATABASE_URL: 'pg' } as unknown as Env;
const headers = { authorization: 'Bearer t', 'x-company-id': '1', 'x-acting-user': 'user-7', 'content-type': 'application/json' };

const PICKED = '2026-12-22T03:15:00.000Z';
const AT = '2026-12-24T16:40:00.000Z';
type Json = { doId?: string; status?: string; dispatchedAt?: string | null; deliveredAt?: string | null; soDelivered?: boolean; alreadyDone?: boolean; error?: string; message?: string };
async function delivered(doId: string, body: unknown = { deliveredAt: AT }, company = '1') {
  const res = await tmsInternalApp.request(`/internal/tms/delivery-orders/${doId}/delivered`, { method: 'POST', headers: { ...headers, 'x-company-id': company }, body: JSON.stringify(body) }, env);
  return { status: res.status, json: (await res.json()) as Json };
}

const deliveryOrder = (n: number, extra: Row = {}): Row => ({
  id: id(n), company_id: 1, do_number: `DO-${n}`, so_doc_no: 'SO-1', status: 'DRAFT', delivery_type: 'POSTAGE', warehouse_id: WH, courier_tracking_no: `MY${n}`, courier_order_ref: `DO-${n}`,
  on_hold: false, is_dropship: false, migrated_no_stock: false, customer_delivered_date: null, dispatched_at: null, delivered_at: null, ...extra,
});
const line = (n: number, doN: number, soItem: number | null, qty: number, extra: Row = {}): Row => ({
  id: id(1000 + n), company_id: 1, delivery_order_id: id(doN), so_item_id: soItem === null ? null : id(soItem), item_code: 'PILLOW', item_group: 'accessory', description: 'Pillow', qty, uom: 'UNIT',
  unit_price_sen: 100, variants: null, rack_id: null, committed_po_batch_no: null, line_no: n, created_at: '2026-12-01', ...extra,
});
const soLine = (n: number, docNo: string, qty: number, extra: Row = {}): Row => ({
  id: id(n), company_id: 1, doc_no: docNo, item_code: 'PILLOW', item_group: 'accessory', qty, warehouse_id: WH, cancelled: false, stock_status: 'READY', line_no: n, created_at: '2026-12-01', ...extra,
});
const so = (docNo: string): Row => ({ doc_no: docNo, company_id: 1, status: 'SHIPPED', on_hold: false, version: 1, edit_lease_token: null, edit_lease_expires_at: null });
const statusOf = (n: number) => tables.delivery_orders!.find((d) => d.id === id(n))!.status;
const soStatus = (docNo: string) => tables.mfg_sales_orders!.find((s) => s.doc_no === docNo)!.status;
const outs = () => tables.inventory_movements!;

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  failReads.clear();
  email.mockClear();
  Object.assign(state, { stock: { PILLOW: 10 }, stockAt: WH, inTx: null, failCommit: false, afterShip: null, transactions: 0 });
  Object.assign(tables, {
    companies: [{ id: 1, code: 'HOUZS' }], warehouses: [{ id: WH, code: 'KL', company_id: 1, is_default: true }],
    mfg_sales_orders: [so('SO-1'), so('SO-2')],
    mfg_sales_order_items: [soLine(1, 'SO-1', 2), soLine(2, 'SO-2', 1)],
    delivery_orders: [deliveryOrder(10, { status: 'IN_TRANSIT', dispatched_at: PICKED })], delivery_order_items: [line(1, 10, 1, 2)],
    delivery_returns: [], delivery_return_items: [], inventory_movements: [], entity_audit_log: [], autocount_outbox: [], mfg_so_status_changes: [], mfg_so_audit_log: [],
  });
});

const theDo = () => tables.delivery_orders!.find((d) => d.id === id(10))!;
const answer = { doId: id(10), status: 'DELIVERED', dispatchedAt: PICKED, deliveredAt: AT, soDelivered: true, alreadyDone: false };

describe('POST /internal/tms/delivery-orders/:doId/delivered', () => {
  test('In Transit: Delivered at the courier time, the Malaysian day on file, SO Delivered, no stock, no email', async () => {
    expect(await delivered(id(10))).toEqual({ status: 200, json: answer });
    expect(theDo()).toMatchObject({ status: 'DELIVERED', dispatched_at: PICKED, delivered_at: AT, customer_delivered_date: '2026-12-25' });
    expect(soStatus('SO-1')).toBe('DELIVERED');
    expect([outs(), email.mock.calls.length, tables.autocount_outbox]).toEqual([[], 0, []]);
    expect(tables.entity_audit_log!.filter((a) => a.status_snapshot === 'DELIVERED').map((a) => [a.entity_id, a.actor_name_snapshot, a.source])).toEqual([[id(10), 'TMS (user-7)', 'tms']]);
  });

  test('a delivered day already on file is kept', async () => {
    theDo().customer_delivered_date = '2026-12-23';
    await delivered(id(10));
    expect(theDo().customer_delivered_date).toBe('2026-12-23');
  });

  test('asked again with another time: alreadyDone, the first time and the history stay, no email', async () => {
    await delivered(id(10));
    const history = tables.entity_audit_log!.length;
    expect(await delivered(id(10), { deliveredAt: '2026-12-26T01:00:00Z' })).toEqual({ status: 200, json: { ...answer, soDelivered: false, alreadyDone: true } });
    expect([theDo().delivered_at, tables.entity_audit_log!.length, state.transactions, email.mock.calls.length]).toEqual([AT, history, 1, 0]);
  });

  test('a repeat finishes an SO the first call left Shipped', async () => {
    Object.assign(theDo(), { status: 'DELIVERED', delivered_at: AT });
    expect((await delivered(id(10))).json).toMatchObject({ alreadyDone: true, soDelivered: true });
    expect(soStatus('SO-1')).toBe('DELIVERED');
  });

  describe('when is the SO Delivered', () => {
    const split = (other: Row) => {
      tables.delivery_orders!.push(deliveryOrder(11, other));
      tables.delivery_order_items = [line(1, 10, 1, 1), line(2, 11, 1, 1)];
    };

    test('another parcel of the SO is still on its way: Shipped, then Delivered with the last one', async () => {
      split({ status: 'IN_TRANSIT', dispatched_at: PICKED });
      expect((await delivered(id(10))).json.soDelivered).toBe(false);
      expect(soStatus('SO-1')).toBe('SHIPPED');
      expect((await delivered(id(11))).json.soDelivered).toBe(true);
      expect(soStatus('SO-1')).toBe('DELIVERED');
    });

    test.each(['LOADED', 'DISPATCHED', 'IN_TRANSIT'])('the lorry DO of the SO is still %s: Shipped', async (status) => {
      split({ status, delivery_type: 'LORRY' });
      expect((await delivered(id(10))).json.soDelivered).toBe(false);
      expect(soStatus('SO-1')).toBe('SHIPPED');
    });

    test('a lorry DO opened for another SO also carries goods of this one: Shipped', async () => {
      split({ status: 'LOADED', delivery_type: 'LORRY', so_doc_no: 'SO-2' });
      expect((await delivered(id(10))).json.soDelivered).toBe(false);
      expect(soStatus('SO-1')).toBe('SHIPPED');
    });

    test('the lorry DO arrived before: Delivered', async () => {
      split({ status: 'DELIVERED', delivery_type: 'LORRY' });
      expect((await delivered(id(10))).json.soDelivered).toBe(true);
    });

    test('goods of the SO are still owed: not Delivered', async () => {
      tables.mfg_sales_order_items!.push(soLine(3, 'SO-1', 1));
      expect((await delivered(id(10))).json.soDelivered).toBe(false);
      expect(soStatus('SO-1')).not.toBe('DELIVERED');
    });

    const charge = () => soLine(3, 'SO-1', 1, { item_code: 'TRANSPORTATION CHARGES', item_group: 'service' });

    test('only a charge line is on no DO: Delivered, and a repeat keeps it', async () => {
      tables.mfg_sales_order_items!.push(charge());
      expect((await delivered(id(10))).json.soDelivered).toBe(true);
      await delivered(id(10));
      expect(soStatus('SO-1')).toBe('DELIVERED');
    });

    test('a charge line on no DO, and goods still owed: not Delivered', async () => {
      tables.mfg_sales_order_items!.push(charge(), soLine(4, 'SO-1', 1));
      expect((await delivered(id(10))).json.soDelivered).toBe(false);
      expect(soStatus('SO-1')).not.toBe('DELIVERED');
    });

    test('part went by lorry: the charge line still has to be on a DO', async () => {
      split({ status: 'DELIVERED', delivery_type: 'LORRY' });
      tables.mfg_sales_order_items!.push(charge());
      expect((await delivered(id(10))).json.soDelivered).toBe(false);
    });

    test('a parcel with goods of two SOs: both Delivered', async () => {
      tables.delivery_order_items!.push(line(2, 10, 2, 1));
      expect((await delivered(id(10))).json.soDelivered).toBe(true);
      expect([soStatus('SO-1'), soStatus('SO-2')]).toEqual(['DELIVERED', 'DELIVERED']);
    });

    test.each(['mfg_sales_orders', 'mfg_sales_order_items'])('%s cannot be read: 5xx so the TMS asks again, and the repeat finishes it', async (table) => {
      failReads.add(table);
      expect((await delivered(id(10))).status).toBeGreaterThanOrEqual(500);
      expect([theDo().status, soStatus('SO-1')]).toEqual(['DELIVERED', 'SHIPPED']);
      failReads.clear();
      expect(await delivered(id(10))).toMatchObject({ status: 200, json: { alreadyDone: true, soDelivered: true } });
    });
  });

  test('staff have the SO open for editing: 503 so_not_checked, and the repeat after that finishes it', async () => {
    Object.assign(tables.mfg_sales_orders![0]!, { edit_lease_token: 'staff', edit_lease_expires_at: new Date(Date.now() + 60_000).toISOString() });
    expect(await delivered(id(10))).toMatchObject({ status: 503, json: { error: 'so_not_checked' } });
    expect([theDo().status, soStatus('SO-1')]).toEqual(['DELIVERED', 'SHIPPED']);
    Object.assign(tables.mfg_sales_orders![0]!, { edit_lease_token: null, edit_lease_expires_at: null });
    expect(await delivered(id(10))).toMatchObject({ status: 200, json: { alreadyDone: true, soDelivered: true } });
  });

  test('staff undid a wrong Delivered, then it arrives: the pickup time stays', async () => {
    Object.assign(theDo(), { status: 'DISPATCHED' });
    expect(await delivered(id(10))).toEqual({ status: 200, json: answer });
    expect(theDo()).toMatchObject({ status: 'DELIVERED', dispatched_at: PICKED, delivered_at: AT });
  });

  test('Confirmed, the pickup was missed: Delivered with both times, one email, no stock', async () => {
    Object.assign(theDo(), { status: 'LOADED', dispatched_at: null });
    expect(await delivered(id(10))).toEqual({ status: 200, json: { ...answer, dispatchedAt: AT } });
    expect([theDo().dispatched_at, outs().length, email.mock.calls.map((c) => c[2])]).toEqual([AT, 0, [id(10)]]);
    await delivered(id(10));
    expect(email).toHaveBeenCalledTimes(2);
  });

  describe('still DRAFT, because the ERP missed endpoints 9 and 5', () => {
    beforeEach(() => { Object.assign(theDo(), { status: 'DRAFT', dispatched_at: null }); tables.mfg_sales_orders![0]!.status = 'READY_TO_SHIP'; });

    test('stock out once, Delivered with both times, one email, SO Delivered', async () => {
      state.stock = { PILLOW: 0 };
      theDo().on_hold = true;
      expect(await delivered(id(10))).toEqual({ status: 200, json: { ...answer, dispatchedAt: AT } });
      expect(outs()).toHaveLength(1);
      expect(outs()[0]).toMatchObject({ movement_type: 'OUT', item_code: 'PILLOW', qty: 2, warehouse_id: WH, source_doc_id: id(10) });
      expect(email).toHaveBeenCalledTimes(1);
      await delivered(id(10));
      expect(outs()).toHaveLength(1);
    });

    test('without a tracking number: wrong_status, nothing changes', async () => {
      theDo().courier_tracking_no = null;
      expect(await delivered(id(10))).toMatchObject({ status: 409, json: { error: 'wrong_status' } });
      expect([theDo().status, outs()]).toEqual(['DRAFT', []]);
    });

    test('picked up by another call at the same moment: Delivered, the pickup time stays, stock out not twice', async () => {
      state.afterShip = () => { state.afterShip = null; Object.assign(theDo(), { status: 'IN_TRANSIT', dispatched_at: PICKED }); };
      state.inTx = () => { state.inTx = null; Object.assign(theDo(), { status: 'IN_TRANSIT', dispatched_at: PICKED }); };
      expect((await delivered(id(10))).json).toMatchObject({ status: 'DELIVERED', dispatchedAt: PICKED, alreadyDone: false });
      expect(outs()).toEqual([]);
    });
  });

  test.each<[string, Row, number, string]>([
    ['cancelled', { status: 'CANCELLED' }, 409, 'wrong_status'],
    ['a lorry DO', { delivery_type: 'LORRY' }, 409, 'not_postage'],
    ['of another company', { company_id: 2 }, 404, 'not_found_in_company'],
  ])('a DO %s is refused and nothing changes', async (_n, extra, status, error) => {
    Object.assign(theDo(), extra);
    const before = structuredClone(tables.delivery_orders);
    expect(await delivered(id(10))).toMatchObject({ status, json: { error, message: expect.any(String) } });
    expect([tables.delivery_orders, soStatus('SO-1')]).toEqual([before, 'SHIPPED']);
  });

  test('the change does not commit: 503 not_moved, nothing changes', async () => {
    state.failCommit = true;
    expect(await delivered(id(10))).toMatchObject({ status: 503, json: { error: 'not_moved' } });
    expect([theDo().status, soStatus('SO-1')]).toEqual(['IN_TRANSIT', 'SHIPPED']);
  });

  test.each<[string, unknown]>([
    ['no time', {}], ['the pickup field', { pickedUpAt: AT }], ['another zone', { deliveredAt: '2026-12-24T11:15:00+08:00' }], ['a day that does not exist', { deliveredAt: '2026-02-31T03:15:00Z' }],
  ])('%s: invalid_body', async (_n, body) => {
    expect(await delivered(id(10), body)).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
    expect(theDo().status).toBe('IN_TRANSIT');
  });

  test('the answer has exactly the fields of the contract', async () => {
    const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8')) as { components: { schemas: { MoveResult: { properties: object } } } };
    expect(Object.keys((await delivered(id(10))).json).sort()).toEqual(Object.keys(spec.components.schemas.MoveResult.properties).sort());
  });
});
