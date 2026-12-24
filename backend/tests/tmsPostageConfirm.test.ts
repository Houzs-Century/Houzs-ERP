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
const { confirmPostageDos } = await import('../src/scm/lib/tms-postage-confirm');
const { sosWithPostageOnTheWay } = await import('../src/scm/lib/so-postage-on-the-way');
const { syncSoDeliveredFromDo } = await import('../src/scm/lib/so-delivery-sync');
const env = { TMS_SERVICE_TOKEN: 't', DATABASE_URL: 'pg' } as unknown as Env;
const headers = { authorization: 'Bearer t', 'x-company-id': '1', 'x-acting-user': 'user-7', 'content-type': 'application/json' };

type Answer = { doId: string; confirmed: boolean; refusal: { error: string; message: string } | null };
async function confirm(doIds: unknown, company = '1') {
  const res = await tmsInternalApp.request('/internal/tms/delivery-orders/postage-confirmed', { method: 'POST', headers: { ...headers, 'x-company-id': company }, body: JSON.stringify({ doIds }) }, env);
  const json = (await res.json()) as { deliveryOrders: Answer[]; error?: string; message?: string };
  return { status: res.status, json, answers: json.deliveryOrders };
}
async function cannotShip(...ids: string[]) {
  const res = await tmsInternalApp.request(`/internal/tms/delivery-orders/lines?ids=${ids.join(',')}`, { headers }, env);
  const json = (await res.json()) as { deliveryOrders?: Array<{ doId: string; cannotShip: Answer['refusal'] }>; error?: string };
  return { status: res.status, error: json.error, refusals: json.deliveryOrders?.map((d) => d.cannotShip) };
}

const deliveryOrder = (n: number, extra: Row = {}): Row => ({
  id: id(n), company_id: 1, do_number: `DO-${n}`, so_doc_no: 'SO-1', status: 'DRAFT', delivery_type: 'POSTAGE', warehouse_id: WH, courier_tracking_no: `MY${n}`, courier_order_ref: `DO-${n}`,
  on_hold: false, is_dropship: false, migrated_no_stock: false, customer_delivered_date: null, ...extra,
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
    delivery_orders: [deliveryOrder(10)], delivery_order_items: [line(1, 10, 1, 2)],
    delivery_returns: [], delivery_return_items: [], inventory_movements: [], entity_audit_log: [], autocount_outbox: [], mfg_so_status_changes: [], mfg_so_audit_log: [],
  });
});

