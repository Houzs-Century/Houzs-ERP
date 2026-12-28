import { describe, expect, it } from 'vitest';
import { SOFA_PRICE_TIERS, type SofaComboRow, type SofaModulePriceBook, type SofaPriceTier } from '../shared';
import type { SpecialAddonDef } from '../shared/mfg-pricing';
import { recomputeFromSnapshot, type MfgItemForRecompute, type ProductRowLite, type TrustSelling } from './mfg-pricing-recompute';
import { lineNotPriced } from './not-priced';

const sofa = (base_model: string): ProductRowLite => ({
  code: `${base_model.toUpperCase()}-2A(LHF)`, category: 'SOFA', base_price_sen: null, price1_sen: null, cost_price_sen: null,
  seat_height_prices: null, base_model, model_id: base_model, sell_price_sen: null,
});
const ORDINARY = { '2A(LHF)': 240000, 'L(RHF)': 190000 };
const PRICES: SofaModulePriceBook = { base: ORDINARY, tiers: { PRICE_2: ORDINARY, PRICE_4: { '2A(LHF)': 500000, 'L(RHF)': 400000 } } };
const COMBO: SofaComboRow = {
  id: 'set', baseModel: 'Annsa', modules: [['2A(LHF)'], ['L(RHF)']], tier: 'PRICE_2', customerId: null,
  pricesByHeight: { 24: 380000 }, tierPrices: { PRICE_FTL: { pricesByHeight: { 24: 690000 } } }, effectiveFrom: '2026-01-01',
};
const ADDON = { sofaTier2Delta: 190, sofaTier3Delta: 290, bedframeTier2Delta: 0, bedframeTier3Delta: 90 };
const TWO_L = [{ id: 'a', moduleId: '2A(LHF)', x: 0, y: 0, rot: 0 }, { id: 'b', moduleId: 'L(RHF)', x: 158, y: 0, rot: 0 }];

type Asked = {
  tier: SofaPriceTier | null; tabletSen: number; addonLevel?: 'PRICE_1' | 'PRICE_2'; combos?: SofaComboRow[];
  prices?: SofaModulePriceBook | null; cells?: unknown; model?: string; trust?: TrustSelling;
};
const quote = ({ tier, tabletSen, addonLevel = 'PRICE_1', combos = [], prices = PRICES, cells = TWO_L, model = 'Annsa', trust }: Asked) => recomputeFromSnapshot(
  { itemCode: sofa(model).code, itemGroup: 'sofa', qty: 1, unitPriceSen: tabletSen, variants: { depth: '24', cells } as MfgItemForRecompute['variants'] },
  sofa(model), null, null, combos, { prices, tier }, { sofaTier: addonLevel, bedframeTier: null }, ADDON, null, null, null, null, null, null, trust,
);

