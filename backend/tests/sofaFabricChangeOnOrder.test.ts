import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { tbcUpdateCommandHandler } from '../src/scm/routes/mfg-sales-orders';
import { memoryPgrest, type Row } from './lib/memory-pgrest';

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
  const sb = memoryPgrest(db);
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

  it('refuses a fabric at a level where the sofa has no price, and changes nothing', async () => {
    const lines = ordinary();
    const before = structuredClone(lines);
    expect(await order(lines)('VELVET-1')).toEqual({
      status: 409,
      body: {
        error: 'not_priced', itemCode: 'ANNSA-2A(LHF)', level: 'PRICE_1', modules: ['2A(LHF)', 'L(RHF)'],
        reason: '2A(LHF) and L(RHF) have no price in this fabric (Price 1) at 24", so this sofa cannot be sold in it. Choose another fabric, or set the price in SKU Master.',
      },
    });
    expect(lines).toEqual(before);
    const mfg_products = [module_('ANNSA-2A(LHF)', 240000, 500000, 200000), module_('ANNSA-L(RHF)', 190000, 400000, 150000)];
    expect((await order(lines, { mfg_products })('VELVET-1')).status).toBe(200);
    expect(total(lines)).toBe(350000);
    for (const l of lines) expect(l.variants.sofaPriceTier).toBe('PRICE_1');
  });

  it('refuses any other level once the one it was sold at has lost its price, but not another colour of its own', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 500000, leather), line('b', 'L(RHF)', 1, 158, 400000, leather)];
    const mfg_products = [module_('ANNSA-2A(LHF)', 240000, 500000), module_('ANNSA-L(RHF)', 190000, null)];
    const res = await order(lines, { mfg_products })('EM-01');
    expect(res).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_4', modules: ['L(RHF)'] } });
    expect(res.body.reason).toMatch(/^L\(RHF\) has no price at Price 5 \(FL\) at 24" any more/);
    expect(total(lines)).toBe(900000);
    expect((await order(lines, { mfg_products })('MONZA FL 295')).status).toBe(200);
    expect(total(lines)).toBe(900000);
  });

  it('an order from before the thick leathers had levels is still full leather, dearer than half thick', async () => {
    const at = (code: string, sen: number): Row => ({
      ...module_(code, sen, null), seat_height_prices: [seat('PRICE_2', sen), seat('PRICE_HTL', sen * 2), seat('PRICE_4', sen * 3), seat('PRICE_FTL', sen * 4)],
    });
    const thick = (id: string, fabric_code: string, pos_sofa_price_tier: string): Row => ({ id, company_id: 2, fabric_code, is_active: true, sofa_price_tier: 'PRICE_4', pos_sofa_price_tier });
    const tables = {
      mfg_products: [at('ANNSA-2A(LHF)', 240000), at('ANNSA-L(RHF)', 190000)],
      fabric_trackings: [thick('3', 'MONZA FL 113', 'PRICE_4'), thick('6', 'MONZA HTL 1', 'PRICE_HTL'), thick('7', 'MONZA FTL 1', 'PRICE_FTL')],
    };
    const lines = [line('a', '2A(LHF)', 0, 0, 720000, leather), line('b', 'L(RHF)', 1, 158, 570000, leather)];
    expect(await order(lines, tables)('MONZA HTL 1')).toMatchObject({ status: 200, body: { deltaSen: -430000 } });
    expect(total(lines)).toBe(430000 * 2);
    for (const l of lines) expect(l.variants.sofaPriceTier).toBe('PRICE_HTL');
    expect(await order(lines, tables)('MONZA FTL 1')).toMatchObject({ status: 200, body: { deltaSen: 860000 } });
    expect(total(lines)).toBe(430000 * 4);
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

  it('moves such a set between the set\'s own two prices, and refuses once either is gone', async () => {
    const set = { sofaAccessoryGroupKey: 'build-1', sofaAccessories: [{ id: 'p', modelId: 'cushion', cellId: 'gone' }] };
    const sold = (over: Row = {}) => [line('a', '2A(LHF)', 0, 0, 200000, { ...set, ...over }), line('b', 'L(RHF)', 1, 158, 180000, { ...set, ...over })];
    const priced = combo({ accessories: [{ modelId: 'cushion', qty: 1 }], tier_prices: { PRICE_4: { selling_prices_by_height: { 24: 800000 }, pwp_prices_by_height: {} } } });
    const lines = sold();
    expect((await order(lines, { pos_sofa_combos: [priced] })('MONZA FL 113')).status).toBe(200);
    expect(total(lines)).toBe(800000);
    for (const l of lines) expect(l.variants).toMatchObject({ sofaPriceTier: 'PRICE_4', sofaAccessoryGroupKey: 'build-1' });
    const res = await order(lines, { pos_sofa_combos: [{ ...priced, tier_prices: {} }] })('EM-01');
    expect(res).toMatchObject({ status: 409, body: { error: 'sofa_set_not_priced_in_fabric' } });
    expect(res.body.reason).toContain('no longer has the price it was sold at');
    expect(total(lines)).toBe(800000);
  });

  it('two sets in one sofa move together', async () => {
    const pieces = [['2A(LHF)', 0], ['1A(RHF)', 158], ['2NA', 253], ['L(RHF)', 395]] as const;
    const lines = pieces.map(([code, x], i) => line(`${i}`, code, i, x, 125000));
    const priced = (id: string, modules: string[][], two: number, four: number) =>
      combo({ id, modules, selling_prices_by_height: { 24: two }, tier_prices: { PRICE_4: { selling_prices_by_height: { 24: four }, pwp_prices_by_height: {} } } });
    const tables = {
      mfg_products: pieces.map(([code]) => ({ ...module_(`ANNSA-${code}`, 0, null), seat_height_prices: [] })),
      pos_sofa_combos: [priced('one', [['2A(LHF)'], ['1A(RHF)']], 300000, 700000), priced('two', [['2NA'], ['L(RHF)']], 200000, 500000)],
    };
    expect((await order(lines, tables)('MONZA FL 113', '0')).status).toBe(200);
    expect(total(lines)).toBe(1200000);
  });

  it('refuses a cheaper fabric when a module line\'s discount no longer fits', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 500000, leather), line('b', 'L(RHF)', 1, 158, 400000, leather, { discount_sen: 350000 })];
    expect(await order(lines)('EM-01')).toMatchObject({ status: 422, body: { error: 'discount_exceeds_new_price', discount: 350000 } });
    expect(units(lines)).toEqual([500000, 400000]);
  });
});