describe('POST /internal/tms/delivery-orders/postage-confirmed', () => {
  test('a DRAFT with a tracking number: Confirmed, stock out once, history signed by the TMS, SO Shipped, no email, nothing for AutoCount', async () => {
    const r = await confirm([id(10)]);
    expect(r).toMatchObject({ status: 200, answers: [{ doId: id(10), confirmed: true, refusal: null }] });
    expect(statusOf(10)).toBe('LOADED');
    expect(outs()).toHaveLength(1);
    expect(outs()[0]).toMatchObject({ movement_type: 'OUT', item_code: 'PILLOW', qty: 2, warehouse_id: WH, source_doc_id: id(10), company_id: 1 });
    expect(tables.entity_audit_log!.filter((a) => a.status_snapshot === 'LOADED').map((a) => [a.entity_id, a.actor_name_snapshot, a.source])).toEqual([[id(10), 'TMS (user-7)', 'tms']]);
    expect(soStatus('SO-1')).toBe('SHIPPED');
    expect(email).not.toHaveBeenCalled();
    expect(tables.autocount_outbox).toEqual([]);
  });

  test('asked again: confirmed, and no second stock movement or history row', async () => {
    await confirm([id(10)]);
    const history = tables.entity_audit_log!.length;
    expect((await confirm([id(10)])).answers).toEqual([{ doId: id(10), confirmed: true, refusal: null }]);
    expect(outs()).toHaveLength(1);
    expect(tables.entity_audit_log).toHaveLength(history);
    expect(state.transactions).toBe(1);
  });

  test.each(['IN_TRANSIT', 'DELIVERED'])('a DO already %s is confirmed and stays as it is', async (status) => {
    tables.delivery_orders = [deliveryOrder(10, { status })];
    expect((await confirm([id(10)])).answers).toEqual([{ doId: id(10), confirmed: true, refusal: null }]);
    expect(statusOf(10)).toBe(status);
    expect(outs()).toEqual([]);
  });

  test.each<[string, Row, string]>([
    ['cancelled', { status: 'CANCELLED' }, 'wrong_status'],
    ['without a tracking number', { courier_tracking_no: null }, 'wrong_status'],
    ['a lorry DO', { delivery_type: 'LORRY' }, 'not_postage'],
    ['of another company', { company_id: 2 }, 'not_found_in_company'],
  ])('a DO %s is refused and nothing changes', async (_n, extra, error) => {
    tables.delivery_orders = [deliveryOrder(10, extra)];
    const before = structuredClone(tables.delivery_orders);
    const r = await confirm([id(10)]);
    expect(r.answers).toEqual([{ doId: id(10), confirmed: false, refusal: { error, message: expect.any(String) } }]);
    expect(tables.delivery_orders).toEqual(before);
    expect(outs()).toEqual([]);
  });

  test('goods another DO already took from the SO: refused by SO number, the other DOs of the call still go', async () => {
    tables.delivery_orders!.push(deliveryOrder(20, { delivery_type: 'LORRY', status: 'LOADED' }), deliveryOrder(30, { so_doc_no: 'SO-2' }));
    tables.delivery_order_items!.push(line(2, 20, 1, 1), line(3, 30, 2, 1));
    const r = await confirm([id(10), id(30)]);
    expect(r.answers).toEqual([
      { doId: id(10), confirmed: false, refusal: { error: 'over_remaining', message: 'SO-1 has 1 Pillow left to deliver, and DO-10 has 2.' } },
      { doId: id(30), confirmed: true, refusal: null },
    ]);
    expect([statusOf(10), statusOf(30)]).toEqual(['DRAFT', 'LOADED']);
  });

  test('a returned unit may be sent again, a cancelled return not', async () => {
    tables.delivery_orders!.push(deliveryOrder(20, { delivery_type: 'LORRY', status: 'DELIVERED' }));
    tables.delivery_order_items!.push(line(2, 20, 1, 2));
    tables.delivery_returns = [{ id: 'dr-1', status: 'CANCELLED' }];
    tables.delivery_return_items = [{ id: 'dri-1', do_item_id: id(1002), delivery_return_id: 'dr-1', qty_returned: 2 }];
    expect((await confirm([id(10)])).answers[0]!.refusal).toEqual({ error: 'over_remaining', message: 'SO-1 has no Pillow left to deliver.' });
    tables.delivery_returns[0]!.status = 'RECEIVED';
    expect((await confirm([id(10)])).answers[0]!.confirmed).toBe(true);
  });

  test('a lorry DO typed without the SO link counts too', async () => {
    tables.delivery_orders!.push(deliveryOrder(20, { delivery_type: 'LORRY', status: 'LOADED' }));
    tables.delivery_order_items!.push(line(2, 20, null, 2));
    expect((await confirm([id(10)])).answers[0]!.refusal?.error).toBe('over_remaining');
  });

  test('another DRAFT for the same goods takes nothing: the first one confirmed gets them, the second is refused', async () => {
    tables.delivery_orders!.push(deliveryOrder(11));
    tables.delivery_order_items!.push(line(2, 11, 1, 2));
    state.stock = { PILLOW: 2 };
    const r = await confirm([id(10), id(11)]);
    expect(r.answers.map((a) => [a.confirmed, a.refusal?.error])).toEqual([[true, undefined], [false, 'over_remaining']]);
    expect(outs()).toHaveLength(1);
  });

  test('not enough in the warehouse: refused with how many there are', async () => {
    state.stock = { PILLOW: 1 };
    expect((await confirm([id(10)])).answers[0]!.refusal).toEqual({ error: 'short_stock', message: 'DO-10 needs 2 Pillow, and its warehouse has 1.' });
    expect(statusOf(10)).toBe('DRAFT');
  });

  test('the same item on two lines: the refusal names what the whole parcel needs', async () => {
    tables.delivery_order_items!.push(line(2, 10, 2, 1));
    state.stock = { PILLOW: 1 };
    expect((await confirm([id(10)])).answers[0]!.refusal?.message).toBe('DO-10 needs 3 Pillow, and its warehouse has 1.');
  });

  const elsewhere = { error: 'warehouse_mismatch', message: 'Pillow on DO-10 now leaves from another warehouse than the one the courier collects from.' };

  test('the SO line moved to another warehouse after the draft was made: refused, though that warehouse has stock', async () => {
    tables.mfg_sales_order_items![0]!.warehouse_id = WH2;
    state.stockAt = WH2;
    expect((await cannotShip(id(10))).refusals).toEqual([elsewhere]);
    expect((await confirm([id(10)])).answers[0]!.refusal).toEqual(elsewhere);
    expect([statusOf(10), outs()]).toEqual(['DRAFT', []]);
  });

  test('the SO line moves between the check and the stock movement: rolled back and refused', async () => {
    const moveLine = () => { tables.mfg_sales_order_items![0]!.warehouse_id = WH2; };
    Object.assign(state, { inTx: moveLine, afterShip: moveLine });
    expect((await confirm([id(10)])).answers[0]!.refusal).toEqual(elsewhere);
    expect([statusOf(10), outs()]).toEqual(['DRAFT', []]);
  });

  test('the units were lent to the customer after the draft was made: they leave from ON LOAN, so refused', async () => {
    tables.warehouses!.push({ id: LOAN, code: 'ON LOAN', company_id: 1, type: 'loan' });
    tables.consignment_delivery_orders = [{ id: 'cn-1', status: 'LOADED', company_id: 1 }];
    tables.consignment_delivery_order_items = [{ id: 'cnl-1', so_item_id: id(1), item_code: 'PILLOW', qty: 2, consignment_delivery_order_id: 'cn-1' }];
    tables.inventory_movements = [{ id: 'm-1', company_id: 1, source_doc_type: 'CONSIGNMENT', source_doc_id: 'cn-1', warehouse_id: LOAN, item_code: 'PILLOW', movement_type: 'IN', qty: 2 }];
    expect((await cannotShip(id(10))).refusals).toEqual([elsewhere]);
  });

  test.each<[string, Row]>([['cancelled', { status: 'CANCELLED' }], ['closed', { status: 'CLOSED' }], ['on hold', { on_hold: true }]])('one SO of a merged parcel is %s after the draft was made: refused by its number', async (why, change) => {
    tables.delivery_order_items!.push(line(2, 10, 2, 1));
    Object.assign(tables.mfg_sales_orders![1]!, change);
    const refusal = { error: 'so_not_deliverable', message: `SO-2 is ${why}, and DO-10 has goods of it.` };
    expect((await cannotShip(id(10))).refusals).toEqual([refusal]);
    expect((await confirm([id(10)])).answers[0]!.refusal).toEqual(refusal);
    expect([statusOf(10), outs()]).toEqual(['DRAFT', []]);
  });

  test('the DO itself is on hold: refused', async () => {
    tables.delivery_orders![0]!.on_hold = true;
    const refusal = { error: 'do_on_hold', message: 'DO-10 is on hold.' };
    expect((await cannotShip(id(10))).refusals).toEqual([refusal]);
    expect((await confirm([id(10)])).answers[0]!.refusal).toEqual(refusal);
    expect([statusOf(10), outs()]).toEqual(['DRAFT', []]);
  });

  test.each<[string, string, string]>([['SO', 'mfg_sales_orders', 'so_not_deliverable'], ['DO', 'delivery_orders', 'do_on_hold']])('the %s is put on hold between the check and the stock movement: refused', async (_n, table, error) => {
    const hold = () => { tables[table]![0]!.on_hold = true; };
    Object.assign(state, { inTx: hold, afterShip: hold });
    expect((await confirm([id(10)])).answers[0]!.refusal?.error).toBe(error);
    expect([statusOf(10), outs()]).toEqual(['DRAFT', []]);
  });

  test('put on hold after it was Confirmed: still confirmed, the goods have left', async () => {
    Object.assign(tables.delivery_orders![0]!, { status: 'LOADED', on_hold: true });
    tables.mfg_sales_orders![0]!.on_hold = true;
    expect((await confirm([id(10)])).answers[0]!.confirmed).toBe(true);
  });

  test.each<[string, string[]]>([['LOADED', [id(10)]], ['IN_TRANSIT', [id(10)]], ['DELIVERED', []]])('a call cut off after the ship: asked again, a %s DO gets its after-ship work', async (status, finished) => {
    tables.delivery_orders![0]!.status = status;
    const finishShips = vi.fn(async () => {});
    const deps = { sb: client(), runTx: null, companyId: 1, actor: 'TMS', rules: { shipInTx: null, finishShips } } as unknown as Parameters<typeof confirmPostageDos>[0];
    await confirmPostageDos(deps, [id(10)]);
    expect(finishShips).toHaveBeenCalledExactlyOnceWith(expect.anything(), finished.map((deliveryOrderId) => ({ deliveryOrderId, companyId: 1, wroteOut: true })));
  });

  test('years of parcels that arrived do not hide the one still on its way', async () => {
    const arrived = Array.from({ length: 50_001 }, (_, i) => ({ id: `old-${i}`, company_id: 1, so_doc_no: 'SO-9', status: 'DELIVERED', delivery_type: 'POSTAGE' }));
    tables.delivery_orders = [...arrived, deliveryOrder(10, { status: 'IN_TRANSIT' })];
    expect(await sosWithPostageOnTheWay(client() as unknown as Parameters<typeof sosWithPostageOnTheWay>[0], 1)).toEqual(new Set(['SO-1']));
  });

  test('the last unit goes between the check and the stock movement: rolled back and refused, never below zero', async () => {
    state.stock = { PILLOW: 2 };
    state.inTx = () => { state.stock = { PILLOW: 1 }; };
    const r = await confirm([id(10)]);
    expect(r.answers[0]).toMatchObject({ confirmed: false, refusal: { error: 'short_stock' } });
    expect(statusOf(10)).toBe('DRAFT');
    expect(outs()).toEqual([]);
  });

  test('an SO line removed after the draft was made: refused', async () => {
    tables.mfg_sales_order_items![0]!.cancelled = true;
    expect((await confirm([id(10)])).answers[0]!.refusal).toEqual({ error: 'so_line_missing', message: 'Pillow on DO-10 is no longer on its SO.' });
  });

  test('the lorry DO has arrived: the SO is Shipped while the parcel is out, Delivered once it arrives too', async () => {
    tables.mfg_sales_order_items!.push(soLine(3, 'SO-1', 1, { item_code: 'SOFA', item_group: 'sofa' }));
    tables.delivery_orders!.push(deliveryOrder(20, { delivery_type: 'LORRY', status: 'DELIVERED' }));
    tables.delivery_order_items!.push(line(2, 20, 3, 1, { item_code: 'SOFA', item_group: 'sofa' }));
    await confirm([id(10)]);
    expect(soStatus('SO-1')).toBe('SHIPPED');
    tables.delivery_orders![0]!.status = 'DELIVERED';
    await syncSoDeliveredFromDo(client() as unknown as Parameters<typeof syncSoDeliveredFromDo>[0], ['SO-1'], null);
    expect(soStatus('SO-1')).toBe('DELIVERED');
  });

  test('a parcel with goods of two SOs moves both SOs', async () => {
    tables.delivery_order_items!.push(line(2, 10, 2, 1));
    await confirm([id(10)]);
    expect([soStatus('SO-1'), soStatus('SO-2')]).toEqual(['SHIPPED', 'SHIPPED']);
  });
});

