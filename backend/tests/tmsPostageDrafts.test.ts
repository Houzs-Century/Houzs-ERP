import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../src/types';
import { fakeSb, POSTAGE_ON } from '../src/scm/lib/fake-postgrest';

type Row = Record<string, unknown>;
const tables: Record<string, Row[]> = {};
const state = { throwOnClient: false, failInsertOf: null as string | null, loseCommitAnswer: false, claims: 0, onLock: null as (() => void) | null, onSoLock: null as (() => void) | null, courierColumns: true };
const keys = new Map<string, { hash: string; status: number | null; body: string | null }>();

const inLists: Array<{ read: string; size: number }> = [];
function client() {
  const sb = fakeSb(tables, state.courierColumns ? {} : { delivery_orders: ['courier_code', 'courier_order_ref', 'courier_tracking_no'] }, [], [], null);
  const from = sb.from;
  sb.from = (t: string) => {
    const q = from(t);
    const real = q.in;
    q.in = (col: string, values: unknown[]) => { inLists.push({ read: `${t}.${col}`, size: values.length }); return real(col, values); };
    return q;
  };
  sb.rpcHandlers.next_doc_no_n = (a) => { state.claims += 1; return Number(a.p_floor) + state.claims; };
  sb.rpcHandlers.lock_so_headers = () => { state.onSoLock?.(); return true; };
  sb.rpcHandlers.lock_so_lines = () => { state.onLock?.(); return true; };
  return sb;
}
vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => { if (state.throwOnClient) throw new Error('db-host-7 is down'); return client(); } }));
vi.mock('../src/db/d1-compat', () => ({ d1Compat: () => fakeDb }));
vi.mock('../src/db/pg', () => ({ resolveDatabaseUrl: (e: { DATABASE_URL?: string }) => e.DATABASE_URL ?? '', getSql: () => ({}) }));
vi.mock('../src/scm/lib/stock-post-tx', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  stockTxOver: () => async (work: (tx: unknown) => Promise<{ ok: boolean }>) => {
    const before = structuredClone(tables);
    const sb = client();
    const tx = { ...sb, from: (t: string) => { if (t === state.failInsertOf) throw new Error(`refused ${t}`); return sb.from(t); } };
    try {
      const out = await work(tx);
      return state.loseCommitAnswer ? { ok: false } : out;
    } catch {
      for (const k of Object.keys(tables)) delete tables[k];
      Object.assign(tables, before);
      return { ok: false };
    }
  },
}));

const { tmsInternalApp } = await import('../src/scm/routes/tms-internal-app');
const { postageDraftId } = await import('../src/scm/lib/tms-postage-repeat');

const fakeDb = {
  prepare: (sql: string) => ({
    bind: (...a: unknown[]) => ({
      first: async () => {
        const k = keys.get(`${a[0]}|${a[1]}|${a[2]}|${a[3]}`);
        return k ? { status_code: k.status, response_body: k.body, request_hash: k.hash } : null;
      },
      run: async () => {
        if (/INSERT INTO idempotency_keys/.test(sql)) keys.set(`${a[2]}|${a[3]}|${a[0]}|${a[1]}`, { hash: String(a[4]), status: null, body: null });
        if (/UPDATE idempotency_keys/.test(sql)) Object.assign(keys.get(`${a[2]}|${a[3]}|${a[4]}|${a[5]}`)!, { status: a[0], body: a[1] });
        if (/DELETE FROM idempotency_keys/.test(sql)) keys.delete(`${a[0]}|${a[1]}|${a[2]}|${a[3]}`);
        return {};
      },
    }),
  }),
};
const env = { TMS_SERVICE_TOKEN: 't', DATABASE_URL: 'pg' } as unknown as Env;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WH_A = id(901), WH_B = id(902), WH_OTHER = id(903);
const KEY = id(5000);