describe('recomputeFromSnapshot sells a sofa at its fabric\'s level', () => {
  it('charges the whole sofa the leather price, and passes a tablet that did too', () => {
    const r = quote({ tier: 'PRICE_4', tabletSen: 900000 });
    expect(r).toMatchObject({ unit_price_sen: 900000, drift: false, price_tier: 'PRICE_4', unpriced: null });
    expect(r.sofa_module_prices_sen).toEqual({ '2A(LHF)': 500000, 'L(RHF)': 400000 });
  });

  it('refuses a tablet that charged leather the ordinary price', () => {
    expect(quote({ tier: 'PRICE_4', tabletSen: 430000 }).drift).toBe(true);
  });

  it('an ordinary fabric sells at Price 2, its set included', () => {
    expect(quote({ tier: 'PRICE_2', tabletSen: 430000 })).toMatchObject({ unit_price_sen: 430000, drift: false, price_tier: 'PRICE_2' });
    expect(quote({ tier: 'PRICE_2', tabletSen: 380000, combos: [COMBO] })).toMatchObject({ unit_price_sen: 380000, drift: false, sofaComboIds: ['set'] });
  });

  it.each(['PRICE_1', 'PRICE_3', 'PRICE_HTL'] as const)('%s, where nothing has a price, is not sold: neither at Price 2 nor at what the tablet says', (tier) => {
    for (const tabletSen of [0, 430000]) {
      const r = quote({ tier, tabletSen, combos: [COMBO] });
      expect(r).toMatchObject({ unpriced: { what: 'sofa', tier, modules: ['2A(LHF)', 'L(RHF)'], seatHeight: '24' }, unit_price_sen: tabletSen, drift: false });
    }
  });

  it('a set priced at a level its pieces are not is sold there, shared out as the pieces are at the nearest cheaper one', () => {
    const r = quote({ tier: 'PRICE_FTL', tabletSen: 690000, combos: [COMBO] });
    expect(r).toMatchObject({ unit_price_sen: 690000, drift: false, unpriced: null, price_tier: 'PRICE_FTL' });
    expect(r.sofa_module_prices_sen).toEqual({ '2A(LHF)': 500000, 'L(RHF)': 400000 });
    expect(quote({ tier: 'PRICE_3', tabletSen: 0 }).sofa_module_prices_sen).toEqual(ORDINARY);
  });

  it('counts the voucher\'s set when it is the second one in the sofa', () => {
    const set = (id: string, modules: string[][], sen: number): SofaComboRow => ({ ...COMBO, id, modules, pricesByHeight: { 24: sen }, tierPrices: {} });
    const cells = ['2A(LHF)', '1A(RHF)', 'L(RHF)', '2NA'].map((moduleId, i) => ({ id: `${i}`, moduleId, x: [0, 158, 395, 253][i]!, y: 0, rot: 0 }));
    const r = quote({
      tier: 'PRICE_2', tabletSen: 0, cells, prices: { base: {}, tiers: {} },
      combos: [set('first', [['2A(LHF)'], ['1A(RHF)']], 300000), set('second', [['2NA'], ['L(RHF)']], 200000)],
    });
    expect(r).toMatchObject({ unit_price_sen: 500000, unpriced: null });
    expect([...r.sofaComboIds!].sort()).toEqual(['first', 'second']);
  });

  it('one whose price could not be worked out is not taken at the tablet\'s own figure', () => {
    for (const over of [{ prices: null }, { cells: null }, { cells: [] }]) {
      expect(quote({ tier: 'PRICE_2', tabletSen: 430000, ...over })).toMatchObject({ unpriced: { what: 'sofa', modules: [] } });
      expect(quote({ tier: null, tabletSen: 430000, ...over })).toMatchObject({ unpriced: null, unit_price_sen: 430000 });
    }
  });

  it('an office line stands at its typed price, or as a piece keyed on its own; a sofa laid out with no price typed does not', () => {
    expect(quote({ tier: 'PRICE_FTL', tabletSen: 500000, trust: true })).toMatchObject({ unit_price_sen: 500000, unpriced: null });
    expect(quote({ tier: 'PRICE_FTL', tabletSen: 0, trust: true })).toMatchObject({ unpriced: { modules: ['2A(LHF)', 'L(RHF)'] } });
    expect(quote({ tier: 'PRICE_FTL', tabletSen: 0, trust: true, cells: null })).toMatchObject({ unit_price_sen: 0, unpriced: null });
  });

  it('a company that does not price by fabric sells at its one price, keeps its combos to their own tier, and says nothing', () => {
    const { tierPrices: _none, ...houzs } = COMBO;
    expect(quote({ tier: null, tabletSen: 430000, combos: [houzs] })).toMatchObject({ unit_price_sen: 430000, price_tier: null, sofaComboIds: [], unpriced: null });
    expect(quote({ tier: null, tabletSen: 380000, combos: [{ ...houzs, tier: 'PRICE_1' }] })).toMatchObject({ unit_price_sen: 380000, price_tier: null });
    expect(quote({ tier: null, tabletSen: 190000, prices: { base: { 'L(RHF)': 190000 }, tiers: {} } })).toMatchObject({ unit_price_sen: 190000, drift: false, unpriced: null });
  });

  it('the fabric add-on goes on top of the level\'s price', () => {
    expect(quote({ tier: 'PRICE_4', tabletSen: 0, addonLevel: 'PRICE_2' }).unit_price_sen).toBe(919000);
  });

  it('keeps what an office author typed, priced at that level or not', () => {
    expect(quote({ tier: 'PRICE_4', tabletSen: 123400, trust: true })).toMatchObject({ unit_price_sen: 123400, price_tier: 'PRICE_4' });
    expect(quote({ tier: 'PRICE_HTL', tabletSen: 123400, trust: true })).toMatchObject({ unit_price_sen: 123400, price_tier: 'PRICE_HTL' });
  });
});

