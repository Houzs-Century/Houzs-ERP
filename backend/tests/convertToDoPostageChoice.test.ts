import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import type { Env, Variables } from '../src/scm/env';

const tables: Record<string, Row[]> = {};
const hook = { beforeCancel: null as (() => void) | null, historyFails: false, failRead: false, failSoLineRead: false, mode: undefined as string | undefined, soSyncs: 0 };

function client() {
  const sb = fakeSb(tables);
  const from = sb.from;
  const failed: unknown = new Proxy({}, { get: (_t, prop) => (prop === 'then' ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'connection lost' } }).then(ok) : () => failed) });
  sb.from = (t: string) => {
    const q = from(t);
    if (t === 'mfg_sales_order_items' && hook.failSoLineRead) {
      const select = q.select;
      q.select = (cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (cols !== 'doc_no') return select(cols, opts);
        hook.failSoLineRead = false;
        return failed as typeof q;
      };
    }
    if (t === 'delivery_orders') {
      const select = q.select;
      q.select = (cols?: string, opts?: { count?: string; head?: boolean }) => {
        if (!hook.failRead || !(cols ?? '').includes('courier_order_ref')) return select(cols, opts);
        return failed as typeof q;
      };
    }
    if (t === 'entity_audit_log') {
      const insert = q.insert;
      q.insert = (row: Row) => (hook.historyFails && row.action === 'CANCEL' ? Promise.resolve({ data: null, error: { message: 'refused' } }) : insert(row));
    }
    return q;
  };
  return Object.assign(sb, { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'not here' } }) });
}

vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => client() }));
vi.mock('../src/scm/lib/stock-post-tx', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  stockTxFor: (env: { DO_SHIP_MODE?: string }) => env.DO_SHIP_MODE === 'two-step' ? null : async (work: (tx: unknown) => Promise<{ ok: boolean }>) => {
    hook.beforeCancel?.();
    const before = structuredClone(tables);
    const out = await work(client());
    if (!out.ok) { for (const k of Object.keys(tables)) delete tables[k]; Object.assign(tables, before); }
    return out;
  },
}));

vi.mock('../src/scm/lib/so-delivery-sync', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  syncSoDeliveredFromDo: async () => { hook.soSyncs++; return { delivered: [], unsure: [] }; },
}));

const { deliveryOrdersMfg } = await import('../src/scm/routes/delivery-orders-mfg');

async function post(path: string, body: Row, user: Row = {}) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('user', { id: 7, name: 'Ops', permissions_set: new Set(['*']), ...user } as never);
    c.set('companyId', 1);
    c.set('supabase', client() as never);
    await next();
  });
  app.route('/', deliveryOrdersMfg);
  const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, (hook.mode ? { DO_SHIP_MODE: hook.mode } : {}) as never);
  return { status: res.status, json: (await res.json()) as Row, noWrite: [...res.headers.values()].some((v) => /no.?write/i.test(v)) };
}

const soLine = (id: string, doc: string, code: string, group: string, qty: number): Row => ({
  id, doc_no: doc, company_id: 1, item_code: code, item_group: group, description: code.toLowerCase(), uom: 'UNIT', qty, unit_price_sen: 1000, unit_cost_sen: 0,
  discount_sen: 0, variants: {}, cancelled: false, warehouse_id: 'wh', photo_urls: [], debtor_code: 'C1', debtor_name: 'Mei',
});
const so = (doc: string): Row => ({ doc_no: doc, company_id: 1, status: 'CONFIRMED', on_hold: false, debtor_code: 'C1', debtor_name: 'Mei', address1: '1 Jalan A', address2: null });
const postage = (over: Row = {}): Row => ({
  id: 'post-1', company_id: 1, do_number: 'HC-DO-1', status: 'DRAFT', delivery_type: 'POSTAGE', so_doc_no: 'SO-1', created_at: '2026-12-29T02:00:00Z',
  courier_order_ref: null, courier_tracking_no: null, courier_status: null, ...over,
});
const doLine = (id: string, soItemId: string, code: string, qty: number, doId = 'post-1'): Row =>
  ({ id, company_id: 1, delivery_order_id: doId, so_item_id: soItemId, item_code: code, item_group: 'ACCESSORY', description: `${code.toLowerCase()} name`, qty });
