import { describe, expect, it } from 'vitest';
import type { SofaPriceTier } from '../shared';
import { recomputeFromSnapshot, type MfgItemForRecompute, type ProductRowLite } from './mfg-pricing-recompute';

const ANNSA: ProductRowLite = {
  code: 'ANNSA-2A(LHF)', category: 'SOFA', base_price_sen: null, price1_sen: null, cost_price_sen: null,
  seat_height_prices: null, base_model: 'Annsa', model_id: 'annsa', sell_price_sen: null,
};
const PRICES = {
  base: { '2A(LHF)': 240000, 'L(RHF)': 190000 },
  tiers: { PRICE_4: { '2A(LHF)': 500000, 'L(RHF)': 400000 } },
};
const ADDON = { sofaTier2Delta: 190, sofaTier3Delta: 290, bedframeTier2Delta: 0, bedframeTier3Delta: 0 };

const quote = (tier: SofaPriceTier, tabletSen: number, addonLevel: 'PRICE_1' | 'PRICE_2' = 'PRICE_1') => recomputeFromSnapshot(
  {
    itemCode: 'ANNSA-2A(LHF)', itemGroup: 'sofa', qty: 1, unitPriceSen: tabletSen,
    variants: { depth: '24', cells: [
      { id: 'a', moduleId: '2A(LHF)', x: 0, y: 0, rot: 0 }, { id: 'b', moduleId: 'L(RHF)', x: 158, y: 0, rot: 0 },
    ] } as MfgItemForRecompute['variants'],
  },
  ANNSA, null, null, [], { prices: PRICES, tier }, { sofaTier: addonLevel, bedframeTier: null }, ADDON,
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

  it('a fabric whose tier has no price sells at Price 1, and says so', () => {
    expect(quote('PRICE_2', 430000)).toMatchObject({ unit_price_sen: 430000, drift: false, sofa_price_tier: 'PRICE_1' });
  });

  it('the fabric add-on goes on top of the tier\'s price', () => {
    expect(quote('PRICE_4', 0, 'PRICE_2').unit_price_sen).toBe(919000);
  });
});
