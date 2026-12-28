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
    const out = (tables.inventory_movements ?? []).filter((m) => m.item_code === itemCode).reduce((sum, m) => sum + (m.movement_type === 'OUT' ? 1 : -1) * Number(m.qty), 0);
    return { company_id: 1, warehouse_id: state.stockAt, item_code: itemCode, variant_key: '', qty: units - out };
  });
}
function client() {
  const sb = fakeSb(tables, {}, [], [], null);
  sb.rpcHandlers.fn_return_do_units_at_cost = (a) => {
    tables.inventory_movements!.push({
      company_id: 1, movement_type: 'IN', warehouse_id: a.p_warehouse_id, item_code: a.p_product_code, variant_key: a.p_variant_key, batch_no: a.p_batch_no,
      qty: a.p_qty, correction_seq: a.p_correction_seq, source_doc_type: 'DO', source_doc_id: a.p_do_id, notes: a.p_notes,
    });
    return null;
  };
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

const soSync = vi.hoisted(() => vi.fn());
vi.mock('../src/scm/lib/so-delivery-sync', async (orig) => ({ ...(await orig<Record<string, unknown>>()), syncSoDeliveredFromDo: soSync }));

const { tmsInternalApp } = await import('../src/scm/routes/tms-internal-app');
const env = { TMS_SERVICE_TOKEN: 't', DATABASE_URL: 'pg' } as unknown as Env;
const headers = { authorization: 'Bearer t', 'x-company-id': '1', 'x-acting-user': 'user-7', 'content-type': 'application/json' };

type Json = { doId?: string; status?: string; dispatchedAt?: string | null; alreadyDone?: boolean; error?: string; message?: string };
async function cancel(doId: string, body: unknown = { reason: 'Customer changed the address' }, company = '1') {
  const res = await tmsInternalApp.request(`/internal/tms/delivery-orders/${doId}/cancel`, { method: 'POST', headers: { ...headers, 'x-company-id': company }, body: JSON.stringify(body) }, env);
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
const out = (doN: number, qty: number): Row => ({ id: id(5000 + doN), company_id: 1, movement_type: 'OUT', warehouse_id: WH, item_code: 'PILLOW', variant_key: '', batch_no: null, qty, total_cost_sen: 200, product_name: 'Pillow', source_doc_type: 'DO', source_doc_id: id(doN), source_doc_no: `DO-${doN}` });
const so = (docNo: string): Row => ({ doc_no: docNo, company_id: 1, status: 'READY_TO_SHIP', on_hold: false, version: 1, edit_lease_token: null, edit_lease_expires_at: null });

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  failReads.clear();
  email.mockClear();
  soSync.mockReset();
  Object.assign(state, { stock: { PILLOW: 10 }, stockAt: WH, inTx: null, failCommit: false, afterShip: null, transactions: 0 });
  Object.assign(tables, {
    companies: [{ id: 1, code: 'HOUZS' }], warehouses: [{ id: WH, code: 'KL', company_id: 1, is_default: true }],
    mfg_sales_orders: [{ ...so('SO-1'), status: 'SHIPPED' }, so('SO-2')],
    mfg_sales_order_items: [soLine(1, 'SO-1', 2), soLine(2, 'SO-2', 1)],
    delivery_orders: [deliveryOrder(10, { status: 'LOADED' })], delivery_order_items: [line(1, 10, 1, 2)],
    warehouse_racks: [{ id: id(801), rack: 'A-01', warehouse_id: WH, company_id: 1, reserved: false }], warehouse_rack_items: [],
    warehouse_rack_movements: [{ id: id(802), company_id: 1, movement_type: 'STOCK_OUT', rack_id: id(801), rack_label: 'A-01', warehouse_id: WH, item_code: 'PILLOW', variant_key: '', product_name: 'Pillow', source_doc_no: 'DO-10', quantity: 2, reason: 'Delivery order dispatch' }],
    delivery_returns: [], delivery_return_items: [], sales_invoices: [], sales_invoice_items: [], inventory_movements: [out(10, 2)], entity_audit_log: [], autocount_outbox: [], mfg_so_status_changes: [], mfg_so_audit_log: [],
  });
});

const theDo = () => tables.delivery_orders!.find((d) => d.id === id(10))!;
const inStock = () => Number(balances()[0]!.qty);
const history = () => tables.entity_audit_log!.filter((a) => a.status_snapshot === 'CANCELLED');
const cancelled = { doId: id(10), status: 'CANCELLED', dispatchedAt: null, deliveredAt: null, soDelivered: false, alreadyDone: false };

