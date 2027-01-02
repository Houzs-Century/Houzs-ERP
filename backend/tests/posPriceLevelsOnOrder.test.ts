/* 2990 owner 2026-12-27: a sofa or a bedframe is sold at its fabric's own Price 1-6,
   and a blank one is not for sale. What the server does with a POS order that says
   otherwise, on every road an order line comes in by. */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { mfgSalesOrders, tbcSwapCommandHandler, tbcSwapSofaCommandHandler } from '../src/scm/routes/mfg-sales-orders';
import { memoryPgrest, type Row } from './lib/memory-pgrest';

const fabric = (fabric_code: string, sofa: string, bedframe: string | null = null): Row =>
  ({ id: fabric_code, company_id: 2, fabric_code, is_active: true, sofa_price_tier: 'PRICE_2', pos_sofa_price_tier: sofa, pos_bedframe_price_tier: bedframe });
const module_ = (code: string, at: Row): Row => ({
  code: `2376-${code}`, name: `2376 ${code}`, company_id: 2, category: 'SOFA', status: 'ACTIVE', pos_active: true, base_model: '2376', model_id: null, sell_price_sen: null,
  seat_height_prices: Object.entries(at).map(([tier, sellingPriceSen]) => ({ height: '24', tier, sellingPriceSen })),
});

function world(over: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    companies: [{ id: 2, code: '2990' }, { id: 1, code: 'HOUZS' }],
    staff: [{ id: SCM_SYSTEM_STAFF_ID, user_id: 42, name: 'Salesperson', active: true, company_id: 2 }],
    mfg_sales_orders: [], mfg_sales_order_items: [], pwp_codes: [],
    mfg_products: [
      {
        code: 'ARIA-K', name: 'ARIA KING', company_id: 2, category: 'BEDFRAME', status: 'ACTIVE', pos_active: true, base_model: 'aria', model_id: null,
        sell_price_sen: 169000, pwp_price_sen: 149000, pos_tier_prices: { PRICE_4: { sellingPriceSen: 299000, pwpPriceSen: 249000 }, PRICE_3: { sellingPriceSen: 209000 } },
      },
      { code: 'AKKA-K', name: 'AKKA KING', company_id: 2, category: 'MATTRESS', status: 'ACTIVE', pos_active: true, base_model: null, model_id: null, sell_price_sen: 99000, pwp_price_sen: 0 },
      { code: 'PILLOW', name: 'PILLOW', company_id: 2, category: 'ACCESSORY', status: 'ACTIVE', pos_active: true, base_model: null, model_id: null, sell_price_sen: 9900, pwp_price_sen: 4900 },
      module_('1A(LHF)', { PRICE_2: 139000, PRICE_3: 159000 }), module_('2A(RHF)', {}),
    ],
    pos_sofa_combos: [{
      id: 'set', company_id: 2, base_model: '2376', modules: [['1A(LHF)', '1A(RHF)'], ['2A(LHF)', '2A(RHF)']], accessories: [], tier: 'PRICE_2',
      selling_prices_by_height: { 24: 339000 }, pwp_prices_by_height: {},
      tier_prices: { PRICE_4: { selling_prices_by_height: { 24: 599000 }, pwp_prices_by_height: {} }, PRICE_FTL: { selling_prices_by_height: { 24: 689000 }, pwp_prices_by_height: {} } },
      default_free_gifts: [], effective_from: '2026-01-01', created_at: '2026-01-01T00:00:00Z', deleted_at: null,
    }],
    fabric_trackings: [
      fabric('BF-01', 'PRICE_3', 'PRICE_2'), fabric('EM-01', 'PRICE_2'), fabric('HL-1', 'PRICE_3'), fabric('HTL-1', 'PRICE_HTL'), fabric('FL-1', 'PRICE_4'), fabric('FTL-1', 'PRICE_FTL'),
    ],
    ...over,
  };
  const caller = { sessionOrigin: 'pos' as string | undefined, companyId: 2, companyCode: '2990' };
  const sb = memoryPgrest(tables, { upsert_customer_by_name_phone: () => 'customer-1', next_doc_no_n: () => 1 });
  const app = new Hono();
  app.use('*', async (c, next) => {
    for (const [key, value] of Object.entries({
      user: { id: SCM_SYSTEM_STAFF_ID, user_metadata: { name: 'Salesperson' } }, supabase: sb, ...caller, allowedCompanyIds: [caller.companyId],
      houzsUser: { id: 42, name: 'Salesperson', permissions_set: new Set(['scm.so.view_all', 'scm.so.attribute_other']) },
    })) c.set(key as never, value as never);
    await next();
  });
  app.onError((e, c) => c.json({ thrown: e.stack ?? e.message }, 500));
  app.post('/swap/:docNo/:itemId', (c) => tbcSwapCommandHandler(c, sb));
  app.post('/exchange/:docNo/:itemId', (c) => tbcSwapSofaCommandHandler(c, sb));
  app.route('/', mfgSalesOrders as never);
  const send = async (method: string, path: string, body: Row | null) => {
    const res = await app.request(path, {
      method, headers: { 'Content-Type': 'application/json', 'X-SO-Edit-Lease': 'lease' }, ...(body ? { body: JSON.stringify(body) } : {}),
    }, { HOUZS_OWNS_2990: 'true' } as never, { waitUntil: () => undefined, passThroughOnException: () => undefined } as never);
    return { status: res.status, body: (await res.json()) as Row, released: [...res.headers].some(([name, value]) => name.includes('idempotency') && value === 'no-write') };
  };
  return { tables, caller, send, lines: () => tables.mfg_sales_order_items! };
}

