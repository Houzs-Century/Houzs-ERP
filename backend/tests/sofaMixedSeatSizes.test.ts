import { describe, expect, it } from 'vitest';
import { checkAllowedOptions } from '../src/scm/lib/allowed-options-check';
import { recomputeFromSnapshot, type MfgItemForRecompute, type ProductRowLite } from '../src/scm/lib/mfg-pricing-recompute';
import { sofaCellsOfLines } from '../src/scm/lib/sofa-fabric-change';
import { cellBbox, sofaModulePriceBookFromSkus, type SofaComboRow } from '../src/scm/shared';
import { splitSofaBuildIntoModuleLines } from '../src/scm/shared/so-sofa-split';

/* 2990 owner 2026-12-31: one sofa may be built in several seat sizes, 1B(LHF) 36" with
   L(RHF) 32". The POS sends each module's own `depth`; the sofa's reads 36" + 32". */
const slot = (height: string, sellingPriceSen: number, priceSen: number) => ({ height, tier: 'PRICE_2' as const, sellingPriceSen, priceSen });
const SKUS = [
  { code: '8213-1B(LHF)', sellPriceSen: null, seatHeightPrices: [slot('32', 149000, 50000), slot('36', 169000, 60000)] },
  { code: '8213-L(RHF)', sellPriceSen: null, seatHeightPrices: [slot('32', 189000, 70000), slot('36', 209000, 80000)] },
];
const PRICES = sofaModulePriceBookFromSkus(SKUS, '8213', '36');
const COSTS = SKUS.map((s) => ({ code: s.code, base_price_sen: null, price1_sen: null, cost_price_sen: null, seat_height_prices: s.seatHeightPrices }));
const PRODUCT: ProductRowLite = {
  code: '8213-1B(LHF)', category: 'SOFA', base_price_sen: null, price1_sen: null, cost_price_sen: null,
  seat_height_prices: null, base_model: '8213', model_id: '8213', sell_price_sen: null,
};
const FIRST = { id: 'a', moduleId: '1B(LHF)', x: 0, y: 0, rot: 0 as const };
const END = cellBbox(FIRST, '36')!.w;
const cells = (b: string, l: string) => [
  { id: 'a', moduleId: '1B(LHF)', x: 0, y: 0, rot: 0, depth: b }, { id: 'b', moduleId: 'L(RHF)', x: END, y: 0, rot: 0, depth: l },
];
const combo = (pricesByHeight: Record<string, number>): SofaComboRow => ({
  id: 'set', baseModel: '8213', modules: [['1B(LHF)'], ['L(RHF)']], tier: 'PRICE_2', customerId: null, pricesByHeight, effectiveFrom: '2026-01-01',
});
const quote = (tabletSen: number, combos: SofaComboRow[] = [], build = cells('36', '32'), depth = '36" + 32"') => recomputeFromSnapshot(
  { itemCode: PRODUCT.code, itemGroup: 'sofa', qty: 1, unitPriceSen: tabletSen, variants: { depth, cells: build } as MfgItemForRecompute['variants'] },
  PRODUCT, null, null, combos, { prices: PRICES, tier: 'PRICE_2' }, null, null, null, null, null, COSTS as never,
);