type Parcel = { warehouseId?: string; addressSoNumber?: string; lines: Array<[number, number]> };
const body = (...parcels: Parcel[]) => ({
  parcels: parcels.map(({ warehouseId = WH_A, addressSoNumber, lines }) => ({
    warehouseId, ...(addressSoNumber ? { addressSoNumber } : {}), lines: lines.map(([n, qty]) => ({ soItemId: id(n), qty })),
  })),
});
async function send(payload: unknown, { key = KEY as string | null, company = '1' } = {}) {
  const res = await tmsInternalApp.request('/internal/tms/delivery-orders/postage-drafts', {
    method: 'POST',
    headers: {
      authorization: 'Bearer t', 'x-company-id': company, 'x-acting-user': 'user-7', 'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
    },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  }, env);
  return { status: res.status, replay: res.headers.get('Idempotent-Replay'), json: (await res.json()) as Row & { error?: string; parcels?: Array<{ index: number; doId: string; doNumber: string }> } };
}
const so = (docNo: string, extra: Row = {}): Row => ({
  doc_no: docNo, company_id: 1, status: 'CONFIRMED', on_hold: false, debtor_code: 'C-1', debtor_name: 'Tan Mei Ling', phone: '0123456789',
  address1: '12 Jalan ABC', address2: 'Taman Satu', city: 'Shah Alam', customer_state: 'Selangor', postcode: '40000', currency: 'MYR',
  customer_delivery_date: '2026-12-30', postage_converted_at: '2026-12-28T02:00:00Z', ...extra,
});
const item = (n: number, docNo: string, extra: Row = {}): Row => ({
  id: id(n), doc_no: docNo, company_id: 1, item_code: `CHAIR-${n}`, item_group: 'accessory', stock_status: 'READY', description: `Chair ${n}`, qty: 3, unit_price_sen: 1000, unit_cost_sen: 400,
  discount_sen: 0, warehouse_id: WH_A, cancelled: false, line_no: n, photo_urls: [`photo-${n}`], variants: null, created_at: '2026-12-01', ...extra,
});
const dos = () => tables.delivery_orders!;
const doLines = () => tables.delivery_order_items!;
const nothingWritten = () => { expect(dos()).toEqual([]); expect(doLines()).toEqual([]); };

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  keys.clear();
  inLists.length = 0;
  Object.assign(state, { throwOnClient: false, failInsertOf: null, loseCommitAnswer: false, claims: 0, onLock: null, onSoLock: null, courierColumns: true });
  Object.assign(tables, {
    app_config: [POSTAGE_ON],
    companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }],
    warehouses: [{ id: WH_A, company_id: 1 }, { id: WH_B, company_id: 1 }, { id: WH_OTHER, company_id: 2 }],
    mfg_sales_orders: [so('SO-1'), so('SO-2'), so('SO-9', { company_id: 2 })], so_amendments: [],
    mfg_sales_order_items: [item(1, 'SO-1'), item(2, 'SO-1'), item(3, 'SO-2'), item(9, 'SO-9', { company_id: 2, warehouse_id: WH_OTHER })],
    delivery_orders: [], delivery_order_items: [], entity_audit_log: [], inventory_movements: [], autocount_outbox: [],
  });
});