describe('2376 1A + 2A at 24", whose 2A is sold only in the set', () => {
  const sets: SofaComboRow = {
    id: '2376-set', baseModel: '2376', modules: [['1A(LHF)', '1A(RHF)'], ['2A(LHF)', '2A(RHF)']], tier: 'PRICE_2', customerId: null, pricesByHeight: { 24: 339000 },
    tierPrices: { PRICE_3: { pricesByHeight: { 24: 419000 } }, PRICE_HTL: { pricesByHeight: { 24: 469000 } }, PRICE_4: { pricesByHeight: { 24: 599000 } }, PRICE_FTL: { pricesByHeight: { 24: 689000 } } },
    effectiveFrom: '2026-01-01',
  };
  const prices: SofaModulePriceBook = { base: {}, tiers: { PRICE_2: { '1A(LHF)': 139000 }, PRICE_3: { '1A(LHF)': 159000 } } };
  const at = (tier: SofaPriceTier, tabletSen: number, combos = [sets], codes = ['1A(LHF)', '2A(RHF)']) =>
    quote({ tier, tabletSen, combos, prices, model: '2376', cells: codes.map((moduleId, i) => ({ id: `${i}`, moduleId, x: i * 95, y: 0, rot: 0 })) });

  it.each([['PRICE_2', 339000], ['PRICE_3', 419000], ['PRICE_HTL', 469000], ['PRICE_4', 599000], ['PRICE_FTL', 689000]] as const)('%s is %i sen', (tier, sen) => {
    expect(at(tier, sen)).toMatchObject({ unit_price_sen: sen, drift: false, unpriced: null, price_tier: tier });
  });

  it('is refused at a level with no price, and a set priced only at half leather does not help half thick', () => {
    expect(at('PRICE_1', 339000).unpriced).toMatchObject({ tier: 'PRICE_1' });
    const onlyHalf = { ...sets, pricesByHeight: {}, tierPrices: { PRICE_3: sets.tierPrices!.PRICE_3! } };
    expect(at('PRICE_3', 419000, [onlyHalf]).unpriced).toBeNull();
    expect(at('PRICE_HTL', 419000, [onlyHalf]).unpriced).toMatchObject({ tier: 'PRICE_HTL', modules: ['1A(LHF)', '2A(RHF)'] });
  });

  it('alone, the 2A is refused by name', () => {
    expect(lineNotPriced(at('PRICE_HTL', 0, [sets], ['2A(LHF)']))).toEqual({
      error: 'not_priced', itemCode: '2376-2A(LHF)', level: 'PRICE_HTL', modules: ['2A(LHF)'],
      reason: '2A(LHF) has no price in this fabric (Price 4 HTL) at 24", so this sofa cannot be sold in it. Choose another fabric, or set the price in SKU Master.',
    });
    expect(lineNotPriced(at('PRICE_2', 0, [sets], ['2A(LHF)']))!.reason).toBe('2A(LHF) has no price at 24", so this sofa cannot be sold. Set the price in SKU Master.');
  });
});

