import { describe, expect, it } from 'vitest';
import * as backendBuild from '../src/scm/shared/sofa-build';
import * as backendCombos from '../src/scm/shared/sofa-combo-pricing';
import * as vendorBuild from '../../shared/src/vendor/shared/sofa-build';
import * as vendorCombos from '../../shared/src/vendor/shared/sofa-combo-pricing';
import type { Cell, SofaModulePriceBook } from '../src/scm/shared/sofa-build';
import type { SofaComboRow, SofaPriceTier } from '../src/scm/shared/sofa-combo-pricing';

const RM = (n: number): number => Math.round(n * 100);

const twoL: Cell[] = [
  { id: 'a', moduleId: '2A(LHF)', x: 0, y: 0, rot: 0 },
  { id: 'b', moduleId: 'L(RHF)', x: 158, y: 0, rot: 0 },
];
const twoLFlipped: Cell[] = [
  { id: 'a', moduleId: 'L(LHF)', x: 0, y: 0, rot: 0 },
  { id: 'b', moduleId: '2A(RHF)', x: 95, y: 0, rot: 0 },
];
const long: Cell[] = [
  { id: 'a', moduleId: '1A(LHF)', x: 0, y: 0, rot: 0 },
  { id: 'b', moduleId: '2NA', x: 95, y: 0, rot: 0 },
  { id: 'c', moduleId: 'L(RHF)', x: 237, y: 0, rot: 0 },
];
const twoLPlusOne: Cell[] = [
  { id: 'a', moduleId: '2A(LHF)', x: 0, y: 0, rot: 0 },
  { id: 'b', moduleId: '1NA', x: 158, y: 0, rot: 0 },
  { id: 'c', moduleId: 'L(RHF)', x: 233, y: 0, rot: 0 },
];

const BASE = {
  '1A(LHF)': RM(1500), '1NA': RM(1200), '2NA': RM(1700),
  '2A(LHF)': RM(2400), '2A(RHF)': RM(2400), 'L(LHF)': RM(1900), 'L(RHF)': RM(1900),
};
const onlyPrice1: SofaModulePriceBook = { base: BASE, tiers: {} };
const withLeather: SofaModulePriceBook = {
  base: BASE,
  tiers: {
    PRICE_4: {
      '1A(LHF)': RM(3000), '1NA': RM(2600), '2NA': RM(3500),
      '2A(LHF)': RM(5000), '2A(RHF)': RM(5000), 'L(LHF)': RM(4000), 'L(RHF)': RM(4000),
    },
  },
};

const combo = (over: Partial<SofaComboRow> = {}): SofaComboRow => ({
  id: 'cmb-2l',
  baseModel: 'ANNSA',
  modules: [['2A(LHF)', '2A(RHF)'], ['L(LHF)', 'L(RHF)']],
  tier: 'PRICE_1',
  customerId: null,
  pricesByHeight: { '24': RM(3800) },
  label: null,
  effectiveFrom: '2026-01-01',
  deletedAt: null,
  ...over,
});