describe('POST /internal/tms/delivery-orders/postage-drafts', () => {
  test('one DRAFT postage DO per parcel, in request order, with the SO\'s customer and address', async () => {
    const r = await send(body({ lines: [[1, 2]] }, { lines: [[2, 1], [1, 1]] }));
    expect(r.status).toBe(201);
    expect(r.json).toEqual({ parcels: [
      { index: 0, doId: await postageDraftId(1, KEY, 0), doNumber: expect.stringMatching(/^HC-DO-\d{4}-001$/) },
      { index: 1, doId: await postageDraftId(1, KEY, 1), doNumber: expect.stringMatching(/^HC-DO-\d{4}-002$/) },
    ] });
    expect(dos()).toHaveLength(2);
    expect(dos()[0]).toMatchObject({
      company_id: 1, status: 'DRAFT', delivery_type: 'POSTAGE', warehouse_id: WH_A, so_doc_no: 'SO-1', is_dropship: false, debtor_name: 'Tan Mei Ling',
      address1: '12 Jalan ABC', address2: 'Taman Satu', city: 'Shah Alam', customer_state: 'Selangor', postcode: '40000', customer_delivery_date: '2026-12-30',
      local_total_sen: 2000, total_cost_sen: 800, line_count: 1,
    });
    expect(doLines().map((l) => [l.delivery_order_id, l.so_item_id, l.qty, l.line_no, l.company_id])).toEqual([
      [r.json.parcels![0]!.doId, id(1), 2, 0, 1], [r.json.parcels![1]!.doId, id(1), 1, 0, 1], [r.json.parcels![1]!.doId, id(2), 1, 1, 1],
    ]);
    expect(doLines()[0]!.photo_urls).toEqual(['photo-1']);
  });

  test('while postage by SPX is off nothing is made, and a repeat of an earlier request still gets its DOs', async () => {
    const first = await send(body({ lines: [[1, 1]] }));
    tables.app_config = [];
    expect((await send(body({ lines: [[1, 1]] }))).json).toEqual(first.json);
    expect(await send(body({ lines: [[2, 1]] }), { key: '6f1c2a3e-0000-4000-8000-0000000000ff' })).toMatchObject({ status: 409, json: { error: 'postage_off' } });
    expect(dos()).toHaveLength(1);
  });

  test.each<[string, Row]>([
    ['its address', { address1: '88 Jalan Baru', version: 2 }],
    ['the mark for staff', { postage_address_status: 'TO_UPDATE' }],
  ])('makes nothing when a reply changes %s while the drafts are being made', async (_name, change) => {
    state.onSoLock = () => { Object.assign(tables.mfg_sales_orders![0]!, change); };
    expect(await send(body({ lines: [[1, 1]] }))).toMatchObject({ status: 503, json: { error: 'not_created', message: expect.stringContaining('SO-1 was changed just now') } });
    nothingWritten();
  });

  test('the parcel goes to the address staff typed for it, not the one on the SO', async () => {
    tables.mfg_sales_orders![0] = so('SO-1', { address3: 'Old Town', postage_address: { address1: '9 Jalan XYZ', address2: null, city: 'Kulai', postcode: '81000', state: 'Johor', country: 'Malaysia' } });
    expect((await send(body({ lines: [[1, 1], [3, 1]] }))).json.error).toBe('addresses_differ');
    expect((await send(body({ lines: [[1, 1]] }), { key: id(5001) })).status).toBe(201);
    expect(dos()[0]).toMatchObject({ debtor_name: 'Tan Mei Ling', phone: expect.any(String), address1: '9 Jalan XYZ', address2: null, city: 'Kulai', postcode: '81000', state: 'Johor', customer_state: 'Johor', customer_country: 'Malaysia' });
  });

  test('choosing the other SO\'s address on a repeat uses that SO\'s parcel address', async () => {
    Object.assign(tables.mfg_sales_orders![1]!, { postage_address: { address1: '9 Jalan XYZ', address2: null, city: 'Kulai', postcode: '81000', state: 'Johor', country: 'Malaysia' } });
    expect((await send(body({ addressSoNumber: 'SO-1', lines: [[1, 1], [3, 1]] }))).status).toBe(201);
    expect(dos()[0]).toMatchObject({ address1: '12 Jalan ABC' });
    expect((await send(body({ addressSoNumber: 'SO-2', lines: [[1, 1], [3, 1]] }))).status).toBeLessThan(300);
    expect(dos()[0]).toMatchObject({ address1: '9 Jalan XYZ', postcode: '81000' });
  });

  test('no stock movement and nothing for AutoCount; one history row per DO, signed by the TMS', async () => {
    await send(body({ lines: [[1, 1]] }, { lines: [[2, 1]] }));
    expect(tables.inventory_movements).toEqual([]);
    expect(tables.autocount_outbox).toEqual([]);
    const created = tables.entity_audit_log!.filter((a) => a.action === 'CREATE');
    expect(created.map((a) => [a.entity_id, a.actor_name_snapshot, a.source, a.status_snapshot])).toEqual(dos().map((d) => [d.id, 'TMS (user-7)', 'tms', 'DRAFT']));
  });

  test('the 2990 company gets its own number series', async () => {
    const r = await send(body({ warehouseId: WH_OTHER, lines: [[9, 1]] }), { company: '2' });
    expect(r.status).toBe(201);
    expect(r.json.parcels![0]!.doNumber).toMatch(/^2990-DO-/);
    expect(dos()[0]!.company_id).toBe(2);
  });

  test('the goods of a sibling parcel are not noted as pending; what no parcel takes is', async () => {
    await send(body({ lines: [[1, 3]] }, { lines: [[2, 2]] }));
    expect(dos().map((d) => d.note)).toEqual(['Pending items, not on this DO - SO-1: CHAIR-2 x1', 'Pending items, not on this DO - SO-1: CHAIR-2 x1']);
  });

  test('one SO line split over parcels: the discounts add up to the line\'s discount', async () => {
    tables.mfg_sales_order_items![0]!.discount_sen = 100;
    expect((await send(body({ lines: [[1, 1]] }, { lines: [[1, 1]] }, { lines: [[1, 1]] }))).status).toBe(201);
    expect(doLines().map((l) => Number(l.discount_sen)).reduce((a, b) => a + b, 0)).toBe(100);
  });
});

