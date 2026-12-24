import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH = id(901);
const WH2 = id(902);
const LOAN = id(903);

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

const AT = '2026-12-22T03:15:00.000Z';
type Json = { doId?: string; status?: string; dispatchedAt?: string | null; alreadyDone?: boolean; error?: string; message?: string };
async function pickedUp(doId: string, body: unknown = { pickedUpAt: AT }, company = '1') {
  const res = await tmsInternalApp.request(`/internal/tms/delivery-orders/${doId}/picked-up`, { method: 'POST', headers: { ...headers, 'x-company-id': company }, body: JSON.stringify(body) }, env);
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
const so = (docNo: string): Row => ({ doc_no: docNo, company_id: 1, status: 'READY_TO_SHIP', on_hold: false, version: 1, edit_lease_token: null, edit_lease_expires_at: null });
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
    delivery_orders: [deliveryOrder(10, { status: 'LOADED' })], delivery_order_items: [line(1, 10, 1, 2)],
    delivery_returns: [], delivery_return_items: [], inventory_movements: [], entity_audit_log: [], autocount_outbox: [], mfg_so_status_changes: [], mfg_so_audit_log: [],
  });
});

const theDo = () => tables.delivery_orders!.find((d) => d.id === id(10))!;
const moved = { doId: id(10), status: 'IN_TRANSIT', dispatchedAt: AT, deliveredAt: null, soDelivered: false, alreadyDone: false };