const shipLorryDo = (soItemId: string, code: string, qty: number): void => {
  const lorry = { id: 'lorry', company_id: 1, do_number: 'HC-DO-5', status: 'LOADED', delivery_type: null, so_doc_no: 'SO-1' };
  tables.delivery_orders!.push(lorry);
  tables.delivery_order_items!.push({ ...doLine('l-lorry', soItemId, code, qty, 'lorry'), parent: lorry, delivery_orders: lorry });
};

beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  Object.assign(hook, { beforeCancel: null, historyFails: false, failRead: false, failSoLineRead: false, mode: undefined, soSyncs: 0 });
  Object.assign(tables, {
    mfg_sales_orders: [so('SO-1'), so('SO-2')],
    mfg_sales_order_items: [soLine('mat', 'SO-1', 'MATT', 'MATTRESS', 1), soLine('pil', 'SO-1', 'PILLOW', 'ACCESSORY', 2), soLine('bol', 'SO-2', 'BOLSTER', 'ACCESSORY', 1)],
    delivery_orders: [postage()],
    delivery_order_items: [doLine('l1', 'pil', 'PILLOW', 2)],
    mfg_products: [{ code: 'PILLOW', company_id: 1, status: 'ACTIVE', category: 'ACCESSORY' }, { code: 'MATT', company_id: 1, status: 'ACTIVE', category: 'MATTRESS' }],
    warehouses: [{ id: 'wh', company_id: 1, code: 'KL', name: 'KL', is_active: true, is_default: true }],
  });
});

const both = [{ soItemId: 'mat', qty: 1 }, { soItemId: 'pil', qty: 2 }];
const convert = (over: Row = {}) => post('/from-sos', { asDraft: true, confirmAddress: true, picks: both, ...over });
const newDos = () => tables.delivery_orders!.filter((d) => d.delivery_type !== 'POSTAGE');
const linesOf = (doId: unknown) => tables.delivery_order_items!.filter((l) => l.delivery_order_id === doId).map((l) => [l.so_item_id, l.qty]);
const postageStatus = () => tables.delivery_orders!.find((d) => d.id === 'post-1')!.status;