describe('SOs with different addresses in one parcel', () => {
  test('the same place written with other case, spaces and punctuation makes one DO without asking', async () => {
    Object.assign(tables.mfg_sales_orders![1]!, { address1: '12, JALAN  abc', phone: '0199999999' });
    const r = await send(body({ lines: [[1, 1], [3, 1]] }));
    expect(r.status).toBe(201);
    expect(dos()).toHaveLength(1);
    expect(dos()[0]).toMatchObject({ so_doc_no: 'SO-1', ref: 'Merged from SO-1, SO-2' });
    expect(String(dos()[0]!.phone)).toContain('123456789');
  });

  test('another address is refused with both addresses, and nothing is written', async () => {
    tables.mfg_sales_orders![1]!.address1 = '99 Jalan XYZ';
    const r = await send(body({ lines: [[2, 1]] }, { lines: [[1, 1], [3, 1]] }));
    expect(r.status).toBe(409);
    expect(r.json).toEqual({
      error: 'addresses_differ', parcelIndex: 1,
      message: 'The SOs in this parcel have different addresses: SO-1, SO-2. Check whether they are the same place.',
      addresses: [
        { soNumber: 'SO-1', customerName: 'Tan Mei Ling', phone: '0123456789', address1: '12 Jalan ABC', address2: 'Taman Satu', city: 'Shah Alam', state: 'Selangor', postcode: '40000' },
        { soNumber: 'SO-2', customerName: 'Tan Mei Ling', phone: '0123456789', address1: '99 Jalan XYZ', address2: 'Taman Satu', city: 'Shah Alam', state: 'Selangor', postcode: '40000' },
      ],
    });
    nothingWritten();
  });

  test('staff say it is one place and choose SO-2: one DO with SO-2\'s name, phone and address, by the same key', async () => {
    Object.assign(tables.mfg_sales_orders![1]!, { address1: 'No. 12, Jalan ABC', debtor_name: 'Tan M. L.', phone: '0199999999' });
    expect((await send(body({ lines: [[1, 1], [3, 1]] }))).status).toBe(409);
    const r = await send(body({ addressSoNumber: 'SO-2', lines: [[1, 1], [3, 1]] }));
    expect(r.status).toBe(201);
    expect(dos()).toHaveLength(1);
    expect(dos()[0]).toMatchObject({ so_doc_no: 'SO-1', address1: 'No. 12, Jalan ABC', debtor_name: 'Tan M. L.' });
    expect(String(dos()[0]!.phone)).toContain('199999999');
  });

  test('an SO that is not in the parcel cannot give the address', async () => {
    expect(await send(body({ addressSoNumber: 'SO-2', lines: [[1, 1]] }))).toMatchObject({ status: 400, json: { error: 'invalid_body', parcelIndex: 0 } });
    nothingWritten();
  });
});

describe('no part of an address is lost', () => {
  const units = (a: Row, b: Row) => { Object.assign(tables.mfg_sales_orders![0]!, a); Object.assign(tables.mfg_sales_orders![1]!, b); };

  test('the DO carries the SO\'s lines 2, 3 and 4, without the town said twice', async () => {
    units({ address3: 'Block A Unit 5', address4: '40000 Shah Alam' }, {});
    expect((await send(body({ lines: [[1, 1]] }))).status).toBe(201);
    expect(dos()[0]!.address2).toBe('Taman Satu, Block A Unit 5');
  });

  test('SOs that differ only in line 3 are asked about, and the answer shows line 3', async () => {
    units({ address3: 'Block A Unit 5' }, { address3: 'Block B Unit 9' });
    const r = await send(body({ lines: [[1, 1], [3, 1]] }));
    expect(r).toMatchObject({ status: 409, json: { error: 'addresses_differ', addresses: [{ address2: 'Taman Satu, Block A Unit 5' }, { address2: 'Taman Satu, Block B Unit 9' }] } });
  });

  test('a line that names the SO\'s own six-digit postcode is kept, as on a lorry DO', async () => {
    units({ address3: 'Block 12345', address4: 'Tower B 238801', postcode: '238801' }, {});
    expect((await send(body({ lines: [[1, 1]] }))).status).toBe(201);
    expect(dos()[0]).toMatchObject({ address2: expect.stringContaining('Block 12345') });
  });

  test('lines 3 and 4 naming only another postcode are an old town and stay off the DO', async () => {
    units({ address3: '31000 Batu Gajah', address4: 'Jalan Lama' }, {});
    expect((await send(body({ lines: [[1, 1]] }))).status).toBe(201);
    expect(dos()[0]!.address2).toBe('Taman Satu');
  });

  test.each([['A-1-12 Residensi X', 'A-11-2 Residensi X'], ['Unit 1 12', 'Unit 112'], ['1/2 Jalan ABC', '12 Jalan ABC']])('%s is not %s', async (a, b) => {
    units({ address1: a }, { address1: b });
    expect(await send(body({ lines: [[1, 1], [3, 1]] }))).toMatchObject({ status: 409, json: { error: 'addresses_differ' } });
  });

  test('the same unit written with other signs is one place', async () => {
    units({ address1: 'A-1-12 Residensi X' }, { address1: 'a 1/12, RESIDENSI X' });
    expect((await send(body({ lines: [[1, 1], [3, 1]] }))).status).toBe(201);
  });
});

