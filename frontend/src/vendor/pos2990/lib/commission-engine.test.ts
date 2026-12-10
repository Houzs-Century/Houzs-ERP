import { describe, expect, it, vi } from 'vitest';
import { firingFlags, unitKpiExcludedCenti, unitKpiCenti, type ItemKpiFlag } from '@2990s/shared/hr-commission';
import { buildKpiUnits } from './commission-kpi-units';
import { makeUnitContext, toLine } from './commission-engine';

// apiClient builds a Supabase client on import, which needs env; toLine needs none of it.
vi.mock('./apiClient', () => ({ authedFetch: vi.fn(), bearerToken: vi.fn() }));

/* 2990-0075: 2990-SO-2612-020 as Houzs returns it (7 Dec 2026) — a Kabbin
   build split into two module lines, add-ons stored as plain codes. */
const specials = ['Latex Seat', 'Sofa Full Fabric'];
const variants = {
  buildKey: 'build-1', fabricId: 'HG1313', specials,
  specialChoices: { 'Latex Seat': [], 'Sofa Full Fabric': [] },
};
const SO_2612_020 = [
  { item_code: 'KABBIN-2A(LHF)', item_group: 'sofa', qty: 1, total_sen: 374000, variants },
  { item_code: 'KABBIN-L(RHF)', item_group: 'sofa', qty: 1, total_sen: 0, variants },
  { item_code: 'SVC-DELIVERY', item_group: 'service', qty: 1, total_sen: 25000, variants: {} },
];
const addon = (code: string, sellingPriceSen: number) => ({
  id: code, code, label: code, soDescription: code, categories: ['SOFA'], sellingPriceSen,
  costPriceSen: 0, optionGroups: [], compartmentPrices: [], active: true, sortOrder: 0,
});
const ctx = (addons: ReturnType<typeof addon>[] | null) => makeUnitContext({
  catalog: [], fabrics: [], addonConfig: null, modelOverrides: [], compartmentOverrides: [],
  specialAddons: addons,
});
const latexRule: ItemKpiFlag = { flagType: 'special', ref: 'Latex Seat', bonusCenti: 5000 };

describe('toLine special codes', () => {
  it('reads plain-string codes, as the handover writes them', () => {
    expect(toLine(SO_2612_020[0]!).specialCodes).toEqual(specials);
  });

  it('still reads the { code } shape', () => {
    expect(toLine({ ...SO_2612_020[0]!, variants: { specials: [{ code: 'Latex Seat' }] } }).specialCodes)
      .toEqual(['Latex Seat']);
  });
});

describe('2990-SO-2612-020 with a Latex Seat rule', () => {
  const units = (addons: ReturnType<typeof addon>[] | null) =>
    buildKpiUnits(SO_2612_020.map(toLine), ctx(addons)).units;
  const prices = [addon('Latex Seat', 50000), addon('Sofa Full Fabric', 25000)];

  it('is one unit and the rule fires on it', () => {
    const u = units(prices);
    expect(u).toHaveLength(1);
    expect(firingFlags(u[0]!, [latexRule])).toHaveLength(1);
    expect(unitKpiCenti(u[0]!, [latexRule])).toBe(5000);
  });

  it('takes off the Latex Seat price only, not Sofa Full Fabric', () => {
    expect(unitKpiExcludedCenti(units(prices)[0]!, [latexRule])).toBe(50000);
  });

  it('takes off nothing when the rule counts as revenue', () => {
    expect(unitKpiExcludedCenti(units(prices)[0]!, [{ ...latexRule, countsAsRevenue: true }])).toBe(0);
  });
});