describe('a new fabric on a bedframe already ordered', () => {
  const PRICES = { PRICE_4: { sellingPriceSen: 299000, pwpPriceSen: 249000 }, PRICE_3: { sellingPriceSen: 209000 } };
  const king = (over: Row = {}): Row => ({
    code: 'ARIA-K', company_id: 2, category: 'BEDFRAME', status: 'ACTIVE', base_model: 'aria', model_id: null,
    sell_price_sen: 169000, pwp_price_sen: 149000, pos_tier_prices: PRICES, seat_height_prices: null, ...over,
  });
  const bed = (unit: number, variants: Row = {}, over: Row = {}): Row => ({
    ...line('a', '', 0, 0, unit), item_code: 'ARIA-K', item_group: 'bedframe', variants: { fabricId: 'BF', fabricCode: 'BF-01', divanHeight: '10"', ...variants }, ...over,
  });
  const fabric = (id: string, fabric_code: string, pos_bedframe_price_tier: string | null, sofa_price_tier = 'PRICE_2'): Row =>
    ({ id, company_id: 2, fabric_code, is_active: true, sofa_price_tier, pos_bedframe_price_tier });
  const fabric_trackings = [
    fabric('1', 'BF-01', 'PRICE_2', 'PRICE_4'), fabric('2', 'BF-02', 'PRICE_2'), fabric('3', 'MONZA FL 113', null, 'PRICE_4'), fabric('4', 'HL-1', 'PRICE_3'), fabric('5', 'FTL-1', 'PRICE_FTL'),
  ];
  const change = (lines: Row[], to: string, tables: Record<string, Row[]> = {}) => order(lines, { mfg_products: [king()], fabric_trackings, ...tables })(to);

  it('moves by the difference between the two levels\' prices, and leaves its add-ons on top once', async () => {
    const lines = [bed(169000 + 30000)];
    expect(await change(lines, 'MONZA FL 113')).toMatchObject({ status: 200, body: { deltaSen: 130000, unitPriceSen: 329000 } });
    expect(lines[0]).toMatchObject({ unit_price_sen: 329000, total_sen: 329000, variants: { fabricCode: 'MONZA FL 113', bedframePriceTier: 'PRICE_4' } });
    expect(lines[0]!.variants.sofaPriceTier).toBeUndefined();
    expect(lines[0]!.description2).not.toContain('PRICE');
    expect(await change(lines, 'HL-1')).toMatchObject({ status: 200, body: { deltaSen: -90000 } });
    expect(await change(lines, 'BF-02')).toMatchObject({ status: 200, body: { deltaSen: -40000 } });
    expect(lines[0]).toMatchObject({ unit_price_sen: 199000 });
    expect(lines[0]!.variants.bedframePriceTier).toBeUndefined();
  });

  it('gives nothing back for a level it was not sold at', async () => {
    const lines = [bed(169000, { fabricId: 'MONZA-FL', fabricCode: 'MONZA FL 113' })];
    expect(await change(lines, 'BF-01')).toMatchObject({ status: 200, body: { deltaSen: 0 } });
  });

  it('another colour of its level costs nothing, priced or not', async () => {
    expect(await change([bed(150000)], 'BF-02', { mfg_products: [king({ sell_price_sen: 0 })] })).toMatchObject({ status: 200, body: { deltaSen: 0 } });
  });

  it('refuses a level with no price, and one it was sold at that has none any more', async () => {
    const lines = [bed(169000)];
    const before = structuredClone(lines);
    expect(await change(lines, 'FTL-1')).toEqual({
      status: 409,
      body: {
        error: 'not_priced', itemCode: 'ARIA-K', level: 'PRICE_FTL',
        reason: 'ARIA-K has no price in this fabric (Price 6 FTL), so this bedframe cannot be sold in it. Choose another fabric, or set the price in SKU Master.',
      },
    });
    expect(lines).toEqual(before);
    const leatherBed = [bed(299000, { fabricId: 'MONZA-FL', fabricCode: 'MONZA FL 113', bedframePriceTier: 'PRICE_4' })];
    const res = await change(leatherBed, 'BF-01', { mfg_products: [king({ pos_tier_prices: {} })] });
    expect(res).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_4' } });
    expect(res.body.reason).toContain('the level this bedframe was sold at');
  });

  it('a voucher reward moves between its PWP prices, and one with none is refused', async () => {
    const reward = { pwp: true, pwpCode: 'PW-1' };
    const pwp_codes = [{ code: 'PW-1', company_id: 2, type: 'pwp' }];
    const lines = [bed(149000, reward)];
    expect(await change(lines, 'MONZA FL 113', { pwp_codes })).toMatchObject({ status: 200, body: { deltaSen: 100000 } });
    const res = await change([bed(149000, reward)], 'HL-1', { pwp_codes });
    expect(res).toMatchObject({ status: 409, body: { error: 'not_priced', level: 'PRICE_3' } });
    expect(res.body.reason).toContain('no PWP price');
  });

  it('a free promo reward and a free item stay free, whatever the fabric has', async () => {
    const promo = [bed(0, { pwp: true, pwpCode: 'PM-1' })];
    expect(await change(promo, 'FTL-1', { mfg_products: [king({ pwp_price_sen: 0 })], pwp_codes: [{ code: 'PM-1', company_id: 2, type: 'promo' }] }))
      .toMatchObject({ status: 200, body: { deltaSen: 0, unitPriceSen: 0 } });
    expect(promo[0]!.variants.bedframePriceTier).toBe('PRICE_FTL');
    expect(await change([bed(0, { freeItem: { campaignId: 'c', campaignName: 'Free bed' } })], 'FTL-1')).toMatchObject({ status: 200, body: { unitPriceSen: 0 } });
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

describe('a typed special order (Custom / other) on a line already ordered', () => {
  const typed = (note: string | null, chargeRM: number | null): Row => ({ extraAddonNote: note, extraAddonAmountRM: chargeRM });
  const charged = (chargeRM: number): Row => ({ extraAddonNote: 'Softer seat', extraAddonAmountRM: chargeRM });
  const mattress = (unit: number, variants: Row = {}, over: Row = {}): Row =>
    ({ ...line('a', '', 0, 0, unit), item_code: 'DREAM-K', item_group: 'mattress', variants, ...over });
  const mfg_products = [{ code: 'DREAM-K', company_id: 2, category: 'MATTRESS', status: 'ACTIVE', base_model: 'dream', model_id: null, sell_price_sen: 200000, seat_height_prices: null }];

  it('is on every piece of the sofa, on the printed order too, and text alone costs nothing', async () => {
    const lines = ordinary();
    expect(await order(lines)(typed('Softer seat', 0))).toMatchObject({ status: 200, body: { deltaSen: 0 } });
    for (const l of lines) {
      expect(l.variants.extraAddonNote).toBe('Softer seat');
      expect(l.variants).not.toHaveProperty('extraAddonAmountRM');
      expect(l.description2).toContain('SPECIAL: Softer seat');
      expect(l.custom_specials).toEqual([{ description: 'Softer seat', surchargeSen: 0 }]);
    }
    expect(units(lines)).toEqual([240000, 190000]);
  });

  it('a charge is billed once on the whole sofa, and changing it bills the difference', async () => {
    const lines = ordinary();
    expect(await order(lines)(typed('Softer seat', 150))).toMatchObject({ status: 200, body: { deltaSen: 15000 } });
    expect(total(lines)).toBe(445000);
    for (const l of lines) expect(l).toMatchObject({ total_sen: l.unit_price_sen, variants: { extraAddonAmountRM: 150 }, custom_specials: [{ description: 'Softer seat', surchargeSen: 15000 }] });
    expect(await order(lines)(typed('Softer seat', 200))).toMatchObject({ status: 200, body: { deltaSen: 5000 } });
    expect(total(lines)).toBe(450000);
    expect(await order(lines)({ extraAddonNote: 'Much softer seat' })).toMatchObject({ status: 200, body: { deltaSen: 0 } });
    expect(total(lines)).toBe(450000);
  });

  it('cleared, it takes its whole charge off, even past one piece\'s own price', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 60000, charged(1000)), line('b', 'L(RHF)', 1, 158, 440000, charged(1000))];
    expect(await order(lines)(typed(null, null))).toMatchObject({ status: 200, body: { deltaSen: -100000 } });
    expect(total(lines)).toBe(400000);
    for (const l of lines) {
      expect(l.variants).not.toHaveProperty('extraAddonNote');
      expect(l.variants).not.toHaveProperty('extraAddonAmountRM');
      expect(l).toMatchObject({ custom_specials: null });
      expect(l.description2).not.toContain('SPECIAL');
    }
  });

  it('leaves alone a piece that carries its own, typed line by line in the ERP', async () => {
    const own = { extraAddonNote: 'This piece 2 inches longer' };
    const lines = [line('a', '2A(LHF)', 0, 0, 240000), line('b', 'L(RHF)', 1, 158, 190000, own)];
    expect((await order(lines)(typed('Softer seat', 150))).status).toBe(200);
    expect(lines.map((l) => l.variants.extraAddonNote)).toEqual(['Softer seat', own.extraAddonNote]);
    expect(lines[1]).toMatchObject({ variants: own });
    expect(lines[1]!.variants).not.toHaveProperty('extraAddonAmountRM');
    expect(total(lines)).toBe(445000);
    const onlyOne = [line('a', '2A(LHF)', 0, 0, 240000, own), line('b', 'L(RHF)', 1, 158, 190000)];
    expect((await order(onlyOne)(typed('This piece 3 inches longer', 0))).status).toBe(200);
    expect(onlyOne.map((l) => l.variants.extraAddonNote)).toEqual(['This piece 3 inches longer', undefined]);
  });

  it('is charged on each unit of any other item', async () => {
    const lines = [mattress(200000, {}, { qty: 2, total_sen: 400000 })];
    expect(await order(lines, { mfg_products })(typed('Extra firm edge', 80))).toMatchObject({ status: 200, body: { unitPriceSen: 208000, totalSen: 416000 } });
  });

  it('is charged on top of a set sold with its accessories, and not on the accessory itself', async () => {
    const sofa = line('a', '2A(LHF)', 0, 0, 352000, { sofaAccessoryGroupKey: 'build-1', sofaAccessories: [{ id: 'p', modelId: 'cushion', cellId: 'gone' }] });
    const cushion = { ...line('c', '', 0, 0, 0), item_code: 'BC07', item_group: 'fabric_accessory', variants: { fabricCode: 'EM-01', sofaComboIncluded: { buildKey: 'build-1', pieceIds: ['p'] } } };
    const lines = [sofa, cushion];
    expect(await order(lines)(typed('Softer seat', 100))).toMatchObject({ status: 200, body: { deltaSen: 10000 } });
    expect(sofa).toMatchObject({ unit_price_sen: 362000, variants: { sofaAccessoryGroupKey: 'build-1' } });
    expect(await order(lines)(typed('Softer filling', 50), 'c')).toMatchObject({ status: 422, body: { error: 'extra_addon_on_free_line' } });
    expect((await order(lines)(typed('Softer filling', 0), 'c')).status).toBe(200);
    expect(cushion).toMatchObject({ unit_price_sen: 0, variants: { extraAddonNote: 'Softer filling' } });
  });

  it('a free item takes the text and refuses a charge', async () => {
    const lines = [mattress(0, { freeItem: { campaignId: 'c', campaignName: 'Free mattress' } })];
    expect(await order(lines, { mfg_products })(typed('Extra firm edge', 80))).toMatchObject({ status: 422, body: { error: 'extra_addon_on_free_line' } });
    expect(await order(lines, { mfg_products })(typed('Extra firm edge', 0))).toMatchObject({ status: 200, body: { unitPriceSen: 0 } });
  });

  it.each([
    ['a charge with no description', typed(null, 150), 'extra_addon_needs_description'],
    ['a charge that is not whole RM', typed('Softer seat', 12.5), 'extra_addon_amount_invalid'],
    ['a charge below zero', typed('Softer seat', -50), 'extra_addon_amount_invalid'],
  ])('refuses %s, and changes nothing', async (_label, change, error) => {
    const lines = ordinary();
    const before = structuredClone(lines);
    expect(await order(lines)(change)).toMatchObject({ status: 422, body: { error, reason: expect.any(String) } });
    expect(lines).toEqual(before);
  });
});

describe('Special Add-ons ticked on a sofa already ordered', () => {
  const special_addons = [
    { code: 'Latex Seat', label: 'Latex Seat', company_id: 2, categories: ['SOFA'], selling_price_sen: 30000, cost_price_sen: 12000, option_groups: [], compartment_prices: [], active: true },
    { code: 'Nylon Fabric', label: 'Nylon Fabric', company_id: 2, categories: ['SOFA'], selling_price_sen: 0, cost_price_sen: 0, active: true, compartment_prices: [],
      option_groups: [{ label: 'Side', required: true, choices: [{ label: 'Left', extraSen: 0 }, { label: 'Both', extraSen: 0 }] }] },
  ];
  const maintenance_config_history = [{ scope: 'master', company_id: 2, effective_from: '2026-01-01', created_at: '2026-01-01T00:00:00Z', config: {} }];
  const tables = { special_addons, maintenance_config_history };
  const ticks = (...codes: string[]): Row => ({
    specials: codes, specialIds: codes, specialLabels: codes, specialChoices: Object.fromEntries(codes.map((c) => [c, c === 'Nylon Fabric' ? ['Both'] : []])),
  });

  it('are on every piece, as on a new order, and are charged once', async () => {
    const lines = ordinary();
    expect(await order(lines, tables)(ticks('Latex Seat', 'Nylon Fabric'))).toMatchObject({ status: 200, body: { deltaSen: 30000 } });
    for (const l of lines) {
      expect(l.variants).toMatchObject(ticks('Latex Seat', 'Nylon Fabric'));
      expect(l.description2).toContain('SPECIAL: Latex Seat + Nylon Fabric (Both)');
      expect(l.custom_specials.map((s: Row) => s.description)).toEqual(['Latex Seat', 'Nylon Fabric']);
    }
    expect(total(lines)).toBe(460000);
    expect(lines.map((l) => l.unit_cost_sen - 50000)).toEqual([12000, 0]);
  });

  it('bring a piece an earlier tick had missed back in step', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 270000, ticks('Latex Seat')), line('b', 'L(RHF)', 1, 158, 190000)];
    expect(await order(lines, tables)(ticks('Latex Seat', 'Nylon Fabric'))).toMatchObject({ status: 200, body: { deltaSen: 0 } });
    expect(lines.map((l) => l.variants.specials)).toEqual([['Latex Seat', 'Nylon Fabric'], ['Latex Seat', 'Nylon Fabric']]);
  });

  it('come off every piece when unticked', async () => {
    const lines = [line('a', '2A(LHF)', 0, 0, 240000, ticks('Nylon Fabric')), line('b', 'L(RHF)', 1, 158, 190000, ticks('Nylon Fabric'))];
    expect((await order(lines, tables)(ticks())).status).toBe(200);
    for (const l of lines) {
      for (const key of ['specials', 'specialIds', 'specialLabels', 'specialChoices']) expect(l.variants).not.toHaveProperty(key);
      expect(l.description2).not.toContain('SPECIAL');
      expect(l.custom_specials).toBeNull();
    }
  });

  it('stay off another sofa on the order', async () => {
    const other = line('c', '2A(LHF)', 0, 0, 240000, { buildKey: 'build-2' });
    const lines = [...ordinary(), other];
    expect((await order(lines, tables)(ticks('Latex Seat'))).status).toBe(200);
    expect(other.variants).not.toHaveProperty('specials');
  });
});