describe('goods on another draft DO are taken', () => {
  const draft = (extra: Row = {}, qty = 2) => {
    tables.delivery_orders!.push({ id: id(700), company_id: 1, do_number: 'HC-DO-2612-900', status: 'DRAFT', delivery_type: 'LORRY', so_doc_no: 'SO-1', ...extra });
    tables.delivery_order_items!.push({ id: id(701), company_id: 1, delivery_order_id: id(700), so_item_id: id(1), qty });
  };

  test.each(['LORRY', 'POSTAGE'])('a %s draft holds 2 of 3: 2 more are refused and the draft is named, 1 is fine', async (delivery_type) => {
    draft({ delivery_type });
    expect(await send(body({ lines: [[1, 2]] }))).toMatchObject({
      status: 409, json: { error: 'already_on_draft', soItemId: id(1), drafts: [{ doNumber: 'HC-DO-2612-900', deliveryType: delivery_type, qty: 2 }],
        message: `Already created: ${delivery_type === 'LORRY' ? 'Lorry' : 'Postage'} DO HC-DO-2612-900 (draft) has 2 of CHAIR-1. Only 1 left. Cancel it before creating a new postage DO.` },
    });
    expect((await send(body({ lines: [[1, 1]] }))).status).toBe(201);
  });

  test('all of it on two lines of one draft and on another draft: each DO is named once with its quantity', async () => {
    draft({}, 1);
    tables.delivery_order_items!.push({ id: id(702), company_id: 1, delivery_order_id: id(700), so_item_id: id(1), qty: 1 });
    tables.delivery_orders!.push({ id: id(710), company_id: 1, do_number: 'HC-DO-2612-901', status: 'DRAFT', delivery_type: 'POSTAGE', so_doc_no: 'SO-1' });
    tables.delivery_order_items!.push({ id: id(711), company_id: 1, delivery_order_id: id(710), so_item_id: id(1), qty: 1 });
    expect((await send(body({ lines: [[1, 1]] }))).json.message).toBe(
      'Already created: Lorry DO HC-DO-2612-900 (draft) has 2 of CHAIR-1; Postage DO HC-DO-2612-901 (draft) has 1 of CHAIR-1. Cancel them before creating a new postage DO.');
  });

  test('a cancelled draft holds nothing', async () => {
    draft({ status: 'CANCELLED' });
    expect((await send(body({ lines: [[1, 3]] }))).status).toBe(201);
  });

  test('a draft made by someone else while this request was being checked refuses it, and nothing is written', async () => {
    state.onLock = () => { state.onLock = null; draft(); };
    expect(await send(body({ lines: [[1, 2]] }))).toMatchObject({ status: 409, json: { error: 'already_on_draft' } });
    expect(dos().map((d) => d.do_number)).toEqual(['HC-DO-2612-900']);
    expect(keys.size).toBe(0);
  });

  test('a DO confirmed while this request was being checked refuses it too', async () => {
    state.onLock = () => { state.onLock = null; draft({ status: 'CONFIRMED' }); };
    expect(await send(body({ lines: [[1, 2]] }))).toMatchObject({ status: 409, json: { error: 'over_remaining', message: 'CHAIR-1 on SO-1: 2 asked, 1 left to deliver' } });
    expect(dos()).toHaveLength(1);
  });
});

test('the largest request, 100 parcels and 200 lines: every line keeps its photo, and no read asks for more than 200 ids', async () => {
  const many = Array.from({ length: 200 }, (_, i) => 1000 + i);
  tables.mfg_sales_order_items!.push(...many.map((n) => item(n, `SO-M${n % 100}`)));
  tables.mfg_sales_orders!.push(...Array.from({ length: 100 }, (_, i) => so(`SO-M${i}`, { debtor_code: `M-${i}` })));
  const r = await send(body(...Array.from({ length: 100 }, (_, i) => ({ lines: [[1000 + i, 1], [1100 + i, 1]] as Array<[number, number]> }))));
  expect(r.status).toBe(201);
  expect(doLines()).toHaveLength(200);
  expect(doLines().every((l) => (l.photo_urls as string[])[0] === `photo-${Number(String(l.so_item_id).slice(-6))}`)).toBe(true);
  expect(inLists.filter((l) => l.size > 200)).toEqual([]);
  expect(r.json.parcels!.map((p) => p.doNumber)).toEqual(r.json.parcels!.map((p) => p.doNumber).sort());
});

test('more than 200 lines in all is refused', async () => {
  const lines = Array.from({ length: 101 }, (_, i): [number, number] => [i + 1, 1]);
  expect(await send(body({ lines }, { lines }))).toMatchObject({ status: 400, json: { error: 'invalid_body', message: 'The parcels have more than 200 lines in all. Send them in smaller requests' } });
});