describe('a sofa of several seat sizes', () => {
  it('charges each module at its own size, and costs it so', () => {
    const r = quote(358000);
    expect(r).toMatchObject({ unit_price_sen: 358000, drift: false, unpriced: null });
    expect(r.sofa_module_prices_sen).toEqual({ '1B(LHF)': 169000, 'L(RHF)': 189000 });
    expect(r.unit_cost_sen).toBe(130000);
  });

  it('refuses a tablet that charged the whole sofa at one size', () => {
    expect(quote(338000).drift).toBe(true);
  });

  it('sells the set at the price of that mix only, one size per slot in their order', () => {
    expect(quote(330000, [combo({ 32: 300000, 36: 350000, '36_32': 330000 })])).toMatchObject({ unit_price_sen: 330000, sofaComboIds: ['set'] });
    expect(quote(358000, [combo({ 32: 300000, 36: 350000, '32_36': 330000 })])).toMatchObject({ unit_price_sen: 358000, sofaComboIds: [] });
  });

  it('leaves a sofa of one size at that size\'s set', () => {
    const plain = [{ id: 'a', moduleId: '1B(LHF)', x: 0, y: 0, rot: 0 }, { id: 'b', moduleId: 'L(RHF)', x: END, y: 0, rot: 0 }];
    expect(quote(350000, [combo({ 36: 350000, '36_32': 330000 })], plain as never, '36')).toMatchObject({ unit_price_sen: 350000, sofaComboIds: ['set'] });
  });

  it('does not sell a size with no price', () => {
    expect(quote(0, [], cells('36', '30')).unpriced).toMatchObject({ modules: ['L(RHF)'] });
  });

  it('books each module with its own size, and reads them back from its rows', () => {
    const split = splitSofaBuildIntoModuleLines({
      baseModel: '8213', cells: cells('36', '32'), buildUnitPriceSen: 358000, buildUnitCostSen: 130000,
      modulePrices: { '1B(LHF)': 169000, 'L(RHF)': 189000 }, moduleCostsSen: null, depth: '36',
    })!;
    expect(split.map((s) => [s.moduleCode, s.depth, s.unitPriceSen])).toEqual([['1B(LHF)', '36', 169000], ['L(RHF)', '32', 189000]]);
    const row = (code: string, i: number, seatHeight: string) => ({ item_code: `8213-${code}`, variants: { cellIndex: i, x: i * END, y: 0, rot: 0, seatHeight } });
    expect(sofaCellsOfLines([row('1B(LHF)', 0, '36'), row('L(RHF)', 1, '32')]).map((c) => c.depth)).toEqual(['36', '32']);
    expect(sofaCellsOfLines([row('1B(LHF)', 0, '36'), row('L(RHF)', 1, '36')]).map((c) => c.depth)).toEqual([undefined, undefined]);
  });

  it('checks every module\'s size against the ones the Model sells', () => {
    const product = { category: 'SOFA', code: PRODUCT.code, model_id: '8213' } as never;
    const model = { id: '8213', allowed_options: { sizes: ['32', '36'], mixed_seat_sizes: true } } as never;
    const check = (l: string) => checkAllowedOptions(product, model, { seatHeight: '36" + 32"', cells: cells('36', l) });
    expect(check('32')).toBeNull();
    expect(check('30')).toMatchObject({ field: 'seat_size', value: '30' });
  });

  it('is refused unless the Model has Mix seat sizes on', () => {
    const product = { category: 'SOFA', code: PRODUCT.code, model_id: '8213' } as never;
    const check = (options: object | null, build: unknown = cells('36', '32'), depth = '36" + 32"') => checkAllowedOptions(
      product, options && { id: '8213', allowed_options: options } as never, { depth, seatHeight: depth, cells: build } as never,
    );
    const refused = { error: 'variant_not_allowed', field: 'seat_size', value: '36" + 32"' };
    expect(check({ sizes: ['32', '36'], mixed_seat_sizes: true })).toBeNull();
    expect(check({ sizes: ['32', '36'] })).toMatchObject(refused);
    expect(check({ sizes: ['32', '36'], mixed_seat_sizes: false })).toMatchObject(refused);
    expect(check({ sizes: ['32', '36'], mixed_seat_sizes: 'true' })).toMatchObject(refused);
    expect(check({})).toMatchObject(refused);
    expect(check(null)).toMatchObject(refused);
    const [first, end] = cells('36', '32');
    expect(check({}, [{ ...first, depth: undefined }, end], '36')).toMatchObject(refused);
  });

  it('leaves a sofa of one size as it was, with the switch off', () => {
    const product = { category: 'SOFA', code: PRODUCT.code, model_id: '8213' } as never;
    const model = { id: '8213', allowed_options: { sizes: ['32', '36'] } } as never;
    const plain = [{ id: 'a', moduleId: '1B(LHF)' }, { id: 'b', moduleId: 'L(RHF)' }];
    expect(checkAllowedOptions(product, model, { depth: '36', seatHeight: '36', cells: plain })).toBeNull();
    expect(checkAllowedOptions(product, model, { depth: '36', seatHeight: '36"', cells: cells('36', '36') })).toBeNull();
    expect(checkAllowedOptions(product, model, { seatHeight: '30', cells: plain })).toMatchObject({ field: 'seat_size', value: '30' });
    expect(checkAllowedOptions(product, model, { seatHeight: '36' })).toBeNull();
  });
});