describe('a system fault is never a refusal: the TMS would cancel the courier order', () => {
  test.each(['delivery_orders', 'delivery_order_items', 'mfg_sales_order_items', 'mfg_sales_orders', 'consignment_delivery_order_items', 'inventory_balances'])('%s cannot be read: 5xx, the DO stays a draft', async (table) => {
    failReads.add(table);
    const r = await confirm([id(10)]);
    expect(r.status).toBe(500);
    expect(r.answers).toBeUndefined();
    failReads.clear();
    expect(statusOf(10)).toBe('DRAFT');
  });

  test('the returns cannot be read: 5xx, not "nothing left"', async () => {
    tables.delivery_orders!.push(deliveryOrder(20, { status: 'DELIVERED' }));
    tables.delivery_order_items!.push(line(2, 20, 1, 2));
    failReads.add('delivery_return_items');
    expect((await confirm([id(10)])).status).toBe(500);
  });

  test('the transaction fails: 503 when no DO could be answered', async () => {
    state.failCommit = true;
    const r = await confirm([id(10)]);
    expect(r).toMatchObject({ status: 503, json: { error: 'not_confirmed' } });
    expect(statusOf(10)).toBe('DRAFT');
  });

  test('one of two fails: it is left out, the other keeps its answer', async () => {
    tables.delivery_orders!.push(deliveryOrder(30, { so_doc_no: 'SO-2' }));
    tables.delivery_order_items!.push(line(3, 30, 2, 1));
    state.failCommit = true;
    state.inTx = () => { state.failCommit = state.transactions === 1; };
    expect(await confirm([id(10), id(30)])).toMatchObject({ status: 200, answers: [{ doId: id(30), confirmed: true }] });
    expect([statusOf(10), statusOf(30)]).toEqual(['DRAFT', 'LOADED']);
  });

  test('another call confirmed it first: confirmed, one stock movement', async () => {
    state.inTx = () => {
      state.inTx = null;
      tables.delivery_orders![0]!.status = 'LOADED';
    };
    state.afterShip = () => { tables.delivery_orders![0]!.status = 'LOADED'; };
    expect((await confirm([id(10)])).answers).toEqual([{ doId: id(10), confirmed: true, refusal: null }]);
    expect(outs()).toEqual([]);
  });

  test('no database: 503', async () => {
    const res = await tmsInternalApp.request('/internal/tms/delivery-orders/postage-confirmed', { method: 'POST', headers, body: JSON.stringify({ doIds: [id(10)] }) }, { TMS_SERVICE_TOKEN: 't' } as unknown as Env);
    expect(res.status).toBe(503);
  });
});