describe('refusals write nothing and free the key', () => {
  const cases: Array<[string, () => unknown, number, Row]> = [
    ['goods on another warehouse', () => body({ warehouseId: WH_B, lines: [[1, 1]] }), 409, { error: 'warehouse_mismatch', parcelIndex: 0, soItemId: id(1) }],
    ['goods of two warehouses in one parcel', () => { tables.mfg_sales_order_items![1]!.warehouse_id = WH_B; return body({ lines: [[1, 1], [2, 1]] }); }, 409, { error: 'warehouse_mismatch', soItemId: id(2) }],
    ['one SO line over two parcels, more than is left', () => body({ lines: [[1, 2]] }, { lines: [[1, 2]] }), 409, { error: 'over_remaining', soItemId: id(1) }],
    ['two customers in one parcel', () => { tables.mfg_sales_orders![1]!.debtor_code = 'C-2'; return body({ lines: [[1, 1], [3, 1]] }); }, 409, { error: 'mixed_customers', parcelIndex: 0 }],
    ['goods that are not an accessory', () => { tables.mfg_sales_order_items![1]!.item_group = 'mattress'; return body({ lines: [[1, 1], [2, 1]] }); }, 409, { error: 'not_accessory', parcelIndex: 0, soItemId: id(2), message: 'CHAIR-2 on SO-1 is not an accessory, so it cannot go by post' }],
    ['a service line', () => { tables.mfg_sales_order_items![0]!.item_group = 'service'; return body({ lines: [[1, 1]] }); }, 409, { error: 'not_accessory' }],
    ['goods still waiting for stock', () => { tables.mfg_sales_order_items![0]!.stock_status = 'PENDING'; return body({ lines: [[1, 1]] }); }, 409, { error: 'not_ready', parcelIndex: 0, soItemId: id(1) }],
    ['goods only partly in stock', () => { tables.mfg_sales_order_items![0]!.stock_status = 'PARTIAL'; return body({ lines: [[1, 1]] }); }, 409, { error: 'not_ready', message: 'CHAIR-1 on SO-1 is not ready. Only part of this quantity has stock set aside.' }],
    ['goods in a display warehouse', () => { tables.warehouses![0]!.type = 'display'; return body({ lines: [[1, 1]] }); }, 409, { error: 'not_ready' }],
    ['no phone and no postcode', () => { Object.assign(tables.mfg_sales_orders![0]!, { phone: ' ', postcode: null }); return body({ lines: [[1, 1]] }); }, 409, { error: 'contact_missing', parcelIndex: 0, message: 'SO-1 has no phone number, postcode. Add it on the SO first.' }],
    ['no name and no address', () => { Object.assign(tables.mfg_sales_orders![0]!, { debtor_name: null, address1: '', address2: null }); return body({ lines: [[1, 1]] }); }, 409, { error: 'contact_missing', message: 'SO-1 has no customer name, address. Add it on the SO first.' }],
    ['an address line over 150 characters', () => { tables.mfg_sales_orders![0]!.address1 = 'x'.repeat(151); return body({ lines: [[1, 1]] }); }, 409, { error: 'address_too_long', parcelIndex: 0 }],
    ['an SO on hold', () => { tables.mfg_sales_orders![0]!.on_hold = true; return body({ lines: [[1, 1]] }); }, 409, { error: 'so_not_deliverable' }],
    ['an SO whose customer replied with another address', () => { tables.mfg_sales_orders![0]!.postage_address_status = 'TO_UPDATE'; return body({ lines: [[1, 1]] }); }, 409, { error: 'so_not_deliverable', message: 'The customer of SO-1 replied with another address. Press Update address on it first.' }],
    ['an SO nobody converted to postage', () => { tables.mfg_sales_orders![0]!.postage_converted_at = null; return body({ lines: [[1, 1]] }); }, 409, { error: 'so_not_deliverable', message: 'SO-1 is not converted to postage. Convert it in Postage Planning first.' }],
    ['a new address that waits for approval', () => { tables.so_amendments!.push({ id: 'am-1', so_doc_no: 'SO-1', company_id: 1, status: 'REQUESTED', header_changes: { address1: '9 Jalan XYZ' } }); return body({ lines: [[1, 1]] }); }, 409, { error: 'so_not_deliverable', message: 'A new name, phone or address of SO-1 waits for approval in SO Amendments.' }],
    ['a cancelled SO line', () => { tables.mfg_sales_order_items![0]!.cancelled = true; return body({ lines: [[1, 1]] }); }, 404, { error: 'not_found_in_company', soItemId: id(1) }],
    ['another company\'s SO line', () => body({ lines: [[9, 1]] }), 404, { error: 'not_found_in_company', soItemId: id(9) }],
    ['another company\'s warehouse', () => body({ warehouseId: WH_OTHER, lines: [[1, 1]] }), 404, { error: 'not_found_in_company', parcelIndex: 0 }],
    ['a body that is not JSON', () => '{', 400, { error: 'invalid_body' }],
    ['no lines', () => ({ parcels: [{ warehouseId: WH_A, lines: [] }] }), 400, { error: 'invalid_body', message: 'parcels[0].lines is missing or empty' }],
    ['half a unit', () => body({ lines: [[1, 0.5]] }), 400, { error: 'invalid_body', message: 'parcels[0].lines[0].qty is not a whole number of 1 or more' }],
    ['an unknown field', () => ({ parcels: [{ warehouseId: WH_A, lines: [{ soItemId: id(1), qty: 1, price: 5 }] }] }), 400, { error: 'invalid_body', message: 'parcels[0].lines[0].price is not a known field' }],
  ];
  test.each(cases)('%s', async (_name, make, status, want) => {
    const r = await send(make());
    expect(r).toMatchObject({ status, json: want });
    nothingWritten();
    expect(keys.size).toBe(0);
  });

  test('a Sofa Accessory (a custom pillow) counts as an accessory', async () => {
    tables.mfg_sales_order_items![0]!.item_group = 'fabric_accessory';
    expect((await send(body({ lines: [[1, 1]] }))).status).toBe(201);
  });

  test('an SO line with no warehouse leaves from the parcel\'s', async () => {
    tables.mfg_sales_order_items![0]!.warehouse_id = null;
    expect((await send(body({ lines: [[1, 1]] }))).status).toBe(201);
  });

  test.each([null, 'not-a-uuid'])('Idempotency-Key %s answers 400', async (key) => {
    expect(await send(body({ lines: [[1, 1]] }), { key })).toMatchObject({ status: 400, json: { error: 'invalid_body' } });
    nothingWritten();
  });
});

