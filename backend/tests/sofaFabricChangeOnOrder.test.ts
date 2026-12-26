import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { tbcUpdateCommandHandler } from '../src/scm/routes/mfg-sales-orders';

type Row = Record<string, any>;

/** In-memory PostgREST: enough of it for one tbc-update, jsonb `->>` filters included. */
class Query {
  private tests: Array<(row: Row) => boolean> = [];
  private patch: Row | null = null;
  private added: Row[] | null = null;
  constructor(private rows: Row[]) {}
  private where(test: (row: Row) => boolean) { this.tests.push(test); return this; }
  select() { return this; }
  order() { return this; }
  limit() { return this; }
  lte() { return this; }
  range() { return this; }
  or() { return this; }
  not() { return this; }
  eq(col: string, value: unknown) { return this.where((r) => String(r[col]) === String(value)); }
  neq(col: string, value: unknown) { return this.where((r) => String(r[col]) !== String(value)); }
  is(col: string, value: unknown) { return this.where((r) => (r[col] ?? null) === value); }
  in(col: string, values: unknown[]) { return this.where((r) => values.map(String).includes(String(r[col]))); }
  filter(col: string, _op: string, value: unknown) {
    const [json, key] = col.split('->>');
    return this.where((r) => String(r[json!]?.[key!] ?? '') === String(value));
  }
  update(patch: Row) { this.patch = patch; return this; }
  insert(rows: Row | Row[]) { this.added = [rows].flat(); return this; }
  upsert(rows: Row | Row[]) { return this.insert(rows); }
  private run() {
    if (this.added) { this.rows.push(...this.added); return this.added; }
    const hit = this.rows.filter((r) => this.tests.every((t) => t(r)));
    if (this.patch) for (const r of hit) Object.assign(r, this.patch);
    return hit;
  }
  maybeSingle() { return Promise.resolve({ data: this.run()[0] ?? null, error: null }); }
  single() { return this.maybeSingle(); }
  then(ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) {
    const data = this.run();
    return Promise.resolve({ data, error: null, count: data.length }).then(ok, no);
  }
}

const seat = (tier: string, sellingPriceSen: number) => ({ height: '24', tier, sellingPriceSen });
const module_ = (code: string, price2: number, price4: number | null, price1: number | null = null): Row => ({
  code, company_id: 2, category: 'SOFA', status: 'ACTIVE', base_model: 'Annsa', model_id: null, sell_price_sen: null,
  seat_height_prices: [
    { height: '24', tier: 'PRICE_1', sellingPriceSen: price1 }, seat('PRICE_2', price2), ...(price4 ? [seat('PRICE_4', price4)] : []),
  ],
});
const combo = (over: Row = {}): Row => ({
  id: 'set', company_id: 2, base_model: 'Annsa', modules: [['2A(LHF)', '2A(RHF)'], ['L(LHF)', 'L(RHF)']], accessories: [],
  tier: 'PRICE_2', selling_prices_by_height: { 24: 380000 }, pwp_prices_by_height: {}, tier_prices: {}, default_free_gifts: [],
  effective_from: '2026-01-01', created_at: '2026-01-01T00:00:00Z', deleted_at: null, ...over,
});
const line = (id: string, code: string, cellIndex: number, x: number, unit: number, variants: Row = {}, over: Row = {}): Row => ({
  id, doc_no: 'SO-1', company_id: 2, item_code: `ANNSA-${code}`, item_group: 'sofa', qty: 1, unit_price_sen: unit, discount_sen: 0,
  total_sen: unit, unit_cost_sen: 50000, line_cost_sen: 50000, cancelled: false,
  variants: { buildKey: 'build-1', depth: '24', cellIndex, x, y: 0, rot: 0, fabricId: 'EM', fabricCode: 'EM-01', ...variants }, ...over,
});

