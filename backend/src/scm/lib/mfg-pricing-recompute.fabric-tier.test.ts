import { describe, expect, it } from 'vitest';
import type { SofaComboRow, SofaModulePriceBook, SofaPriceTier } from '../shared';
import { recomputeFromSnapshot, type MfgItemForRecompute, type ProductRowLite } from './mfg-pricing-recompute';

const ANNSA: ProductRowLite = {
  code: 'ANNSA-2A(LHF)', category: 'SOFA', base_price_sen: null, price1_sen: null, cost_price_sen: null,
  seat_height_prices: null, base_model: 'Annsa', model_id: 'annsa', sell_price_sen: null,
};
const ORDINARY = { '2A(LHF)': 240000, 'L(RHF)': 190000 };
const PRICES = { base: ORDINARY, tiers: { PRICE_2: ORDINARY, PRICE_4: { '2A(LHF)': 500000, 'L(RHF)': 400000 } } };
const COMBO: SofaComboRow = {
  id: 'set', baseModel: 'Annsa', modules: [['2A(LHF)'], ['L(RHF)']], tier: 'PRICE_2', customerId: null,
  pricesByHeight: { 24: 380000 }, tierPrices: {}, effectiveFrom: '2026-01-01',
};
const ADDON = { sofaTier2Delta: 190, sofaTier3Delta: 290, bedframeTier2Delta: 0, bedframeTier3Delta: 0 };

const quote = (
  tier: SofaPriceTier | null, tabletSen: number, addonLevel: 'PRICE_1' | 'PRICE_2' = 'PRICE_1', combos: SofaComboRow[] = [], prices: SofaModulePriceBook = PRICES,
) => recomputeFromSnapshot(
  {
    itemCode: 'ANNSA-2A(LHF)', itemGroup: 'sofa', qty: 1, unitPriceSen: tabletSen,
    variants: { depth: '24', cells: [
      { id: 'a', moduleId: '2A(LHF)', x: 0, y: 0, rot: 0 }, { id: 'b', moduleId: 'L(RHF)', x: 158, y: 0, rot: 0 },
    ] } as MfgItemForRecompute['variants'],
  },
  ANNSA, null, null, combos, { prices, tier }, { sofaTier: addonLevel, bedframeTier: null }, ADDON,
);

describe('recomputeFromSnapshot sells a sofa at its fabric\'s tier', () => {
  it('charges the whole sofa the leather price, and passes a tablet that did too', () => {
    const r = quote('PRICE_4', 900000);
    expect(r).toMatchObject({ unit_price_sen: 900000, drift: false, sofa_price_tier: 'PRICE_4' });
    expect(r.sofa_module_prices_sen).toEqual({ '2A(LHF)': 500000, 'L(RHF)': 400000 });
  });

  it('refuses a tablet that charged leather the ordinary price', () => {
    expect(quote('PRICE_4', 430000).drift).toBe(true);
  });

  it.each(['PRICE_1', 'PRICE_2', 'PRICE_3'] as const)('a %s fabric with no price of its own sells at the ordinary Price 2, and says so', (tier) => {
    expect(quote(tier, 430000)).toMatchObject({ unit_price_sen: 430000, drift: false, sofa_price_tier: 'PRICE_2' });
    expect(quote(tier, 380000, 'PRICE_1', [COMBO])).toMatchObject({ unit_price_sen: 380000, drift: false, sofa_price_tier: 'PRICE_2', sofaComboIds: ['set'] });
  });

  it('a Price 1 fabric with a price of its own sells at it, and says so', () => {
    const cheaper = { ...PRICES, base: { ...ORDINARY, 'L(RHF)': 150000 } };
    expect(quote('PRICE_1', 390000, 'PRICE_1', [], cheaper)).toMatchObject({ unit_price_sen: 390000, drift: false, sofa_price_tier: 'PRICE_1' });
    expect(quote('PRICE_2', 430000, 'PRICE_1', [], cheaper)).toMatchObject({ unit_price_sen: 430000, drift: false, sofa_price_tier: 'PRICE_2' });
  });

  it('a company that does not price by fabric sells at Price 1, keeps its combos to their own tier, and says nothing', () => {
    const { tierPrices: _none, ...houzs } = COMBO;
    expect(quote(null, 430000, 'PRICE_1', [houzs])).toMatchObject({ unit_price_sen: 430000, sofa_price_tier: null, sofaComboIds: [] });
    expect(quote(null, 380000, 'PRICE_1', [{ ...houzs, tier: 'PRICE_1' }])).toMatchObject({ unit_price_sen: 380000, sofa_price_tier: null });
  });

  it('the fabric add-on goes on top of the tier\'s price', () => {
    expect(quote('PRICE_4', 0, 'PRICE_2').unit_price_sen).toBe(919000);
  });
});