describe('safe to repeat, and all or nothing', () => {
  test('the same request again gets the first answer back and makes no DO', async () => {
    const first = await send(body({ lines: [[1, 1]] }));
    const again = await send(body({ lines: [[1, 1]] }));
    expect(again).toEqual({ status: 201, replay: 'true', json: first.json });
    expect(dos()).toHaveLength(1);
  });

  test('its DO was cancelled: the same request is refused and says so, a new key makes a new DO', async () => {
    const first = await send(body({ lines: [[1, 1]] }));
    dos()[0]!.status = 'CANCELLED';
    const again = await send(body({ lines: [[1, 1]] }));
    expect(again).toMatchObject({ status: 409, json: { error: 'do_cancelled', message: `Nothing was created: ${first.json.parcels![0]!.doNumber} from this request was cancelled. Start a new request for the goods you still want to post.` } });
    expect(dos()).toHaveLength(1);
    expect((await send(body({ lines: [[1, 1]] }), { key: id(5001) })).status).toBe(201);
  });

  test('one of two DOs was cancelled: refused, and the one still there is named', async () => {
    const made = (await send(body({ lines: [[1, 1]] }, { lines: [[2, 1]] }))).json.parcels!;
    dos()[0]!.status = 'CANCELLED';
    const again = await send(body({ lines: [[1, 1]] }, { lines: [[2, 1]] }));
    expect(again).toMatchObject({ status: 409, json: { error: 'do_cancelled' } });
    expect(again.json.message).toContain(`${made[1]!.doNumber} is still there.`);
    expect(dos()).toHaveLength(2);
  });

  test('the same key with another body answers idempotency_key_reused', async () => {
    await send(body({ lines: [[1, 1]] }));
    expect(await send(body({ lines: [[1, 2]] }))).toMatchObject({ status: 409, json: { error: 'idempotency_key_reused' } });
    expect(dos()).toHaveLength(1);
  });

  test('the key record is gone (24 hours): the same request finds its DOs, another body is refused', async () => {
    const first = await send(body({ lines: [[1, 1]] }, { lines: [[2, 1]] }));
    keys.clear();
    expect(await send(body({ lines: [[1, 1]] }, { lines: [[2, 1]] }))).toEqual({ status: 201, replay: 'true', json: first.json });
    keys.clear();
    expect(await send(body({ lines: [[1, 1]] }, { lines: [[2, 2]] }))).toMatchObject({ status: 409, json: { error: 'idempotency_key_reused' } });
    expect(dos()).toHaveLength(2);
  });

  describe('staff choose another SO\'s address after the DOs were made, same key', () => {
    const lines: Array<[number, number]> = [[1, 1], [3, 1]];
    const choose = (addressSoNumber: string) => send(body({ addressSoNumber, lines }));
    let first: Awaited<ReturnType<typeof send>>;
    beforeEach(async () => {
      Object.assign(tables.mfg_sales_orders![1]!, { address1: 'No. 12, Jalan ABC', address3: 'Block B', debtor_name: 'Tan M. L.', phone: '0199999999', postcode: '40100' });
      first = await choose('SO-1');
      expect(first.status).toBe(201);
    });

    test.each([true, false])('no courier order yet (courier columns there: %s): the draft takes the new address, and back again', async (courierColumns) => {
      state.courierColumns = courierColumns;
      expect(await choose('SO-2')).toEqual({ status: 201, replay: 'true', json: first.json });
      expect(dos()).toHaveLength(1);
      expect(dos()[0]).toMatchObject({ so_doc_no: 'SO-1', status: 'DRAFT', debtor_name: 'Tan M. L.', address1: 'No. 12, Jalan ABC', address2: 'Taman Satu, Block B', postcode: '40100' });
      expect(String(dos()[0]!.phone)).toContain('199999999');
      expect(tables.entity_audit_log!.filter((a) => a.action === 'UPDATE').map((a) => a.field_changes)).toEqual([[{ field: 'addressSoDocNo', from: 'SO-1', to: 'SO-2' }]]);
      expect((await choose('SO-1')).status).toBe(201);
      expect(dos()[0]).toMatchObject({ address1: '12 Jalan ABC', postcode: '40000' });
    });

    test.each([
      ['SPX1', 'and its SPX order HC-DO-1 are already created'],
      [null, 'is already created, and its SPX order HC-DO-1 may be too'],
    ])('a courier order (tracking %s): refused, both are named, the address stays', async (courier_tracking_no, said) => {
      Object.assign(dos()[0]!, { courier_code: 'SPX', courier_order_ref: 'HC-DO-1', courier_tracking_no });
      expect(await choose('SO-2')).toMatchObject({ status: 409, json: { error: 'courier_order_exists', parcelIndex: 0, message: `${first.json.parcels![0]!.doNumber} ${said}, so the address cannot change. Cancel it first.` } });
      expect(dos()[0]!.address1).toBe('12 Jalan ABC');
      expect((await choose('SO-1')).status).toBe(201);
    });

    test('a DO that was cancelled keeps its address, and the choice is refused', async () => {
      dos()[0]!.status = 'CANCELLED';
      expect(await choose('SO-2')).toMatchObject({ status: 409, json: { error: 'do_cancelled' } });
      expect(dos()[0]!.address1).toBe('12 Jalan ABC');
    });

    test('the chosen SO has no phone: refused, the address stays', async () => {
      tables.mfg_sales_orders![1]!.phone = null;
      expect(await choose('SO-2')).toMatchObject({ status: 409, json: { error: 'contact_missing' } });
      expect(dos()[0]!.address1).toBe('12 Jalan ABC');
    });
  });

  test('the commit worked but its answer was lost: the DOs are found and answered', async () => {
    state.loseCommitAnswer = true;
    expect(await send(body({ lines: [[1, 1]] }))).toMatchObject({ status: 201, json: { parcels: [{ index: 0 }] } });
    expect(dos()).toHaveLength(1);
  });

  test('the lines fail to write: 503, no DO is left, and the same key works on the next try', async () => {
    state.failInsertOf = 'delivery_order_items';
    expect(await send(body({ lines: [[1, 1]] }, { lines: [[2, 1]] }))).toMatchObject({ status: 503, json: { error: 'not_created' } });
    nothingWritten();
    state.failInsertOf = null;
    expect((await send(body({ lines: [[1, 1]] }, { lines: [[2, 1]] }))).status).toBe(201);
    expect(dos()).toHaveLength(2);
  });
});