const bed = (fabricCode: string | null, unitPriceSen: number, variants: Row = {}, itemCode = 'ARIA-K'): Row =>
  ({ itemCode, itemGroup: 'bedframe', qty: 1, unitPriceSen, variants: { ...(fabricCode ? { fabricCode } : {}), ...variants } });
const CELLS = [{ id: 'a', moduleId: '1A(LHF)', x: 0, y: 0, rot: 0 }, { id: 'b', moduleId: '2A(RHF)', x: 95, y: 0, rot: 0 }];
const set = (fabricCode: string, unitPriceSen: number, variants: Row = {}): Row =>
  ({ itemCode: '2376-1A(LHF)', itemGroup: 'sofa', qty: 1, unitPriceSen, variants: { fabricCode, depth: '24', cells: CELLS, ...variants } });
const create = (w: ReturnType<typeof world>, ...items: Row[]) => w.send('POST', '/', { debtorName: 'Ah Meng', phone: '0123456789', asDraft: true, items });
const total = (rows: Row[]) => rows.reduce((sum, r) => sum + r.unit_price_sen, 0);

describe('a new order from the POS', () => {
  it.each([['EM-01', 339000, undefined], ['FL-1', 599000, 'PRICE_4'], ['FTL-1', 689000, 'PRICE_FTL']])('sells the set in %s at %i sen, and says at which level', async (code, sen, level) => {
    const w = world();
    const res = await create(w, set(code, sen, { sofaPriceTier: 'PRICE_1', bedframePriceTier: 'PRICE_1' }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(total(w.lines())).toBe(sen);
    for (const line of w.lines()) expect([line.variants.sofaPriceTier, line.variants.bedframePriceTier]).toEqual([level, undefined]);
  });

  it.each([['BF-01', 169000, undefined], ['EM-01', 169000, undefined], ['HL-1', 209000, 'PRICE_3'], ['FL-1', 299000, 'PRICE_4'], [null, 169000, undefined]])('sells the bedframe in %s at %i sen', async (code, sen, level) => {
    const w = world();
    const res = await create(w, bed(code, sen, { bedframePriceTier: 'PRICE_FTL', sofaPriceTier: 'PRICE_FTL' }));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(w.lines()[0]).toMatchObject({ unit_price_sen: sen });
    expect([w.lines()[0]!.variants.bedframePriceTier, w.lines()[0]!.variants.sofaPriceTier]).toEqual([level, undefined]);
  });

  it('an older tablet still on the ordinary price is told the leather one', async () => {
    const w = world();
    expect(await create(w, bed('FL-1', 169000))).toMatchObject({ status: 400, body: { error: 'pricing_drift', client: 169000, server: 299000 } });
    expect(await create(w, set('FL-1', 339000))).toMatchObject({ status: 400, body: { error: 'pricing_drift', server: 599000 } });
    expect(w.lines()).toEqual([]);
  });

  it.each([['a bedframe', bed('FTL-1', 169000), 'PRICE_FTL', undefined], ['a bedframe at RM 0', bed('HTL-1', 0), 'PRICE_HTL', undefined], ['a set', set('HTL-1', 339000), 'PRICE_HTL', ['1A(LHF)', '2A(RHF)']], ['a set at RM 0', set('HL-1', 0), 'PRICE_3', ['2A(RHF)']]])(
    'refuses %s with no price in its fabric, gives the voucher back, and lets the same order be sent again', async (_what, item, level, modules) => {
      const w = world({ pwp_codes: [{ code: 'PW-1', company_id: 2, status: 'AVAILABLE', type: 'pwp', reward_category: 'ACCESSORY', eligible_reward_model_ids: [], reward_combo_ids: [] }] });
      const res = await create(w, { itemCode: 'PILLOW', itemGroup: 'accessory', qty: 1, unitPriceSen: 4900, variants: { pwp: true, pwpCode: 'PW-1' } }, item);
      expect(res).toMatchObject({ status: 409, body: { error: 'not_priced', lineIdx: 1, itemCode: item.itemCode, level }, released: true });
      expect(res.body.modules).toEqual(modules);
      expect(res.body.reason).toMatch(/so this (sofa|bedframe) cannot be sold in it/);
      expect(w.tables.mfg_sales_orders).toEqual([]);
      expect(w.lines()).toEqual([]);
      expect(w.tables.pwp_codes![0]).toMatchObject({ status: 'AVAILABLE', redeemed_doc_no: null });
    });

  it('refuses a sofa it cannot price at all, rather than take the tablet\'s figure', async () => {
    const w = world();
    expect(await create(w, set('EM-01', 339000, { cells: undefined }))).toMatchObject({ status: 409, body: { error: 'not_priced', itemCode: '2376-1A(LHF)' } });
  });

  it('a voucher pays its fabric\'s own PWP price, and is refused where there is none', async () => {
    const code = (type: string): Row => ({ code: 'PW-1', company_id: 2, status: 'AVAILABLE', type, reward_category: 'BEDFRAME', eligible_reward_model_ids: [], reward_combo_ids: [] });
    const reward = { pwp: true, pwpCode: 'PW-1' };
    const paid = world({ pwp_codes: [code('pwp')] });
    expect((await create(paid, bed('FL-1', 249000, reward))).status).toBe(201);
    expect(paid.lines()[0]).toMatchObject({ unit_price_sen: 249000, variants: { bedframePriceTier: 'PRICE_4' } });
    const none = await create(world({ pwp_codes: [code('pwp')] }), bed('HL-1', 149000, reward));
    expect(none).toMatchObject({ status: 409, body: { error: 'pwp_code_rejected' } });
    expect(none.body.reason).toContain('no PWP price');
    const free = world({ pwp_codes: [code('promo')] });
    expect((await create(free, bed('FTL-1', 0, reward))).status).toBe(201);
    expect(free.lines()[0]).toMatchObject({ unit_price_sen: 0 });
  });

  it('a voucher for the second set in the sofa counts', async () => {
    const combo = (id: string, modules: string[][], sen: number, pwp: number): Row => ({
      id, company_id: 2, base_model: '2376', modules, accessories: [], tier: 'PRICE_2', selling_prices_by_height: { 24: sen }, pwp_prices_by_height: { 24: pwp }, tier_prices: {},
      default_free_gifts: [], effective_from: '2026-01-01', created_at: '2026-01-01T00:00:00Z', deleted_at: null,
    });
    const cells = [['1A(LHF)', 0], ['2A(RHF)', 95], ['2NA', 253], ['L(RHF)', 395]].map(([moduleId, x], i) => ({ id: `${i}`, moduleId, x, y: 0, rot: 0 }));
    for (const rewarded of ['one', 'two']) {
      const w = world({
        pos_sofa_combos: [combo('one', [['1A(LHF)'], ['2A(RHF)']], 300000, 250000), combo('two', [['2NA'], ['L(RHF)']], 200000, 150000)],
        pwp_codes: [{ code: 'PW-1', company_id: 2, status: 'AVAILABLE', type: 'pwp', reward_category: 'SOFA', eligible_reward_model_ids: [], reward_combo_ids: [rewarded] }],
      });
      w.tables.mfg_products!.push(module_('2NA', {}), module_('L(RHF)', {}));
      const res = await create(w, set('EM-01', 450000, { cells, pwp: true, pwpCode: 'PW-1' }));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(total(w.lines())).toBe(450000);
    }
  });

  it('an office order with no price typed and none at its level is refused too: not a draft, nor a sofa\'s piece keyed on its own', async () => {
    const office = world();
    office.caller.sessionOrigin = undefined;
    const spec = { divanHeight: '10"', legHeight: '6"', gap: '10"', seatHeight: '24' };
    const confirmed = (item: Row) => office.send('POST', '/', { debtorName: 'Ah Meng', phone: '0123456789', venue: 'KL', salespersonId: SCM_SYSTEM_STAFF_ID, noFair: true, items: [{ ...item, variants: { ...item.variants, ...spec } }] });
    expect(await confirmed(bed('FTL-1', 0))).toMatchObject({ status: 409, body: { error: 'not_priced', lineIdx: 0, itemCode: 'ARIA-K', level: 'PRICE_FTL' } });
    expect(await confirmed(set('HTL-1', 0))).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_HTL' } });
    expect(office.lines()).toEqual([]);
    for (const saved of [await create(office, bed('FTL-1', 0)), await confirmed({ ...bed('FTL-1', 0), zeroPriceIntended: true }), await confirmed(set('HTL-1', 0, { cells: undefined }))]) {
      expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    }
    expect(office.lines().map((l) => l.unit_price_sen)).toEqual([0, 0, 0]);
  });

  it('an office order keeps the price typed on it, and another company sells whatever the fabric', async () => {
    const office = world();
    office.caller.sessionOrigin = undefined;
    expect((await create(office, bed('FTL-1', 200000), bed('FL-1', 0))).status).toBe(201);
    expect(office.lines().map((l) => [l.unit_price_sen, l.variants.bedframePriceTier])).toEqual([[200000, 'PRICE_FTL'], [299000, 'PRICE_4']]);
    const houzs = world();
    Object.assign(houzs.caller, { companyId: 1, companyCode: 'HOUZS' });
    for (const rows of Object.values(houzs.tables)) for (const r of rows) if (r.company_id) r.company_id = 1;
    expect((await create(houzs, bed('FL-1', 169000, { bedframePriceTier: 'PRICE_4' }))).status).toBe(201);
    expect(houzs.lines()[0]).toMatchObject({ unit_price_sen: 169000, variants: { fabricCode: 'FL-1' } });
    expect(houzs.lines()[0]!.variants.bedframePriceTier).toBeUndefined();
  });
});

describe('an order already made', () => {
  const placed = (rows: Row[], over: Record<string, Row[]> = {}) => world({
    mfg_sales_orders: [{
      doc_no: 'SO-1', company_id: 2, status: 'DRAFT', processing_date: null, salesperson_id: 42, customer_id: 'customer-1',
      edit_lease_token: 'lease', edit_lease_expires_at: new Date(Date.now() + 600000).toISOString(), edit_lease_user_id: 42,
    }],
    mfg_sales_order_items: rows, ...over,
  });
  const stored = (id: string, item_code: string, item_group: string, unit: number, variants: Row, over: Row = {}): Row => ({
    id, doc_no: 'SO-1', company_id: 2, item_code, item_group, qty: 1, unit_price_sen: unit, discount_sen: 0, total_sen: unit, unit_cost_sen: 50000, line_cost_sen: 50000,
    line_no: 1, cancelled: false, variants, ...over,
  });
  const king = (tiers: Row) => ({ mfg_products: world().tables.mfg_products!.map((p) => (p.code === 'ARIA-K' ? { ...p, pos_tier_prices: tiers } : p)) });
  const sofaLines = (variants: Row = {}) => [['1A(LHF)', 0, 139000], ['2A(RHF)', 95, 200000]].map(([code, x, unit], i) =>
    stored(`s${i}`, `2376-${code}`, 'sofa', unit as number, { buildKey: 'build-1', seatHeight: '24', cellIndex: i, x, y: 0, rot: 0, fabricCode: 'EM-01', ...variants }));

  describe('a line added to it', () => {
    it('sells at its fabric\'s level, and says which', async () => {
      const w = placed([]);
      const res = await w.send('POST', '/SO-1/items', bed('FL-1', 299000, { bedframePriceTier: 'PRICE_1' }));
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(w.lines()[0]).toMatchObject({ unit_price_sen: 299000, variants: { bedframePriceTier: 'PRICE_4' } });
    });

    it('is refused where there is no price, and its voucher given back', async () => {
      expect(await placed([]).send('POST', '/SO-1/items', bed('FTL-1', 169000))).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_FTL' } });
      const w = placed([], { pwp_codes: [{ code: 'PW-1', company_id: 2, status: 'AVAILABLE', type: 'pwp', reward_category: 'SOFA', eligible_reward_model_ids: [], reward_combo_ids: ['set'] }] });
      expect(await w.send('POST', '/SO-1/items', set('HTL-1', 339000, { pwp: true, pwpCode: 'PW-1' }))).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_HTL' } });
      expect(w.lines()).toEqual([]);
      expect(w.tables.pwp_codes![0]).toMatchObject({ status: 'AVAILABLE', redeemed_doc_no: null });
    });

    it('from the office it keeps the price typed, and is refused with none', async () => {
      const w = placed([]);
      w.caller.sessionOrigin = undefined;
      expect(await w.send('POST', '/SO-1/items', bed('FTL-1', 0))).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_FTL' } });
      expect(w.lines()).toEqual([]);
      expect((await w.send('POST', '/SO-1/items', bed('FTL-1', 350000))).status).toBe(201);
      expect(w.lines()[0]).toMatchObject({ unit_price_sen: 350000, variants: { bedframePriceTier: 'PRICE_FTL' } });
    });

    it('a voucher pays its fabric\'s own PWP price', async () => {
      const pwp_codes = [{ code: 'PW-1', company_id: 2, status: 'AVAILABLE', type: 'pwp', reward_category: 'BEDFRAME', eligible_reward_model_ids: [], reward_combo_ids: [] }];
      const reward = { pwp: true, pwpCode: 'PW-1' };
      const w = placed([], { pwp_codes: structuredClone(pwp_codes) });
      expect((await w.send('POST', '/SO-1/items', bed('FL-1', 249000, reward))).status).toBe(201);
      expect(w.lines()[0]).toMatchObject({ unit_price_sen: 249000 });
      const none = await placed([], { pwp_codes }).send('POST', '/SO-1/items', bed('HL-1', 149000, reward));
      expect(none).toMatchObject({ status: 409, body: { error: 'pwp_code_rejected', reason: expect.stringContaining('no PWP price') } });
    });
  });

  describe('a line edited on it', () => {
    const leatherBed = (variants: Row = {}) => stored('b', 'ARIA-K', 'bedframe', 169000, { fabricCode: 'FL-1', divanHeight: '10"', ...variants });

    it('keeps its price while its fabric, size and pieces stay, priced there or not', async () => {
      const w = placed([leatherBed()], king({}));
      for (const [body, unit] of [[{ qty: 2 }, 169000], [{ remark: 'call first', unitPriceSen: 1 }, 169000], [{ variants: { fabricCode: 'FL-1', divanHeight: '12"' }, unitPriceSen: 0 }, 169000]] as const) {
        const res = await w.send('PATCH', '/SO-1/items/b', body);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expect(w.lines()[0]).toMatchObject({ unit_price_sen: unit });
        expect(w.lines()[0]!.variants.bedframePriceTier).toBeUndefined();
      }
    });

    it('is refused in another fabric or size with no price, and changes nothing', async () => {
      const w = placed([leatherBed()], king({}));
      const before = structuredClone(w.lines());
      expect(await w.send('PATCH', '/SO-1/items/b', { variants: { fabricCode: 'FTL-1' }, unitPriceSen: 169000 })).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_FTL' } });
      w.tables.mfg_products!.push({ ...w.tables.mfg_products!.find((p) => p.code === 'ARIA-K')!, code: 'ARIA-Q' });
      expect(await w.send('PATCH', '/SO-1/items/b', { itemCode: 'ARIA-Q' })).toMatchObject({ status: 409, body: { error: 'not_priced', itemCode: 'ARIA-Q', level: 'PRICE_4' } });
      expect(w.lines()).toEqual(before);
    });

    it('takes the price of its new fabric, and says at which level', async () => {
      const w = placed([leatherBed()]);
      expect(await w.send('PATCH', '/SO-1/items/b', { variants: { fabricCode: 'HL-1' }, unitPriceSen: 169000 })).toMatchObject({ status: 400, body: { error: 'pricing_drift', server: 209000 } });
      expect((await w.send('PATCH', '/SO-1/items/b', { variants: { fabricCode: 'HL-1', bedframePriceTier: 'PRICE_FTL' }, unitPriceSen: 209000 })).status).toBe(200);
      expect(w.lines()[0]).toMatchObject({ unit_price_sen: 209000, variants: { fabricCode: 'HL-1', bedframePriceTier: 'PRICE_3' } });
    });

    it('an office edit keeps the typed price, and the level moves only with the fabric', async () => {
      const w = placed([leatherBed()]);
      w.caller.sessionOrigin = undefined;
      expect((await w.send('PATCH', '/SO-1/items/b', { variants: { fabricCode: 'FL-1', divanHeight: '12"' }, unitPriceSen: 171000 })).status).toBe(200);
      expect(w.lines()[0]).toMatchObject({ unit_price_sen: 171000 });
      expect(w.lines()[0]!.variants.bedframePriceTier).toBeUndefined();
      expect((await w.send('PATCH', '/SO-1/items/b', { variants: { fabricCode: 'FTL-1' }, unitPriceSen: 171000 })).status).toBe(200);
      expect(w.lines()[0]).toMatchObject({ unit_price_sen: 171000, variants: { bedframePriceTier: 'PRICE_FTL' } });
    });
  });

  describe('a sofa exchanged on it', () => {
    it('sells at its fabric\'s level, and says which', async () => {
      const w = placed(sofaLines());
      const res = await w.send('POST', '/exchange/SO-1/s0', { item: set('FL-1', 599000, { sofaPriceTier: 'PRICE_1' }) });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(total(w.lines())).toBe(599000);
      for (const line of w.lines()) expect(line.variants).toMatchObject({ fabricCode: 'FL-1', sofaPriceTier: 'PRICE_4' });
    });

    it('is refused where there is no price', async () => {
      const w = placed(sofaLines());
      const before = structuredClone(w.lines());
      expect(await w.send('POST', '/exchange/SO-1/s0', { item: set('HTL-1', 339000) })).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_HTL', modules: ['1A(LHF)', '2A(RHF)'] } });
      w.caller.sessionOrigin = undefined;
      expect(await w.send('POST', '/exchange/SO-1/s0', { item: set('HTL-1', 0) })).toMatchObject({ status: 409, body: { error: 'not_priced' } });
      expect(w.lines()).toEqual(before);
    });
  });

  describe('the Special Add-ons ticked on a sofa in pieces', () => {
    const ticks = { specials: ['Latex Seat'], specialIds: ['Latex Seat'], specialLabels: ['Latex Seat'], specialChoices: { 'Latex Seat': [] } };
    const pencil = async (w: ReturnType<typeof world>) => {
      Object.assign(w.tables.mfg_sales_orders![0]!, { on_hold: false, created_at: '2026-12-01T00:00:00Z' });
      const res = await w.send('GET', '/mine?salesperson=all', null);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.salesOrders[0].items as Row[]).map((i) => i.variants.specialIds);
    };

    it.each([
      ['a new order', () => world(), 'POST', '/', { debtorName: 'Ah Meng', phone: '0123456789', asDraft: true, items: [set('EM-01', 339000, ticks)] }],
      ['a sofa added to an order', () => placed([]), 'POST', '/SO-1/items', set('EM-01', 339000, ticks)],
      ['a sofa exchanged on an order', () => placed(sofaLines()), 'POST', '/exchange/SO-1/s0', { item: set('EM-01', 339000, ticks) }],
    ] as const)('are on each piece of %s, where it prints and where it is listed', async (_road, start, method, path, body) => {
      const w = start();
      const res = await w.send(method, path, body);
      expect([200, 201], JSON.stringify(res.body)).toContain(res.status);
      expect(w.lines().map((l) => l.item_code)).toEqual(['2376-1A(LHF)', '2376-2A(RHF)']);
      for (const l of w.lines()) {
        expect(l).toMatchObject({ variants: ticks, description2: expect.stringContaining('SPECIAL: Latex Seat'), custom_specials: [{ description: 'Latex Seat' }] });
      }
    });

    it('show in the POS pencil as they are, whether the POS or the ERP ticked them', async () => {
      const erpTicked = { specials: ['Latex Seat'], specialLabels: ['Latex Seat'], specialChoices: {} };
      expect(await pencil(placed(sofaLines(erpTicked)))).toEqual([['Latex Seat'], ['Latex Seat']]);
      expect(await pencil(placed(sofaLines({ specials: [], specialIds: ['Latex Seat'] })))).toEqual([[], []]);
      expect(await pencil(placed(sofaLines({ specialIds: ['Latex Seat'] })))).toEqual([[], []]);
      expect(await pencil(placed(sofaLines()))).toEqual([undefined, undefined]);
    });
  });

  describe('the voucher that paid for its bedframe gone with the mattress', () => {
    const swapped = (tiers: Row) => {
      const reward = stored('b', 'ARIA-K', 'bedframe', 249000, { fabricCode: 'FL-1', bedframePriceTier: 'PRICE_4', pwp: true, pwpCode: 'PW-1' });
      const w = placed([stored('m', 'AKKA-K', 'mattress', 99000, {}), reward], {
        ...king(tiers),
        pwp_rules: [{ id: 'r', company_id: 2, active: true, trigger_category: 'MATTRESS', trigger_eligible_model_ids: ['akka'], trigger_combo_ids: [], reward_category: 'BEDFRAME', eligible_reward_model_ids: [], qty_per_trigger: 1, type: 'pwp' }],
        pwp_codes: [{ code: 'PW-1', company_id: 2, rule_id: 'r', status: 'USED', type: 'pwp', reward_category: 'BEDFRAME', source_doc_no: 'SO-1', trigger_item_code: 'AKKA-K', redeemed_doc_no: 'SO-1' }],
      });
      const akka = w.tables.mfg_products!.find((p) => p.code === 'AKKA-K')!;
      akka.model_id = 'akka';
      w.tables.mfg_products!.push({ ...akka, code: 'OTHER-K', model_id: 'other' });
      return { ...w, swap: () => w.send('POST', '/swap/SO-1/m', { itemCode: 'OTHER-K' }) };
    };

    it('puts the bedframe back to its own fabric\'s price', async () => {
      const w = swapped({ PRICE_4: { sellingPriceSen: 299000, pwpPriceSen: 249000 } });
      const res = await w.swap();
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(w.lines()[1]).toMatchObject({ unit_price_sen: 299000, variants: { fabricCode: 'FL-1', bedframePriceTier: 'PRICE_4' } });
      expect(w.lines()[1]!.variants.pwp).toBeUndefined();
    });

    it('is refused where that has none', async () => {
      expect(await swapped({ PRICE_4: { pwpPriceSen: 249000 } }).swap()).toMatchObject({ status: 409, body: { error: 'not_priced', itemCode: 'ARIA-K', level: 'PRICE_4' } });
    });
  });
});