describe('the body', () => {
  test.each<[string, unknown]>([
    ['no list', undefined], ['an empty list', []], ['not an id', ['DO-1']], ['the same DO twice', [id(10), id(10)]], ['101 DOs', Array.from({ length: 101 }, (_, i) => id(i + 1))],
  ])('%s answers 400 invalid_body', async (_n, doIds) => {
    expect(await confirm(doIds)).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
  });
});

describe('endpoint 1 cannotShip: the same check, before the courier has it', () => {
  test('null when it may go, tracking number or not', async () => {
    tables.delivery_orders![0]!.courier_tracking_no = null;
    expect(await cannotShip(id(10))).toMatchObject({ status: 200, refusals: [null] });
  });

  test('says why not, and changes nothing', async () => {
    state.stock = { PILLOW: 1 };
    tables.delivery_orders!.push(deliveryOrder(11, { status: 'CANCELLED' }), deliveryOrder(12), deliveryOrder(13, { status: 'IN_TRANSIT', so_doc_no: 'SO-2' }));
    const r = await cannotShip(id(10), id(11), id(12), id(13));
    expect(r.refusals!.map((x) => x?.error ?? null)).toEqual(['short_stock', 'wrong_status', 'no_goods', null]);
    expect(statusOf(10)).toBe('DRAFT');
    expect(outs()).toEqual([]);
  });

  test('stock cannot be read: load_failed, not a reason', async () => {
    failReads.add('inventory_balances');
    expect(await cannotShip(id(10))).toMatchObject({ status: 500, error: 'load_failed' });
  });
});

test('the answer has exactly the fields of the contract', async () => {
  const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8')) as { components: { schemas: Record<string, { properties: Record<string, { items: { properties: object } }> & object }> } };
  const { ConfirmPostageResult, Refusal } = spec.components.schemas;
  tables.delivery_orders![0]!.courier_tracking_no = null;
  const [answer] = (await confirm([id(10)])).answers;
  expect(Object.keys(answer!).sort()).toEqual(Object.keys(ConfirmPostageResult!.properties.deliveryOrders!.items.properties).sort());
  expect(Object.keys(answer!.refusal!).sort()).toEqual(Object.keys(Refusal!.properties).sort());
});