describe('Convert to DO with goods on a draft postage DO', () => {
  test('asks first and changes nothing', async () => {
    const out = await convert();
    expect(out.status).toBe(409);
    expect(out.noWrite).toBe(true);
    expect(out.json).toMatchObject({
      error: 'on_postage_draft', otherGoods: true,
      postageDo: { doId: 'post-1', doNumber: 'HC-DO-1', waiting: false, goods: [{ name: 'pillow name', qty: 2 }], otherSos: [] },
    });
    expect(newDos()).toHaveLength(0);
    expect(postageStatus()).toBe('DRAFT');
  });

  test('keep: the lorry DO takes only the other goods', async () => {
    const out = await convert({ postageDraft: { 'post-1': 'keep' } });
    expect(out.status).toBe(201);
    expect(linesOf(out.json.id)).toEqual([['mat', 1]]);
    expect(postageStatus()).toBe('DRAFT');
  });

  test('keep with nothing else picked: no lorry DO', async () => {
    const out = await convert({ picks: [{ soItemId: 'pil', qty: 2 }], postageDraft: { 'post-1': 'keep' } });
    expect(out.status).toBe(409);
    expect(out.json.error).toBe('kept_on_postage');
    expect(newDos()).toHaveLength(0);
  });

  test('cancel: the postage DO is cancelled with its reason and the lorry DO takes everything', async () => {
    const out = await convert({ postageDraft: { 'post-1': 'cancel' } });
    expect(out.status).toBe(201);
    expect(linesOf(out.json.id)).toEqual([['mat', 1], ['pil', 2]]);
    expect(postageStatus()).toBe('CANCELLED');
    const note = `The goods go by lorry on ${out.json.doNumber}`;
    expect(tables.entity_audit_log!.find((r) => r.action === 'CANCEL')).toMatchObject({ entity_id: 'post-1', actor_name_snapshot: 'Ops', note });
    expect(tables.document_cancel_requests).toMatchObject([{ doc_key: 'post-1', status: 'EXECUTED', reason: note, requested_by: 7 }]);
  });

  test('names the SO whose goods would need a new postage DO', async () => {
    tables.delivery_order_items!.push(doLine('l2', 'bol', 'BOLSTER', 1));
    expect((await convert()).json.postageDo).toMatchObject({ goodsLeft: true, otherSos: ['SO-2'] });
  });

  test('says so when goods on the postage DO come from no SO line; a charge line is not goods', async () => {
    const own = (code: string, group: string) => ({ ...doLine('l2', '', code, 1), so_item_id: null, item_group: group });
    tables.delivery_order_items!.push(own('SVC-DELIVERY', 'SERVICE'));
    expect((await convert()).json.postageDo).toMatchObject({ goodsLeft: false, otherSos: [] });
    tables.delivery_order_items!.push({ ...own('PROTECTOR', 'ACCESSORY'), id: 'l3' });
    expect((await convert()).json.postageDo).toMatchObject({ goodsLeft: true, otherSos: [] });
  });

  test('names the own SO when the lorry takes only part of what the postage DO carries', async () => {
    tables.mfg_sales_order_items!.find((l) => l.id === 'pil')!.qty = 4;
    expect((await convert({ picks: [{ soItemId: 'pil', qty: 3 }] })).json.postageDo).toMatchObject({ goodsLeft: true, otherSos: ['SO-1'] });
    expect((await convert({ picks: [{ soItemId: 'pil', qty: 4 }] })).json.postageDo).toMatchObject({ goodsLeft: false, otherSos: [] });
  });

  test('the cancel leaves the SO status alone: the new DO sets it once it has shipped', async () => {
    const out = await convert({ picks: [{ soItemId: 'pil', qty: 2 }], postageDraft: { 'post-1': 'cancel' } });
    expect(out.status).toBe(201);
    expect(postageStatus()).toBe('CANCELLED');
    expect(hook.soSyncs).toBe(0);
  });

  test('a pick that fits beside the postage DO is not asked about', async () => {
    tables.mfg_sales_order_items!.find((l) => l.id === 'pil')!.qty = 5;
    const out = await convert({ picks: [{ soItemId: 'pil', qty: 3 }] });
    expect(out.status).toBe(201);
    expect(postageStatus()).toBe('DRAFT');
  });

  test('keep cuts a pick to what the postage DO leaves', async () => {
    tables.mfg_sales_order_items!.find((l) => l.id === 'pil')!.qty = 5;
    const out = await convert({ picks: [{ soItemId: 'pil', qty: 5 }], postageDraft: { 'post-1': 'keep' } });
    expect(linesOf(out.json.id)).toEqual([['pil', 3]]);
  });

  test.each([['cancelled', { status: 'CANCELLED' }], ['with a cancelled SPX order', { courier_order_ref: 'x', courier_status: 'CANCELLED' }], ['of another company', { company_id: 2 }]])('a postage DO %s is not asked about', async (_n, over) => {
    Object.assign(tables.delivery_orders![0]!, over);
    expect((await convert()).status).toBe(201);
  });

  test('a postage DO that SPX is booking: only keep works, "cancel" is asked again', async () => {
    tables.delivery_orders![0]!.courier_order_ref = 'HC-DO-1';
    const out = await convert({ postageDraft: { 'post-1': 'cancel' } });
    expect(out.json).toMatchObject({ error: 'on_postage_draft', postageDo: { waiting: true } });
    expect(postageStatus()).toBe('DRAFT');
    expect((await convert({ postageDraft: { 'post-1': 'keep' } })).status).toBe(201);
  });

  test('SPX starts booking after the answer: no cancel and no lorry DO', async () => {
    hook.beforeCancel = () => { tables.delivery_orders!.find((d) => d.id === 'post-1')!.courier_order_ref = 'HC-DO-1'; };
    const out = await convert({ postageDraft: { 'post-1': 'cancel' } });
    expect(out.status).toBe(409);
    expect(out.json.error).toBe('courier_order_exists');
    expect(postageStatus()).toBe('DRAFT');
    expect(newDos()).toHaveLength(0);
    expect(tables.delivery_order_items).toHaveLength(1);
  });

  test.each([undefined, 'two-step'])('two postage DOs: when the second cannot be cancelled the first is not either (ship mode %s)', async (mode) => {
    hook.mode = mode;
    tables.delivery_orders!.push(postage({ id: 'post-2', do_number: 'HC-DO-2' }));
    tables.delivery_order_items = [doLine('l1', 'pil', 'PILLOW', 1), doLine('l2', 'pil', 'PILLOW', 1, 'post-2')];
    hook.beforeCancel = () => { tables.delivery_orders!.find((d) => d.id === 'post-2')!.status = 'LOADED'; };
    const out = await convert({ postageDraft: { 'post-1': 'cancel', 'post-2': 'cancel' } });
    expect(out.status).toBe(409);
    expect(postageStatus()).toBe('DRAFT');
    expect(newDos()).toHaveLength(0);
  });

  test('two postage DOs share an SO line: the second is asked about only when it is needed, and counts with the first answer', async () => {
    tables.delivery_orders!.push(postage({ id: 'post-2', do_number: 'HC-DO-2' }));
    tables.delivery_order_items = [doLine('l1', 'pil', 'PILLOW', 1), doLine('l2', 'pil', 'PILLOW', 1, 'post-2')];
    const picks = [{ soItemId: 'pil', qty: 1 }];
    expect((await convert({ picks })).json.postageDo).toMatchObject({ doId: 'post-1', goodsLeft: false });
    expect((await convert({ picks, postageDraft: { 'post-1': 'keep' } })).json.postageDo).toMatchObject({ doId: 'post-2', goodsLeft: false });
    const out = await convert({ picks, postageDraft: { 'post-1': 'cancel' } });
    expect(linesOf(out.json.id)).toEqual([['pil', 1]]);
    expect(tables.delivery_orders!.find((d) => d.id === 'post-2')!.status).toBe('DRAFT');
  });

  test('two postage DOs share an SO line: the second names what the lorry does not take', async () => {
    tables.mfg_sales_order_items!.find((l) => l.id === 'pil')!.qty = 3;
    tables.delivery_orders!.push(postage({ id: 'post-2', do_number: 'HC-DO-2' }));
    tables.delivery_order_items = [doLine('l1', 'pil', 'PILLOW', 1), doLine('l2', 'pil', 'PILLOW', 2, 'post-2')];
    const out = await convert({ picks: [{ soItemId: 'pil', qty: 2 }], postageDraft: { 'post-1': 'cancel' } });
    expect(out.json.postageDo).toMatchObject({ doId: 'post-2', goodsLeft: true, otherSos: ['SO-1'] });
  });

  test('keep for a postage DO that was cancelled meanwhile is refused, not sent by lorry', async () => {
    tables.delivery_orders![0]!.status = 'CANCELLED';
    const out = await convert({ postageDraft: { 'post-1': 'keep' } });
    expect(out.status).toBe(409);
    expect(out.json.error).toBe('postage_do_changed');
    expect(newDos()).toHaveLength(0);
  });

  test('one of two postage DOs is being booked: the goods of the other can still go', async () => {
    tables.delivery_orders!.push(postage({ id: 'post-2', do_number: 'HC-DO-2' }));
    tables.delivery_orders![0]!.courier_order_ref = 'HC-DO-1';
    tables.delivery_order_items!.push(doLine('l2', 'bol', 'BOLSTER', 1, 'post-2'));
    const picks = [{ soItemId: 'pil', qty: 2 }, { soItemId: 'bol', qty: 1 }];
    expect((await convert({ picks })).json).toMatchObject({ otherGoods: false, canGoOn: true, postageDo: { doId: 'post-2', waiting: false } });
    expect((await convert({ picks, postageDraft: { 'post-2': 'cancel' } })).json).toMatchObject({ canGoOn: true, postageDo: { doId: 'post-1', waiting: true } });
    const out = await convert({ picks, postageDraft: { 'post-1': 'keep', 'post-2': 'cancel' } });
    expect(linesOf(out.json.id)).toEqual([['bol', 1]]);
    expect(postageStatus()).toBe('DRAFT');
  });

  test('the history names the person behind "log in as"', async () => {
    await post('/from-sos', { asDraft: true, confirmAddress: true, picks: both, postageDraft: { 'post-1': 'cancel' } }, { impersonator: { id: 1, name: 'Boss', email: null } });
    expect(tables.entity_audit_log!.find((r) => r.action === 'CANCEL')!.actor_name_snapshot).toBe('Ops [login-as by Boss]');
  });

  test('no history row, no cancel and no lorry DO', async () => {
    hook.historyFails = true;
    const out = await convert({ postageDraft: { 'post-1': 'cancel' } });
    expect(out.status).toBe(503);
    expect(postageStatus()).toBe('DRAFT');
    expect(newDos()).toHaveLength(0);
  });

  test('a failed read is a refusal', async () => {
    hook.failRead = true;
    const out = await convert();
    expect(out.status).toBe(503);
    expect(newDos()).toHaveLength(0);
  });
});