describe('POST /internal/tms/delivery-orders/:doId/picked-up', () => {
  test('a Confirmed DO: In Transit, dispatched at the pickup time, one email, no stock, history signed by the TMS, SO Shipped', async () => {
    expect(await pickedUp(id(10))).toEqual({ status: 200, json: moved });
    expect(theDo()).toMatchObject({ status: 'IN_TRANSIT', dispatched_at: AT });
    expect(outs()).toEqual([]);
    expect(email.mock.calls.map((c) => c[2])).toEqual([id(10)]);
    expect(tables.entity_audit_log!.filter((a) => a.status_snapshot === 'IN_TRANSIT').map((a) => [a.entity_id, a.actor_name_snapshot, a.source])).toEqual([[id(10), 'TMS (user-7)', 'tms']]);
    expect(soStatus('SO-1')).toBe('SHIPPED');
    expect(tables.autocount_outbox).toEqual([]);
  });

  test('asked again with another time: alreadyDone, the first time and the history stay', async () => {
    await pickedUp(id(10));
    const history = tables.entity_audit_log!.length;
    expect(await pickedUp(id(10), { pickedUpAt: '2026-12-23T01:00:00Z' })).toEqual({ status: 200, json: { ...moved, alreadyDone: true } });
    expect(theDo().dispatched_at).toBe(AT);
    expect(tables.entity_audit_log).toHaveLength(history);
    expect(state.transactions).toBe(1);
  });

  test('a repeat asks for the email again, because a call cut off may not have sent it', async () => {
    tables.delivery_orders = [deliveryOrder(10, { status: 'IN_TRANSIT', dispatched_at: AT })];
    await pickedUp(id(10));
    expect(email).toHaveBeenCalledTimes(1);
  });

  test('a delivered DO: alreadyDone, and no email', async () => {
    tables.delivery_orders = [deliveryOrder(10, { status: 'DELIVERED', dispatched_at: AT, delivered_at: '2026-12-24T06:40:00+00:00' })];
    expect((await pickedUp(id(10))).json).toMatchObject({ status: 'DELIVERED', dispatchedAt: AT, deliveredAt: '2026-12-24T06:40:00.000Z', alreadyDone: true });
    expect(theDo().status).toBe('DELIVERED');
    expect(email).not.toHaveBeenCalled();
  });

  test('a hold after Confirmed does not stop it', async () => {
    Object.assign(theDo(), { on_hold: true });
    expect((await pickedUp(id(10))).json).toMatchObject({ status: 'IN_TRANSIT', alreadyDone: false });
  });

  describe('still DRAFT, because the ERP missed endpoint 9', () => {
    beforeEach(() => { tables.delivery_orders = [deliveryOrder(10)]; });

    test('stock out once, In Transit, one email', async () => {
      expect(await pickedUp(id(10))).toEqual({ status: 200, json: moved });
      expect(outs()).toHaveLength(1);
      expect(outs()[0]).toMatchObject({ movement_type: 'OUT', item_code: 'PILLOW', qty: 2, warehouse_id: WH, source_doc_id: id(10), company_id: 1 });
      expect(email).toHaveBeenCalledTimes(1);
      expect(soStatus('SO-1')).toBe('SHIPPED');
      await pickedUp(id(10));
      expect(outs()).toHaveLength(1);
    });

    test('no stock left: it still goes, and stock goes below zero', async () => {
      state.stock = { PILLOW: 0 };
      expect((await pickedUp(id(10))).status).toBe(200);
      expect(balances()[0]!.qty).toBe(-2);
    });

    test.each<[string, () => void]>([
      ['the DO is on hold', () => { theDo().on_hold = true; }],
      ['the SO is on hold', () => { tables.mfg_sales_orders![0]!.on_hold = true; }],
      ['the SO is closed', () => { tables.mfg_sales_orders![0]!.status = 'CLOSED'; }],
    ])('%s: it still goes, the parcel has left', async (_n, change) => {
      change();
      expect((await pickedUp(id(10))).json).toMatchObject({ status: 'IN_TRANSIT' });
      expect(outs()).toHaveLength(1);
    });

    test('without a tracking number: wrong_status, nothing changes', async () => {
      theDo().courier_tracking_no = null;
      expect(await pickedUp(id(10))).toMatchObject({ status: 409, json: { error: 'wrong_status' } });
      expect([theDo().status, outs()]).toEqual(['DRAFT', []]);
    });

    test('confirmed by another call at the same moment: moved from Confirmed, stock out not twice', async () => {
      state.inTx = () => { state.inTx = null; theDo().status = 'LOADED'; };
      state.afterShip = () => { if (theDo().status === 'DRAFT') theDo().status = 'LOADED'; };
      expect((await pickedUp(id(10))).json).toMatchObject({ status: 'IN_TRANSIT', alreadyDone: false });
      expect(outs()).toEqual([]);
    });
  });

  test.each<[string, Row, number, string]>([
    ['cancelled', { status: 'CANCELLED' }, 409, 'wrong_status'],
    ['a lorry DO', { delivery_type: 'LORRY' }, 409, 'not_postage'],
    ['of another company', { company_id: 2 }, 404, 'not_found_in_company'],
  ])('a DO %s is refused and nothing changes', async (_n, extra, status, error) => {
    tables.delivery_orders = [deliveryOrder(10, { status: 'LOADED', ...extra })];
    const before = structuredClone(tables.delivery_orders);
    expect(await pickedUp(id(10))).toMatchObject({ status, json: { error, message: expect.any(String) } });
    expect(tables.delivery_orders).toEqual(before);
    expect(email).not.toHaveBeenCalled();
  });

  test('the change does not commit: 503, no email, so the TMS asks again', async () => {
    state.failCommit = true;
    expect(await pickedUp(id(10))).toMatchObject({ status: 503, json: { error: 'not_moved' } });
    expect([theDo().status, email.mock.calls.length]).toEqual(['LOADED', 0]);
  });

  test('the DO cannot be read: 500, never a 404', async () => {
    failReads.add('delivery_orders');
    expect((await pickedUp(id(10))).status).toBe(500);
  });

  test.each<[string, unknown]>([
    ['no time', {}], ['not a time', { pickedUpAt: 'yesterday' }], ['no zone', { pickedUpAt: '2026-12-22T03:15:00' }],
    ['another zone', { pickedUpAt: '2026-12-22T11:15:00+08:00' }], ['a day that does not exist', { pickedUpAt: '2026-02-31T03:15:00Z' }], ['a list', []],
  ])('%s: invalid_body', async (_n, body) => {
    expect(await pickedUp(id(10), body)).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
    expect(theDo().status).toBe('LOADED');
  });

  test('a DO id that is not a UUID: invalid_body', async () => {
    expect(await pickedUp('DO-10')).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
  });

  test('the answer has exactly the fields of the contract', async () => {
    const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8')) as { components: { schemas: { MoveResult: { properties: object } } } };
    expect(Object.keys((await pickedUp(id(10))).json).sort()).toEqual(Object.keys(spec.components.schemas.MoveResult.properties).sort());
  });
});