describe('recomputeFromSnapshot sells a bedframe at its fabric\'s level', () => {
  const KING: ProductRowLite = {
    code: 'ARIA-K', category: 'BEDFRAME', base_price_sen: 60000, price1_sen: null, cost_price_sen: 60000, seat_height_prices: null, base_model: 'aria', model_id: 'aria',
    sell_price_sen: 169000, pwp_price_sen: 149000, pos_tier_prices: { PRICE_4: { sellingPriceSen: 299000, pwpPriceSen: 249000 }, PRICE_3: { pwpPriceSen: 100 } },
  };
  const DRAWER: SpecialAddonDef = { code: 'Left Drawer', sellingPriceSen: 25000, costPriceSen: 9000 };
  const config = { divanHeights: [{ value: '10"', priceSen: 2000, sellingPriceSen: 5000 }], legHeights: [], totalHeights: [], gaps: [], specials: [], sofaLegHeights: [], sofaSpecials: [], sofaSizes: [] };
  const bed = (tier: SofaPriceTier | null, tabletSen: number, over: { product?: Partial<ProductRowLite>; pwpBaseSen?: number | null; addonLevel?: 'PRICE_1' | 'PRICE_3'; variants?: object; trust?: TrustSelling } = {}) => recomputeFromSnapshot(
    { itemCode: KING.code, itemGroup: 'bedframe', qty: 1, unitPriceSen: tabletSen, variants: (over.variants ?? {}) as MfgItemForRecompute['variants'] },
    { ...KING, ...over.product }, null, config, null, tier && { prices: null, tier }, { sofaTier: null, bedframeTier: over.addonLevel ?? 'PRICE_1' }, ADDON,
    over.pwpBaseSen ?? null, null, [DRAWER], null, null, null, over.trust,
  );

  it('at Price 2 costs what it did, each add-on once', () => {
    const variants = { divanHeight: '10"', specials: ['Left Drawer'] };
    const was = bed(null, 0, { variants, addonLevel: 'PRICE_3' });
    const now = bed('PRICE_2', 0, { variants, addonLevel: 'PRICE_3' });
    expect(now.unit_price_sen).toBe(169000 + 5000 + 25000 + 9000);
    expect({ ...now, price_tier: null }).toEqual(was);
  });

  it('at another level takes that level\'s price, the same add-ons on top', () => {
    const variants = { divanHeight: '10"', specials: ['Left Drawer'] };
    expect(bed('PRICE_4', 299000 + 39000, { variants, addonLevel: 'PRICE_3' })).toMatchObject({ unit_price_sen: 338000, drift: false, price_tier: 'PRICE_4', unpriced: null });
    expect(bed('PRICE_4', 169000).drift).toBe(true);
  });

  it('is refused where its level is blank, Price 2 included, and never costs only its add-ons', () => {
    for (const tier of SOFA_PRICE_TIERS.filter((t) => t !== 'PRICE_2' && t !== 'PRICE_4')) {
      expect(bed(tier, 0, { variants: { specials: ['Left Drawer'] } })).toMatchObject({ unit_price_sen: 0, unpriced: { what: 'bedframe', tier, modules: [], seatHeight: null } });
    }
    expect(lineNotPriced(bed('PRICE_FTL', 169000))).toEqual({
      error: 'not_priced', itemCode: 'ARIA-K', level: 'PRICE_FTL',
      reason: 'ARIA-K has no price in this fabric (Price 6 FTL), so this bedframe cannot be sold in it. Choose another fabric, or set the price in SKU Master.',
    });
    expect(lineNotPriced(bed('PRICE_2', 0, { product: { sell_price_sen: 0 } }))!.reason).toBe('ARIA-K has no price, so this bedframe cannot be sold. Set the price in SKU Master.');
  });

  it('a claimed voucher or a free promo needs no selling price', () => {
    expect(bed('PRICE_4', 249000, { pwpBaseSen: 249000 })).toMatchObject({ unit_price_sen: 249000, drift: false, unpriced: null });
    expect(bed('PRICE_FTL', 0, { pwpBaseSen: 0 })).toMatchObject({ unit_price_sen: 0, unpriced: null });
  });

  it('keeps what an office author typed, RM 0 said outright included, but does not take silence for RM 0', () => {
    expect(bed('PRICE_FTL', 200000, { trust: true })).toMatchObject({ unit_price_sen: 200000, price_tier: 'PRICE_FTL', unpriced: null });
    expect(bed('PRICE_FTL', 0, { trust: 'operator-zero' })).toMatchObject({ unit_price_sen: 0, unpriced: null });
    expect(bed('PRICE_4', 0, { trust: true })).toMatchObject({ unit_price_sen: 299000, unpriced: null });
    expect(bed('PRICE_FTL', 0, { trust: true })).toMatchObject({ unpriced: { what: 'bedframe', tier: 'PRICE_FTL' } });
  });
});