function order(lines: Row[], tables: Record<string, Row[]> = {}) {
  const db: Record<string, Row[]> = {
    mfg_sales_orders: [{
      doc_no: 'SO-1', company_id: 2, status: 'DRAFT', processing_date: null, salesperson_id: 42,
      edit_lease_token: 'lease', edit_lease_expires_at: new Date(Date.now() + 600000).toISOString(), edit_lease_user_id: 42,
    }],
    mfg_sales_order_items: lines,
    mfg_products: [module_('ANNSA-2A(LHF)', 240000, 500000), module_('ANNSA-L(RHF)', 190000, 400000)],
    pos_sofa_combos: [],
    fabric_trackings: [
      { id: '1', company_id: 2, fabric_code: 'EM-01', is_active: true, sofa_price_tier: 'PRICE_2' },
      { id: '2', company_id: 2, fabric_code: 'EM-02', is_active: true, sofa_price_tier: 'PRICE_2' },
      { id: '3', company_id: 2, fabric_code: 'MONZA FL 113', is_active: true, sofa_price_tier: 'PRICE_4' },
      { id: '4', company_id: 2, fabric_code: 'MONZA FL 295', is_active: true, sofa_price_tier: 'PRICE_4' },
      { id: '5', company_id: 2, fabric_code: 'VELVET-1', is_active: true, sofa_price_tier: 'PRICE_1' },
    ],
    ...tables,
  };
  const sb = { from: (table: string) => new Query(db[table] ||= []), rpc: vi.fn(async () => ({ data: null, error: null })) };
  const app = new Hono();
  app.use('*', async (c, next) => {
    for (const [key, value] of Object.entries({
      user: { id: SCM_SYSTEM_STAFF_ID }, houzsUser: { id: 42, name: 'Salesperson', permissions_set: new Set(['scm.so.view_all']) },
      companyId: 2, companyCode: '2990', supabase: sb,
    })) c.set(key as never, value as never);
    await next();
  });
  app.post('/:docNo/:itemId', (c) => tbcUpdateCommandHandler(c, sb));
  return async (change: string | Row, itemId = 'a') => {
    const variants = typeof change === 'string' ? { fabricId: change.replace(/[ -]\d+$/, '').replace(' ', '-'), fabricCode: change } : change;
    const res = await app.request(`/SO-1/${itemId}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-SO-Edit-Lease': 'lease' },
      body: JSON.stringify({ variants }),
    }, {} as never, { waitUntil: () => undefined, passThroughOnException: () => undefined } as never);
    return { status: res.status, body: (await res.json()) as Row };
  };
}

const ordinary = () => [line('a', '2A(LHF)', 0, 0, 240000), line('b', 'L(RHF)', 1, 158, 190000)];
const leather = { fabricId: 'MONZA-FL', fabricCode: 'MONZA FL 113', sofaPriceTier: 'PRICE_4' };
const units = (lines: Row[]) => lines.map((l) => l.unit_price_sen as number);
const total = (lines: Row[]) => units(lines).reduce((sum, u) => sum + u, 0);

describe('a new fabric on a sofa already ordered', () => {
  it('ordinary to leather: the whole sofa moves to the leather price, on every module line', async () => {
    const lines = ordinary();
    const res = await order(lines)('MONZA FL 113');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(total(lines)).toBe(900000);
    expect(units(lines).every((u, i) => u > [240000, 190000][i]!)).toBe(true);
    for (const l of lines) {
      expect(l.variants).toMatchObject({ fabricCode: 'MONZA FL 113', sofaPriceTier: 'PRICE_4' });
      expect(l).toMatchObject({ total_sen: l.unit_price_sen, line_margin_sen: l.unit_price_sen - 50000 });
    }
    expect(res.body.deltaSen).toBe(470000);
  });

  it('leather back to ordinary takes the difference off, even past one module\'s own price', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 100000, leather), line('b', 'L(RHF)', 1, 158, 800000, leather)];
    expect((await order(lines)('EM-01')).status).toBe(200);
    expect(total(lines)).toBe(430000);
    expect(units(lines).every((u) => u >= 0)).toBe(true);
    for (const l of lines) expect(l.variants.sofaPriceTier).toBeUndefined();
  });

  it('another colour of the same tier leaves the price alone', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 123400, leather), line('b', 'L(RHF)', 1, 158, 1, leather)];
    expect((await order(lines)('MONZA FL 295')).status).toBe(200);
    expect(units(lines)).toEqual([123400, 1]);
    expect(lines[1]!.variants).toMatchObject({ fabricCode: 'MONZA FL 295', sofaPriceTier: 'PRICE_4' });
  });

  it('an open colour filled with an ordinary fabric leaves the price alone', async () => {
    const open = { fabricId: undefined, fabricCode: undefined };
    const lines = [line('a', '2A(LHF)', 0, 0, 240000, open), line('b', 'L(RHF)', 1, 158, 190000, open)];
    expect((await order(lines)('EM-01')).status).toBe(200);
    expect(units(lines)).toEqual([240000, 190000]);
  });

  it('leather ordered before leather had a price gives nothing back', async () => {
    const before = { fabricId: 'MONZA-FL', fabricCode: 'MONZA FL 113' };
    const lines = [line('a', '2A(LHF)', 0, 0, 240000, before), line('b', 'L(RHF)', 1, 158, 190000, before)];
    expect((await order(lines)('EM-01')).status).toBe(200);
    expect(total(lines)).toBe(430000);
  });

  it('a Price 1 fabric with no prices of its own costs what an ordinary one does, and is remembered as one', async () => {
    const lines = ordinary();
    expect((await order(lines)('VELVET-1')).status).toBe(200);
    expect(units(lines)).toEqual([240000, 190000]);
    for (const l of lines) expect(l.variants.sofaPriceTier).toBeUndefined();
    // Price 1 gets prices later: this sofa was not sold at them.
    const mfg_products = [module_('ANNSA-2A(LHF)', 240000, 500000, 200000), module_('ANNSA-L(RHF)', 190000, 400000, 150000)];
    expect((await order(lines, { mfg_products })('MONZA FL 113')).status).toBe(200);
    expect(total(lines)).toBe(900000);
  });

  it('a combo moves between its own two prices', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 200000), line('b', 'L(RHF)', 1, 158, 180000)];
    const tier_prices = { PRICE_4: { selling_prices_by_height: { 24: 800000 }, pwp_prices_by_height: { 24: 700000 } } };
    expect((await order(lines, { pos_sofa_combos: [combo({ tier_prices })] })('MONZA FL 113')).status).toBe(200);
    expect(total(lines)).toBe(800000);
  });

  it('a voucher reward moves between its PWP prices', async () => {
    const reward = { pwp: true, pwpCode: 'PW-1' };
    const lines = [line('a', '2A(LHF)', 0, 0, 160000, reward), line('b', 'L(RHF)', 1, 158, 140000, reward)];
    const tier_prices = { PRICE_4: { selling_prices_by_height: { 24: 800000 }, pwp_prices_by_height: { 24: 700000 } } };
    expect((await order(lines, {
      pos_sofa_combos: [combo({ pwp_prices_by_height: { 24: 300000 }, tier_prices })],
      pwp_codes: [{ code: 'PW-1', company_id: 2, reward_combo_ids: ['set'] }],
    })('MONZA FL 113')).status).toBe(200);
    expect(total(lines)).toBe(700000);
  });

  it('refuses a set sold with its accessories when the set has no price in the fabric', async () => {
    const set = { sofaAccessoryGroupKey: 'build-1', sofaAccessories: [{ id: 'p', modelId: 'cushion', cellId: 'gone' }] };
    const pos_sofa_combos = [combo({ accessories: [{ modelId: 'cushion', qty: 1 }] })];
    const lines = [line('a', '2A(LHF)', 0, 0, 200000, set), line('b', 'L(RHF)', 1, 158, 180000, set)];
    const before = structuredClone(lines);
    expect(await order(lines, { pos_sofa_combos })('MONZA FL 113')).toMatchObject({ status: 409, body: { error: 'sofa_set_not_priced_in_fabric' } });
    expect(lines).toEqual(before);
    expect((await order(lines, { pos_sofa_combos })('EM-02')).status).toBe(200);
    expect(units(lines)).toEqual([200000, 180000]);
  });

  it('refuses a cheaper fabric when a module line\'s discount no longer fits', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 500000, leather), line('b', 'L(RHF)', 1, 158, 400000, leather, { discount_sen: 350000 })];
    expect(await order(lines)('EM-01')).toMatchObject({ status: 422, body: { error: 'discount_exceeds_new_price', discount: 350000 } });
    expect(units(lines)).toEqual([500000, 400000]);
  });
});

describe('a new leg height on a sofa already ordered', () => {
  const legs = [{ value: '6"', priceSen: 0, sellingPriceSen: 0 }, { value: '2"', priceSen: 0, sellingPriceSen: 5000 }];
  const maintenance_config_history = [{ scope: 'master', company_id: 2, effective_from: '2026-01-01', created_at: '2026-01-01T00:00:00Z', config: { sofaLegHeights: legs } }];
  const legged = (variants: Row = { legHeight: '6"' }) => [line('a', '2A(LHF)', 0, 0, 240000, variants), line('b', 'L(RHF)', 1, 158, 190000, variants)];
  const leg = (lines: Row[]) => lines.map((l) => [l.variants.legHeight, l.variants.sofaLegHeight]);

  it('is the leg on every module line, on the printed order too, and is charged once', async () => {
    const lines = legged();
    expect(await order(lines, { maintenance_config_history })({ sofaLegHeight: '2"' })).toMatchObject({ status: 200, body: { deltaSen: 5000 } });
    expect(leg(lines)).toEqual([['2"', undefined], ['2"', undefined]]);
    for (const l of lines) expect(l.description2).toContain('LEG 2"');
    expect(total(lines)).toBe(435000);
  });

  it('replaces one that was filled in under the other name', async () => {
    const lines = legged({ sofaLegHeight: '2"' });
    expect(await order(lines, { maintenance_config_history })({ sofaLegHeight: '6"' })).toMatchObject({ status: 200, body: { deltaSen: -5000 } });
    expect(leg(lines)).toEqual([['6"', undefined], ['6"', undefined]]);
  });

  it('can be left to confirm later again', async () => {
    const lines = legged();
    expect((await order(lines)({ sofaLegHeight: null })).status).toBe(200);
    expect(leg(lines)).toEqual([[undefined, undefined], [undefined, undefined]]);
    for (const l of lines) expect(l.description2).not.toContain('LEG');
  });
});