describe.each([
  { copy: 'backend', build: backendBuild, comboRules: backendCombos },
  { copy: 'shared', build: vendorBuild, comboRules: vendorCombos },
])('sofa price by fabric tier: $copy copy', ({ build, comboRules }) => {
  const { computeSofaSellingAtTier, computeSofaSellingResult, sofaFabricTierChange, sofaModulePriceBookFromSkus, sofaModulePricesAtTier, sofaSoldTier } = build;
  const { SOFA_PRICE_TIERS, comboAtPwpPrices, combosAtTier, sofaTierWalk } = comboRules;
  const priceOf = (cells: Cell[], book: SofaModulePriceBook, tier: SofaPriceTier, combos: SofaComboRow[] = []) =>
    computeSofaSellingAtTier(cells, '24', book, combos, tier);
  /** The book for a Model whose modules are priced at these tiers, from its SKUs. */
  const bookOf = (at: Partial<Record<SofaPriceTier, Record<string, number>>>): SofaModulePriceBook => sofaModulePriceBookFromSkus(
    Object.keys(BASE).map((code) => ({
      code: `ANNSA-${code}`,
      sellPriceSen: null,
      seatHeightPrices: SOFA_PRICE_TIERS.flatMap((tier) => (at[tier]?.[code] == null ? [] : [{ height: '24', tier, sellingPriceSen: at[tier]![code]! }])),
    })), 'ANNSA', '24');
  const LEATHER = withLeather.tiers.PRICE_4!;

  describe('sofaTierWalk', () => {
    it('goes from the fabric\'s own tier down to Price 1, never up', () => {
      expect(sofaTierWalk('PRICE_4')).toEqual(['PRICE_4', 'PRICE_3', 'PRICE_2', 'PRICE_1']);
      expect(sofaTierWalk('PRICE_2')).toEqual(['PRICE_2', 'PRICE_1']);
      expect(sofaTierWalk('PRICE_1')).toEqual(['PRICE_1']);
    });
  });

  describe('sofaModulePriceBookFromSkus', () => {
    const rows = [
      {
        code: 'ANNSA-2A(LHF)',
        sellPriceSen: null,
        seatHeightPrices: [
          { height: '24', tier: 'PRICE_1' as const, priceSen: RM(900), sellingPriceSen: RM(2400) },
          { height: '24', tier: 'PRICE_3' as const, sellingPriceSen: RM(3600) },
          { height: '28', tier: 'PRICE_4' as const, sellingPriceSen: RM(9999) },
        ],
      },
      {
        code: 'ANNSA-L(RHF)',
        sellPriceSen: RM(1900),
        seatHeightPrices: [{ height: '24', tier: 'PRICE_4' as const, priceSen: RM(1100) }],
      },
    ];

    it('keeps Price 1 as today and each dearer tier only where the module is priced', () => {
      const book = sofaModulePriceBookFromSkus(rows, 'Annsa', '24');
      expect(book.base).toEqual({ '2A(LHF)': RM(2400), 'L(RHF)': RM(1900) });
      expect(book.tiers).toEqual({ PRICE_3: { '2A(LHF)': RM(3600) } });
    });

    it('never takes a cost, another seat size, or a cleared price for a tier', () => {
      const book = sofaModulePriceBookFromSkus([{
        code: 'ANNSA-1NA',
        sellPriceSen: RM(1200),
        seatHeightPrices: [
          { height: '24', tier: 'PRICE_2', priceSen: RM(500) },
          { height: '28', tier: 'PRICE_3', sellingPriceSen: RM(2000) },
          { height: '24', tier: 'PRICE_4', sellingPriceSen: 0 },
        ],
      }], 'Annsa', '24');
      expect(book).toEqual({ base: { '1NA': RM(1200) }, tiers: {} });
    });

    it('fills a tier\'s gaps from the nearest cheaper tier', () => {
      const book = sofaModulePriceBookFromSkus(rows, 'Annsa', '24');
      expect(sofaModulePricesAtTier(book, 'PRICE_4')).toEqual({ '2A(LHF)': RM(3600), 'L(RHF)': RM(1900) });
      expect(sofaModulePricesAtTier(book, 'PRICE_2')).toEqual(book.base);
    });
  });

  describe('until a dearer price is entered, every fabric sells at Price 1', () => {
    it.each(SOFA_PRICE_TIERS)('%s', (tier) => {
      for (const cells of [twoL, twoLFlipped, long, twoLPlusOne]) {
        for (const combos of [[], [combo()]]) {
          const at = priceOf(cells, onlyPrice1, tier, combos);
          expect(at).toEqual(computeSofaSellingResult(cells, '24', BASE, combos));
          expect(at.priceTier).toBe('PRICE_1');
        }
      }
    });
  });

  // 2990 owner 2026-12-25: the usual prices moved from Price 1, where they were
  // first entered, to Price 2, which the ordinary fabrics are.
  describe('the usual prices sell the same kept at Price 2 as they did at Price 1', () => {
    const layouts = { twoL, twoLFlipped, long, twoLPlusOne };
    const tierPrices = { PRICE_4: { pricesByHeight: { '24': RM(8000) }, pwpPricesByHeight: { '24': RM(6990) } } };
    const pwpPricesByHeight = { '24': RM(2990) };
    const combos: Array<[string, Array<Partial<SofaComboRow>>]> = [
      ['no combo', []],
      ['a combo', [{ tierPrices: {} }]],
      ['a combo with a leather price', [{ tierPrices }]],
      ['two versions of a combo', [{ tierPrices: {} }, { id: 'newer', tierPrices: {}, effectiveFrom: '2026-02-01', pricesByHeight: { '24': RM(3600) } }]],
    ];
    for (const [what, rows] of combos) {
      for (const leather of [undefined, LEATHER]) {
        it.each(SOFA_PRICE_TIERS)(`with ${what}${leather ? ', leather modules priced' : ''}: %s`, (fabric) => {
          for (const voucher of [false, true]) {
            const keptAt = (tier: SofaPriceTier) => rows.map((r) => combo({ pwpPricesByHeight, ...r, tier })).map((r) => (voucher ? comboAtPwpPrices(r) : r));
            for (const cells of Object.values(layouts)) {
              const before = priceOf(cells, bookOf({ PRICE_1: BASE, PRICE_4: leather }), fabric, keptAt('PRICE_1'));
              const after = priceOf(cells, bookOf({ PRICE_2: BASE, PRICE_4: leather }), fabric, keptAt('PRICE_2'));
              const charged = ({ total, groups }: typeof after) => ({ total, groups: groups.map(({ priceTier: _, ...g }) => g) });
              expect(charged(after)).toEqual(charged(before));
              expect(after.total).toBeGreaterThan(0);
            }
          }
        });
      }
    }
  });

  describe('a blank Price 1 is Price 2\'s', () => {
    const at2 = combo({ tier: 'PRICE_2', tierPrices: {}, pricesByHeight: { '24': RM(3800), '28': RM(3900) }, pwpPricesByHeight: { '24': RM(2990) } });

    it('for each module, and each seat height of a combo', () => {
      const book = bookOf({ PRICE_1: { '2NA': RM(1000) }, PRICE_2: BASE });
      expect(priceOf(long, book, 'PRICE_1').total).toBe(RM(1500 + 1000 + 1900));
      expect(priceOf(long, book, 'PRICE_2').total).toBe(RM(1500 + 1700 + 1900));
      const cheaper = combo({ ...at2, tierPrices: { PRICE_1: { pricesByHeight: { '28': RM(3500), '30': null } } } });
      expect(combosAtTier([cheaper], 'PRICE_1')).toMatchObject([{ tier: 'PRICE_1', pricesByHeight: { '24': RM(3800), '28': RM(3500) } }]);
      expect(combosAtTier([cheaper], 'PRICE_2')).toEqual([cheaper]);
      expect(priceOf(twoL, book, 'PRICE_1', [cheaper]).total).toBe(RM(3800));
    });

    it('for a redeemed voucher too', () => {
      expect(priceOf(twoL, bookOf({ PRICE_2: BASE }), 'PRICE_1', [comboAtPwpPrices(at2)]).total).toBe(RM(2990));
    });

    it('but never a dearer tier\'s, and not where combos are not priced by fabric', () => {
      const leatherOnly = combo({ tier: 'PRICE_2', pricesByHeight: {}, tierPrices: { PRICE_4: { pricesByHeight: { '24': RM(8000) } } } });
      expect(priceOf(twoL, bookOf({ PRICE_2: BASE }), 'PRICE_1', [leatherOnly]).total).toBe(RM(2400 + 1900));
      expect(combosAtTier([combo({ tier: 'PRICE_2' })], 'PRICE_1')).toEqual([]);
    });

    it('and is what the sofa was sold at', () => {
      const soldAt = (book: SofaModulePriceBook, fabric: SofaPriceTier) => sofaSoldTier(fabric, (tier) => priceOf(long, book, tier));
      expect(SOFA_PRICE_TIERS.map((fabric) => soldAt(bookOf({ PRICE_2: BASE, PRICE_4: LEATHER }), fabric)))
        .toEqual(['PRICE_2', 'PRICE_2', 'PRICE_2', 'PRICE_4']);
      expect(soldAt(bookOf({ PRICE_1: { '2NA': RM(1000) }, PRICE_2: BASE }), 'PRICE_1')).toBe('PRICE_1');
    });
  });

  describe('modules', () => {
    it('sell at the fabric\'s tier', () => {
      expect(priceOf(long, withLeather, 'PRICE_4').total).toBe(RM(3000 + 3500 + 4000));
      expect(priceOf(long, withLeather, 'PRICE_4').priceTier).toBe('PRICE_4');
    });

    it('a cheaper fabric never pays the leather price', () => {
      for (const tier of ['PRICE_1', 'PRICE_2', 'PRICE_3'] as const) {
        expect(priceOf(long, withLeather, tier)).toMatchObject({ total: RM(1500 + 1700 + 1900), priceTier: 'PRICE_1' });
      }
    });

    it('one without a price at the tier is sold at its own nearest cheaper one', () => {
      const book: SofaModulePriceBook = { base: BASE, tiers: { PRICE_2: { '2NA': RM(2000) }, PRICE_3: { '1A(LHF)': RM(2100) } } };
      expect(priceOf(long, book, 'PRICE_4').total).toBe(RM(2100 + 2000 + 1900));
    });

    it('a flipped sofa costs the same as its twin when one hand is priced', () => {
      const oneHand: SofaModulePriceBook = {
        base: { '2A(LHF)': RM(2400), '2A(RHF)': RM(2400), 'L(LHF)': RM(1900), 'L(RHF)': RM(1900) },
        tiers: { PRICE_4: { '2A(LHF)': RM(5000), 'L(RHF)': RM(4000) } },
      };
      expect(priceOf(twoL, oneHand, 'PRICE_4').total).toBe(RM(9000));
      expect(priceOf(twoLFlipped, oneHand, 'PRICE_4').total).toBe(RM(9000));
    });

    it('one priced at a dearer tier only stays unpriced for a cheaper fabric', () => {
      const leatherOnly: SofaModulePriceBook = { base: {}, tiers: { PRICE_4: { '1NA': RM(2600) } } };
      const cells: Cell[] = [{ id: 'a', moduleId: '1NA', x: 0, y: 0, rot: 0 }];
      expect(priceOf(cells, leatherOnly, 'PRICE_1').total).toBe(0);
      expect(priceOf(cells, leatherOnly, 'PRICE_4').total).toBe(RM(2600));
    });
  });

  describe('combos', () => {
    const leatherCombo = combo({ tierPrices: { PRICE_4: { pricesByHeight: { '24': RM(8000) } } } });

    it('sell at the fabric\'s tier, under the same id', () => {
      const at = priceOf(twoL, withLeather, 'PRICE_4', [leatherCombo]);
      expect(at.total).toBe(RM(8000));
      expect(at.groups[0]).toMatchObject({ basis: 'combo', comboId: 'cmb-2l', priceTier: 'PRICE_4' });
      expect(priceOf(twoL, withLeather, 'PRICE_1', [leatherCombo]).total).toBe(RM(3800));
      expect(priceOf(twoL, withLeather, 'PRICE_3', [leatherCombo]).total).toBe(RM(3800));
    });

    it('a leather sofa is not sold at the ordinary fabric\'s combo price', () => {
      const at = priceOf(twoL, withLeather, 'PRICE_4', [combo()]);
      expect(at.groups[0]).toMatchObject({ basis: 'a_la_carte', finalPrice: RM(9000), priceTier: 'PRICE_4' });
    });

    it('nor when only one of its modules has a leather price', () => {
      const book: SofaModulePriceBook = { base: BASE, tiers: { PRICE_4: { '2A(LHF)': RM(5000) } } };
      expect(priceOf(twoL, book, 'PRICE_4', [combo()]).total).toBe(RM(5000 + 1900));
    });

    it('a combo priced for the tier applies before any module is', () => {
      const at = priceOf(twoL, onlyPrice1, 'PRICE_4', [leatherCombo]);
      expect(at).toMatchObject({ total: RM(8000), priceTier: 'PRICE_4' });
    });

    it('modules outside the combo are charged at the fabric\'s tier', () => {
      const at = priceOf(twoLPlusOne, withLeather, 'PRICE_4', [leatherCombo]);
      expect(at.groups[0]).toMatchObject({ comboPrice: RM(8000), comboExtrasALaCarte: RM(2600), finalPrice: RM(10600) });
    });

    it('a dearer module outside a cheaper combo still counts as the dearer tier', () => {
      const book: SofaModulePriceBook = { base: BASE, tiers: { PRICE_4: { '1NA': RM(2600) } } };
      const at = priceOf(twoLPlusOne, book, 'PRICE_4', [combo()]);
      expect(at).toMatchObject({ total: RM(3800 + 2600), priceTier: 'PRICE_4' });
    });

    it('a seat size with no price at the tier falls back like any other', () => {
      const other = combo({ tierPrices: { PRICE_4: { pricesByHeight: { '28': RM(8000), '24': null } } } });
      expect(priceOf(twoL, onlyPrice1, 'PRICE_4', [other]).total).toBe(RM(3800));
    });

    it('combosAtTier gives each tier its own prices and leaves out the rest', () => {
      expect(combosAtTier([leatherCombo], 'PRICE_4')[0]).toMatchObject({ id: 'cmb-2l', tier: 'PRICE_4', pricesByHeight: { '24': RM(8000) } });
      expect(combosAtTier([leatherCombo], 'PRICE_2')).toEqual([]);
      expect(combosAtTier([leatherCombo], 'PRICE_1')).toEqual([leatherCombo]);
    });
  });

  describe('a redeemed PWP voucher', () => {
    const row = combo({
      pwpPricesByHeight: { '24': RM(2990) },
      tierPrices: {
        PRICE_3: { pricesByHeight: { '24': RM(6000) }, pwpPricesByHeight: { '24': RM(5200) } },
        PRICE_4: { pricesByHeight: { '24': RM(8000) } },
      },
    });

    it('charges each tier\'s own PWP price, and the normal price where none is set', () => {
      const redeemed = [comboAtPwpPrices(row)];
      expect(priceOf(twoL, onlyPrice1, 'PRICE_1', redeemed).total).toBe(RM(2990));
      expect(priceOf(twoL, onlyPrice1, 'PRICE_2', redeemed).total).toBe(RM(2990));
      expect(priceOf(twoL, onlyPrice1, 'PRICE_3', redeemed).total).toBe(RM(5200));
      expect(priceOf(twoL, onlyPrice1, 'PRICE_4', redeemed).total).toBe(RM(8000));
    });

    it('leaves a combo with no tier prices as it was', () => {
      expect(comboAtPwpPrices(combo({ pwpPricesByHeight: { '24': RM(2990) } })))
        .toEqual(combo({ pricesByHeight: { '24': RM(2990) }, pwpPricesByHeight: { '24': RM(2990) } }));
    });
  });

  describe('sofaFabricTierChange — a new fabric on a sofa already ordered', () => {
    const change = (soldAt: SofaPriceTier, from: SofaPriceTier, to: SofaPriceTier, book = bookOf({ PRICE_2: BASE, PRICE_4: LEATHER })) =>
      sofaFabricTierChange({ soldAt, from, to, priceAt: (tier) => priceOf(long, book, tier) });
    const ordinarySen = RM(1500 + 1700 + 1900);
    const leatherSen = RM(3000 + 3500 + 4000);

    it('ordinary to leather adds the difference, and back takes it off', () => {
      expect(change('PRICE_2', 'PRICE_2', 'PRICE_4')).toEqual({ deltaSen: leatherSen - ordinarySen, soldAt: 'PRICE_4' });
      expect(change('PRICE_4', 'PRICE_4', 'PRICE_2')).toEqual({ deltaSen: ordinarySen - leatherSen, soldAt: 'PRICE_2' });
    });

    it('another fabric of the same tier changes nothing', () => {
      expect(change('PRICE_4', 'PRICE_4', 'PRICE_4')).toEqual({ deltaSen: 0, soldAt: 'PRICE_4' });
    });

    it('leather sold before leather prices existed gives nothing back', () => {
      expect(change('PRICE_2', 'PRICE_4', 'PRICE_2')).toEqual({ deltaSen: 0, soldAt: 'PRICE_2' });
    });

    it('nor does a Price 1 fabric sold before Price 1 had prices', () => {
      const cheaperNow = bookOf({ PRICE_1: { '2NA': RM(1000) }, PRICE_2: BASE });
      expect(change('PRICE_2', 'PRICE_4', 'PRICE_1').soldAt).toBe('PRICE_2');
      expect(change('PRICE_2', 'PRICE_1', 'PRICE_2', cheaperNow)).toEqual({ deltaSen: 0, soldAt: 'PRICE_2' });
    });
  });
});
