/* 2990 owner 2026-12-27: Price 1-6 on the 2990 POS's own masters: what its pages read
   and save. Order lines are in posPriceLevelsOnOrder.test.ts. */
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { fabricColours } from '../src/scm/routes/fabric-colours';
import { fabricLibrary } from '../src/scm/routes/fabric-library';
import { fabricTracking } from '../src/scm/routes/fabric-tracking';
import { listMfgProductsHandler, patchMfgProductHandler } from '../src/scm/routes/mfg-products';
import { memoryPgrest, type Row } from './lib/memory-pgrest';

function world(companyCode = '2990') {
  const company_id = companyCode === '2990' ? 2 : 1;
  const fabric = (fabric_code: string, pos_sofa_price_tier: string, pos_bedframe_price_tier: string | null): Row =>
    ({ id: fabric_code, company_id, fabric_code, fabric_description: null, is_active: true, sofa_price_tier: 'PRICE_4', pos_sofa_price_tier, pos_bedframe_price_tier });
  const tables: Record<string, Row[]> = {
    fabric_library: ['HTL', 'FTL', 'BF'].map((id) => ({ id, company_id, label: id, active: true, sort_order: 1 })),
    fabric_colours: ['HTL', 'FTL', 'BF'].map((fabric_id) => ({ fabric_id, colour_id: `${fabric_id}-1`, company_id, active: true })),
    fabric_trackings: [fabric('HTL-1', 'PRICE_HTL', 'PRICE_FTL'), fabric('FTL-1', 'PRICE_FTL', null), fabric('BF-1', 'PRICE_4', 'PRICE_2')],
    mfg_products: [
      { id: 'k', code: 'ARIA-K', name: 'ARIA KING', company_id, category: 'BEDFRAME', sell_price_sen: 169000, pwp_price_sen: 149000, pos_tier_prices: { PRICE_4: { sellingPriceSen: 299000 } }, status: 'ACTIVE', pos_active: true, model_id: null },
      { id: 's', code: '2376-1A(LHF)', name: '2376 1A', company_id, category: 'SOFA', pos_tier_prices: {}, status: 'ACTIVE', pos_active: true, model_id: null },
    ],
    master_price_history: [],
  };
  const app = new Hono();
  app.use('*', async (c, next) => {
    for (const [key, value] of Object.entries({
      supabase: memoryPgrest(tables), companyId: company_id, companyCode, allowedCompanyIds: [company_id], user: { id: SCM_SYSTEM_STAFF_ID },
      houzsUser: { id: 42, name: 'Loo', permissions_set: new Set(['*']) },
    })) c.set(key as never, value as never);
    await next();
  });
  app.route('/fabric-library', fabricLibrary as never);
  app.route('/fabric-colours', fabricColours as never);
  app.route('/fabric-tracking', fabricTracking as never);
  app.get('/mfg-products', listMfgProductsHandler as never);
  app.patch('/mfg-products/:id', patchMfgProductHandler as never);
  const send = async (path: string, body?: Row) => {
    const res = await app.request(path, body && { method: 'PATCH', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
    return { status: res.status, body: (await res.json()) as Row };
  };
  return { tables, send };
}

describe('the levels a fabric sells at, as the POS reads them', () => {
  const levels = (rows: Row[]) => rows.map((r) => [r.sofaPriceTier, r.bedframePriceTier]);

  it.each([['/fabric-library', 'fabrics'], ['/fabric-colours', 'colours']])('%s sends the two thick leathers only to a page that knows them', async (path, key) => {
    const { send } = world();
    expect(levels((await send(`${path}?priceLevels=6`)).body[key])).toEqual([['PRICE_HTL', 'PRICE_FTL'], ['PRICE_FTL', 'PRICE_FTL'], ['PRICE_4', 'PRICE_2']]);
    expect(levels((await send(path)).body[key])).toEqual([['PRICE_3', 'PRICE_4'], ['PRICE_4', 'PRICE_4'], ['PRICE_4', 'PRICE_2']]);
  });

  it.each([['/fabric-library', 'fabrics'], ['/fabric-colours', 'colours']])('%s sends none for another company', async (path, key) => {
    expect(levels((await world('HOUZS').send(`${path}?priceLevels=6`)).body[key])).toEqual([[null, null], [null, null], [null, null]]);
  });

  it.each(['/fabric-tracking', '/fabric-tracking/lite'])('%s sends what is set for bedframes', async (path) => {
    expect((await world().send(path)).body.fabrics.map((f: Row) => f.pos_bedframe_price_tier)).toEqual(['PRICE_FTL', null, 'PRICE_2']);
  });
});

const history = (tables: Record<string, Row[]>) => tables.master_price_history!.map((h) => [h.item_code, h.field, h.old_value_sen, h.new_value_sen]);

it('a sofa piece is priced at the thick leathers too, by seat size, beside its cost', async () => {
  const { tables, send } = world();
  const sofa = tables.mfg_products![1]!;
  sofa.seat_height_prices = [{ height: '24', tier: 'PRICE_4', priceSen: 90000, sellingPriceSen: 229000 }];
  const thick = { height: '24', tier: 'PRICE_HTL', sellingPriceSen: 199000 };
  expect((await send('/mfg-products/s', { seatHeightPrices: [sofa.seat_height_prices[0], thick] })).status).toBe(200);
  expect(sofa.seat_height_prices).toEqual([{ height: '24', tier: 'PRICE_4', priceSen: 90000, sellingPriceSen: 229000 }, thick]);
  expect(history(tables)).toEqual([['2376-1A(LHF)', 'seat_height_selling:24|PRICE_HTL', null, 199000]]);
});

describe('a bedframe\'s own price at each level', () => {
  it('is read with its product, saved level by level, and kept in the price history', async () => {
    const { tables, send } = world();
    expect((await send('/mfg-products')).body.products[0]).toMatchObject({ pos_tier_prices: { PRICE_4: { sellingPriceSen: 299000 } } });
    const res = await send('/mfg-products/k', { posTierPrices: { PRICE_4: { pwpPriceSen: 249000 }, PRICE_HTL: { sellingPriceSen: 259000 } } });
    expect(res, JSON.stringify(res.body)).toMatchObject({ status: 200, body: { changed: 2 } });
    expect(tables.mfg_products![0]).toMatchObject({
      sell_price_sen: 169000, pwp_price_sen: 149000, pos_tier_prices: { PRICE_4: { sellingPriceSen: 299000, pwpPriceSen: 249000 }, PRICE_HTL: { sellingPriceSen: 259000 } },
    });
    expect(history(tables)).toEqual([['ARIA-K', 'pos_tier_pwp:PRICE_4', null, 249000], ['ARIA-K', 'pos_tier_selling:PRICE_HTL', null, 259000]]);
  });

  it.each([
    ['Price 2, which is the product\'s own', 'k', { PRICE_2: { sellingPriceSen: 1 } }, 400, 'invalid_pos_tier_prices'],
    ['a price that is not whole', 'k', { PRICE_4: { sellingPriceSen: 1.5 } }, 400, 'invalid_pos_tier_prices'],
    ['a product that is not a bedframe', 's', { PRICE_4: { sellingPriceSen: 1 } }, 409, 'pos_tier_prices_bedframe_only'],
  ])('refuses %s', async (_what, id, posTierPrices, status, error) => {
    const { tables, send } = world();
    const before = structuredClone(tables.mfg_products);
    expect(await send(`/mfg-products/${id}`, { posTierPrices })).toMatchObject({ status, body: { error } });
    expect(tables.mfg_products).toEqual(before);
    expect(history(tables)).toEqual([]);
  });
});