test('an unexpected crash answers 500 with no detail, frees the key, and the same request works afterwards', async () => {
  state.throwOnClient = true;
  expect(await send(body({ lines: [[1, 1]] }))).toMatchObject({ status: 500, json: { error: 'internal_error', message: 'Something went wrong. Please try again.' } });
  expect(keys.size).toBe(0);
  state.throwOnClient = false;
  expect((await send(body({ lines: [[1, 1]] }))).status).toBe(201);
});

test('every error code the route can answer is in the contract', () => {
  const spec = JSON.parse(readFileSync(new URL('../contracts/tms-internal.openapi.json', import.meta.url), 'utf8'));
  const listed = new Set<string>();
  for (const r of Object.values(spec.paths['/delivery-orders/postage-drafts'].post.responses) as Array<{ $ref?: string; content?: unknown }>) {
    const full = r.$ref ? spec.components.responses[r.$ref.split('/').pop()!] : r;
    for (const e of Object.values(full.content['application/json'].examples ?? {}) as Array<{ value: { error?: string } }>) if (e.value.error) listed.add(e.value.error);
  }
  const src = ['src/scm/lib/tms-postage-drafts.ts', 'src/scm/lib/tms-postage-repeat.ts', 'src/scm/lib/tms-postage-address.ts', 'src/scm/lib/tms-postage-refusal.ts', 'src/middleware/idempotency.ts'].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).join('\n');
  const answered = [...src.matchAll(/refuse\(\d+, '(\w+)'|error: "(idempotency_\w+)"/g)].map((m) => m[1] ?? m[2]!);
  expect(answered.length).toBeGreaterThan(12);
  expect([...new Set(answered)].filter((e) => !listed.has(e))).toEqual([]);
});