describe('the New DO form asks the same', () => {
  const save = (over: Row = {}) => post('/', {
    asDraft: true, confirmAddress: true, soDocNo: 'SO-1', debtorName: 'Mei', address1: '1 Jalan A',
    items: [{ soItemId: 'mat', itemCode: 'MATT', qty: 1 }, { soItemId: 'pil', itemCode: 'PILLOW', qty: 2 }], ...over,
  });
  test('asks, keeps, cancels', async () => {
    expect((await save()).json.error).toBe('on_postage_draft');
    expect(newDos()).toHaveLength(0);
    const kept = await save({ postageDraft: { 'post-1': 'keep' } });
    expect(linesOf(kept.json.id)).toEqual([['mat', 1]]);
    const moved = await save({ postageDraft: { 'post-1': 'cancel' } });
    expect(moved.status).toBe(201);
    expect(linesOf(moved.json.id)).toEqual([['mat', 1], ['pil', 2]]);
    expect(postageStatus()).toBe('CANCELLED');
  });
  test('more than the SO has left is refused, never cut', async () => {
    shipLorryDo('pil', 'PILLOW', 1);
    for (const postageDraft of [undefined, { 'post-1': 'cancel' }, { 'post-1': 'keep' }]) {
      expect((await save({ postageDraft })).json).toMatchObject({ error: 'over_remaining', remaining: 1, requested: 2 });
    }
    expect(postageStatus()).toBe('DRAFT');
    expect(newDos()).toHaveLength(1);
  });
  test('a failed read of the SO lines never skips the question', async () => {
    hook.failSoLineRead = true;
    expect((await save()).status).toBe(409);
    expect(newDos()).toHaveLength(0);
  });
  test('keep with a line of its own beside the SO: that line still goes by lorry', async () => {
    const out = await save({ items: [{ soItemId: 'pil', itemCode: 'PILLOW', qty: 2 }, { itemCode: 'EXTRA', itemGroup: 'MATTRESS', qty: 1 }], postageDraft: { 'post-1': 'keep' } });
    expect(out.json.error).not.toBe('kept_on_postage');
  });
});