describe('POST /internal/tms/delivery-orders/:doId/cancel', () => {
  test('a Confirmed DO: Cancelled, stock back, the reason in the history, its SO worked out again, nothing to AutoCount', async () => {
    expect(inStock()).toBe(8);
    expect(await cancel(id(10))).toEqual({ status: 200, json: cancelled });
    expect([theDo().status, inStock()]).toEqual(['CANCELLED', 10]);
    expect(history().map((a) => [a.entity_id, a.actor_name_snapshot, a.source, a.note])).toEqual([[id(10), 'TMS (user-7)', 'tms', 'Parcel cancelled: Customer changed the address']]);
    expect(soSync.mock.calls.map((c) => c[1])).toEqual([['SO-1']]);
    expect(tables.autocount_outbox).toEqual([]);
    expect(email).not.toHaveBeenCalled();
  });

  test('asked again: alreadyDone, stock back only once, no second history row', async () => {
    await cancel(id(10));
    expect(await cancel(id(10), { reason: 'Again' })).toEqual({ status: 200, json: { ...cancelled, alreadyDone: true } });
    expect([inStock(), history().length, state.transactions]).toEqual([10, 1, 1]);
    expect(tables.warehouse_rack_items!.map((r) => [r.rack_id, r.qty])).toEqual([[id(801), 2]]);
  });

  test('a draft: Cancelled, no stock moves', async () => {
    tables.delivery_orders = [deliveryOrder(10)];
    tables.inventory_movements = [];
    expect((await cancel(id(10))).json).toEqual(cancelled);
    expect([theDo().status, tables.inventory_movements]).toEqual(['CANCELLED', []]);
  });

  test('a parcel of two SOs: both are worked out again', async () => {
    tables.delivery_order_items = [line(1, 10, 1, 1), line(2, 10, 2, 1)];
    await cancel(id(10));
    expect([...(soSync.mock.calls[0]![1] as string[])].sort()).toEqual(['SO-1', 'SO-2']);
  });

  test('work after the cancel that fails: the answer stays Cancelled', async () => {
    soSync.mockRejectedValue(new Error('connection lost'));
    expect((await cancel(id(10))).json).toEqual(cancelled);
    expect(inStock()).toBe(10);
  });

  test('a DO on hold can still be cancelled', async () => {
    theDo().on_hold = true;
    expect((await cancel(id(10))).status).toBe(200);
  });

  test('confirmed at the same moment: read again, and its stock comes back', async () => {
    tables.delivery_orders = [deliveryOrder(10)];
    tables.inventory_movements = [];
    state.inTx = () => { state.inTx = null; theDo().status = 'LOADED'; tables.inventory_movements!.push(out(10, 2)); };
    state.afterShip = () => { if (theDo().status === 'DRAFT') { theDo().status = 'LOADED'; tables.inventory_movements = [out(10, 2)]; } };
    expect((await cancel(id(10))).json).toMatchObject({ status: 'CANCELLED', alreadyDone: false });
    expect(inStock()).toBe(10);
  });

  test.each<[string, Row, number, string]>([
    ['picked up', { status: 'IN_TRANSIT' }, 409, 'wrong_status'],
    ['delivered', { status: 'DELIVERED' }, 409, 'wrong_status'],
    ['that goes by lorry', { delivery_type: 'LORRY' }, 409, 'not_postage'],
    ['of another company', { company_id: 2 }, 404, 'not_found_in_company'],
  ])('a DO %s is refused and nothing changes', async (_n, extra, status, error) => {
    Object.assign(theDo(), extra);
    const before = structuredClone(tables);
    expect(await cancel(id(10))).toMatchObject({ status, json: { error, message: expect.any(String) } });
    expect(tables).toEqual(before);
  });

  test.each<[string, string, Row]>([
    ['Sales Invoice', 'sales_invoices', { id: id(71), delivery_order_id: id(10), status: 'DRAFT' }],
    ['Delivery Return', 'delivery_returns', { id: id(72), delivery_order_id: id(10), status: 'RECEIVED' }],
  ])('a live %s: refused; a cancelled one does not stop it', async (_n, table, row) => {
    tables[table] = [row];
    expect(await cancel(id(10))).toMatchObject({ status: 409, json: { error: 'do_has_downstream', message: 'DO-10 has a Sales Invoice or Delivery Return. Cancel that first.' } });
    expect([theDo().status, inStock()]).toEqual(['LOADED', 8]);
    tables[table] = [{ ...row, status: 'CANCELLED' }];
    expect((await cancel(id(10))).status).toBe(200);
  });

  test.each([['sales_invoices', 503], ['delivery_orders', 500]])('%s cannot be read: %i, nothing changes', async (table, status) => {
    failReads.add(table);
    expect((await cancel(id(10))).status).toBe(status);
    expect([theDo().status, inStock()]).toEqual(['LOADED', 8]);
  });

  test('the stock cannot be put back: 503, still Confirmed, so the TMS asks again', async () => {
    failReads.add('inventory_movements');
    expect(await cancel(id(10))).toMatchObject({ status: 503, json: { error: 'not_cancelled' } });
    expect([theDo().status, history(), inStock()]).toEqual(['LOADED', [], 8]);
  });

  test('the change does not commit: 503', async () => {
    state.failCommit = true;
    expect(await cancel(id(10))).toMatchObject({ status: 503, json: { error: 'not_cancelled' } });
    expect(theDo().status).toBe('LOADED');
  });

  test.each<[string, unknown]>([['no reason', {}], ['an empty one', { reason: '  ' }], ['not a text', { reason: 5 }], ['too long', { reason: 'x'.repeat(501) }], ['a list', []]])('%s: invalid_body', async (_n, body) => {
    expect(await cancel(id(10), body)).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
    expect(theDo().status).toBe('LOADED');
  });

  test('a DO id that is not a UUID: invalid_body', async () => {
    expect(await cancel('DO-10')).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
  });

  test('the answer has exactly the fields of the contract', async () => {
    const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8')) as { components: { schemas: { MoveResult: { properties: object } } } };
    expect(Object.keys((await cancel(id(10))).json).sort()).toEqual(Object.keys(spec.components.schemas.MoveResult.properties).sort());
  });
});
