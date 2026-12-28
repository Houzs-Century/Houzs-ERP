import { describe, expect, it } from 'vitest';
import * as backendBuild from '../src/scm/shared/sofa-build';
import * as backendCombos from '../src/scm/shared/sofa-combo-pricing';
import * as vendorBuild from '../../shared/src/vendor/shared/sofa-build';
import * as vendorCombos from '../../shared/src/vendor/shared/sofa-combo-pricing';
import type { Cell, SofaModulePriceBook } from '../src/scm/shared/sofa-build';
import type { SofaComboRow, SofaPriceTier } from '../src/scm/shared/sofa-combo-pricing';

const RM = (n: number): number => Math.round(n * 100);

const WIDTH: Record<string, number> = { '1A(LHF)': 95, '1A(RHF)': 95, '1NA': 75, '2NA': 142, '2A(LHF)': 158, '2A(RHF)': 158, 'L(LHF)': 95, 'L(RHF)': 95 };
const row = (...codes: string[]): Cell[] => {
  let x = 0;
  return codes.map((moduleId, i) => {
    const cell: Cell = { id: `${i}`, moduleId, x, y: 0, rot: 0 };
    x += WIDTH[moduleId]!;
    return cell;
  });
};
const twoL = row('2A(LHF)', 'L(RHF)');
const twoLFlipped = row('L(LHF)', '2A(RHF)');
const long = row('1A(LHF)', '2NA', 'L(RHF)');

type Prices = Record<string, number>;
type PerLevel = Partial<Record<SofaPriceTier, Prices>>;
const USUAL: Prices = { '1A(LHF)': 1500, '1NA': 1200, '2NA': 1700, '2A(LHF)': 2400, '2A(RHF)': 2400, 'L(LHF)': 1900, 'L(RHF)': 1900 };
const LEATHER: Prices = { '1A(LHF)': 3000, '1NA': 2600, '2NA': 3500, '2A(LHF)': 5000, '2A(RHF)': 5000, 'L(LHF)': 4000, 'L(RHF)': 4000 };

let made = 0;
const combo = (slots: string[], at: Partial<Record<SofaPriceTier, number>>, over: Partial<SofaComboRow> = {}): SofaComboRow => ({
  id: `cmb-${slots.join('+')}-${++made}`,
  baseModel: 'ANNSA',
  modules: slots.map((s) => (['1A', '2A', 'L'].includes(s) ? [`${s}(LHF)`, `${s}(RHF)`] : [s])),
  tier: 'PRICE_2',
  customerId: null,
  pricesByHeight: { '24': at.PRICE_2 == null ? null : RM(at.PRICE_2) },
  tierPrices: Object.fromEntries(Object.entries(at).filter(([t]) => t !== 'PRICE_2').map(([t, rm]) => [t, { pricesByHeight: { '24': RM(rm) } }])),
  label: null,
  effectiveFrom: '2026-01-01',
  deletedAt: null,
  ...over,
});

describe.each([
  { copy: 'backend', build: backendBuild, comboRules: backendCombos },
  { copy: 'shared', build: vendorBuild, comboRules: vendorCombos },
])('sofa price by fabric level: $copy copy', ({ build, comboRules }) => {
  const { computeSofaSellingAtTier, computeSofaSellingResult, fabricTierChange, sofaModulePriceBookFromSkus, sofaModulePricesAtTier } = build;
  const { SOFA_PRICE_TIERS, bedframePriceAt, comboAtPwpPrices, combosAtTier } = comboRules;
  const bookOf = (at: PerLevel): SofaModulePriceBook => sofaModulePriceBookFromSkus(
    [...new Set(Object.values(at).flatMap((prices) => Object.keys(prices)))].map((code) => ({
      code: `ANNSA-${code}`,
      sellPriceSen: null,
      seatHeightPrices: SOFA_PRICE_TIERS.flatMap((tier) => (at[tier]?.[code] == null ? [] : [{ height: '24', tier, sellingPriceSen: RM(at[tier]![code]!) }])),
    })), 'ANNSA', '24');

  const priceOf = (cells: Cell[], book: SofaModulePriceBook, tier: SofaPriceTier | null, combos: SofaComboRow[] = []) =>
    computeSofaSellingAtTier(cells, '24', book, combos, tier);
  const codesOf = (cells: Cell[], ids: string[]) => cells.filter((c) => ids.includes(c.id!)).map((c) => c.moduleId);

  describe('the levels', () => {
    it('run Price 1-6 as half leather, half thick, full leather, full thick', () => {
      expect(SOFA_PRICE_TIERS).toEqual(['PRICE_1', 'PRICE_2', 'PRICE_3', 'PRICE_HTL', 'PRICE_4', 'PRICE_FTL']);
    });
  });

  describe('sofaModulePriceBookFromSkus', () => {
    const rows = [
      {
        code: 'ANNSA-2A(LHF)',
        sellPriceSen: null,
        seatHeightPrices: [
          { height: '24', tier: 'PRICE_1' as const, priceSen: RM(900), sellingPriceSen: RM(2400) },
          { height: '24', tier: 'PRICE_FTL' as const, sellingPriceSen: RM(3600) },
          { height: '28', tier: 'PRICE_4' as const, sellingPriceSen: RM(9999) },
        ],
      },
      {
        code: 'ANNSA-L(RHF)',
        sellPriceSen: RM(1900),
        seatHeightPrices: [{ height: '24', tier: 'PRICE_4' as const, priceSen: RM(1100) }, { height: '24', tier: 'PRICE_3' as const, sellingPriceSen: 0 }],
      },
      { code: 'ANNSA-1NA', sellPriceSen: null, seatHeightPrices: [{ height: '24', sellingPriceSen: RM(1200) }] },
    ];

    it('keeps each level apart, and never takes a cost, a cleared price or another seat size', () => {
      const book = sofaModulePriceBookFromSkus(rows, 'Annsa', '24');
      expect(book.tiers).toEqual({ PRICE_1: { '2A(LHF)': RM(2400) }, PRICE_2: { '1NA': RM(1200) }, PRICE_FTL: { '2A(LHF)': RM(3600) } });
      expect(sofaModulePricesAtTier(book, 'PRICE_FTL')).toEqual({ '2A(LHF)': RM(3600) });
      expect(sofaModulePricesAtTier(book, 'PRICE_4')).toEqual({});
    });

    it('keeps one price for where sofas are not priced by fabric', () => {
      const book = sofaModulePriceBookFromSkus(rows, 'Annsa', '24');
      expect(book.base).toEqual({ '2A(LHF)': RM(2400), 'L(RHF)': RM(1900), '1NA': RM(1200) });
      expect(sofaModulePricesAtTier(book, null)).toBe(book.base);
    });
  });

  describe('a price nobody has set is not a price', () => {
    const book = bookOf({ PRICE_2: USUAL, PRICE_4: { ...LEATHER, '2NA': 0 } });

    it.each(SOFA_PRICE_TIERS)('%s sells only what it is priced for', (tier) => {
      const at = priceOf(long, book, tier);
      const sold = tier === 'PRICE_2' ? [] : tier === 'PRICE_4' ? ['2NA'] : ['1A(LHF)', '2NA', 'L(RHF)'];
      expect(codesOf(long, at.unpricedCellIds)).toEqual(sold);
      if (tier === 'PRICE_2') expect(at.total).toBe(RM(1500 + 1700 + 1900));
    });

    it('not another level\'s, dearer or cheaper, for modules and combos alike', () => {
      const both = combo(['2A', 'L'], { PRICE_2: 3800, PRICE_4: 8000 });
      for (const tier of ['PRICE_1', 'PRICE_3', 'PRICE_HTL', 'PRICE_FTL'] as const) {
        const at = priceOf(twoL, book, tier, [both]);
        expect(at.unpricedCellIds).toHaveLength(2);
        expect(at.total).toBe(0);
      }
      expect(priceOf(twoL, book, 'PRICE_2', [both])).toMatchObject({ total: RM(3800), unpricedCellIds: [] });
      expect(priceOf(twoL, book, 'PRICE_4', [both])).toMatchObject({ total: RM(8000), unpricedCellIds: [] });
    });

    it('a flipped sofa costs the same as its twin when one hand is priced', () => {
      const oneHand = bookOf({ PRICE_4: { '2A(LHF)': 5000, 'L(RHF)': 4000 } });
      for (const cells of [twoL, twoLFlipped]) expect(priceOf(cells, oneHand, 'PRICE_4')).toMatchObject({ total: RM(9000), unpricedCellIds: [] });
    });
  });

  describe('a module sold only in a set: 2376, whose 2A has no price of its own', () => {
    const book = bookOf({ PRICE_2: { '1A(LHF)': 1390, 'L(RHF)': 1790 }, PRICE_3: { '1A(LHF)': 1590 }, PRICE_4: { '1A(LHF)': 2290 } });
    const oneTwo = combo(['1A', '2A'], { PRICE_2: 3390, PRICE_3: 4190, PRICE_HTL: 4690, PRICE_4: 5990, PRICE_FTL: 6890 });
    const set = row('1A(LHF)', '2A(RHF)');

    it.each([['PRICE_2', 3390], ['PRICE_3', 4190], ['PRICE_HTL', 4690], ['PRICE_4', 5990], ['PRICE_FTL', 6890]] as const)(
      'the set at %s is RM %i', (tier, rm) => {
        expect(priceOf(set, book, tier, [oneTwo])).toMatchObject({ total: RM(rm), unpricedCellIds: [] });
      });

    it('cannot be sold before the layout is that set', () => {
      expect(codesOf(twoL, priceOf(twoL, book, 'PRICE_2', [oneTwo]).unpricedCellIds)).toEqual(['2A(LHF)']);
      expect(priceOf(row('2A(LHF)'), book, 'PRICE_2', [oneTwo]).unpricedCellIds).toEqual(['0']);
    });

    it('nor at a level the set is not priced at', () => {
      const onlyHalf = combo(['1A', '2A'], { PRICE_3: 4190 });
      expect(priceOf(set, book, 'PRICE_HTL', [onlyHalf]).unpricedCellIds).toHaveLength(2);
      expect(codesOf(set, priceOf(set, book, 'PRICE_2', [onlyHalf]).unpricedCellIds)).toEqual(['2A(RHF)']);
    });

    it('one more module needs a price of its own', () => {
      const plusL = row('1A(LHF)', '2A(RHF)', 'L(RHF)');
      expect(priceOf(plusL, book, 'PRICE_2', [oneTwo])).toMatchObject({ total: RM(3390 + 1790), unpricedCellIds: [] });
      const at = priceOf(plusL, book, 'PRICE_4', [oneTwo]);
      expect(codesOf(plusL, at.unpricedCellIds)).toEqual(['L(RHF)']);
    });
  });

  describe('two sets in one sofa', () => {
    const book = bookOf({ PRICE_2: { '1A(LHF)': 1390, '1A(RHF)': 1390, '2NA': 1500, 'L(LHF)': 1790, 'L(RHF)': 1790 } });
    const oneTwo = combo(['1A', '2A'], { PRICE_2: 3390 });
    const twoAndL = combo(['2A', 'L'], { PRICE_2: 3600 });

    it('cover what one leaves with no price', () => {
      const four = row('1A(LHF)', '2A(RHF)', '2A(LHF)', 'L(RHF)');
      const at = priceOf(four, book, 'PRICE_2', [oneTwo, twoAndL]);
      expect(at).toMatchObject({ total: RM(3390 + 3600), unpricedCellIds: [] });
      expect(at.groups[0]).toMatchObject({ basis: 'combo', comboPrice: RM(3390 + 3600), comboExtrasALaCarte: 0 });
      expect([...at.groups[0]!.comboIds].sort()).toEqual([oneTwo.id, twoAndL.id].sort());
      expect(at.groups[0]!.comboMatchedCellIds).toEqual(['0', '1', '2', '3']);
    });

    it('whichever way round makes everything sellable', () => {
      const newer = { ...twoAndL, effectiveFrom: '2026-02-01' };
      const three = row('1A(LHF)', '2A(RHF)', 'L(RHF)');
      expect(priceOf(three, book, 'PRICE_2', [oneTwo, newer])).toMatchObject({ total: RM(3600 + 1390), unpricedCellIds: [] });
      const noOneSeater = bookOf({ PRICE_2: { 'L(RHF)': 1790 } });
      expect(priceOf(three, noOneSeater, 'PRICE_2', [oneTwo, newer])).toMatchObject({ total: RM(3390 + 1790), unpricedCellIds: [] });
    });

    it('even when only one of two like modules fits the other set', () => {
      const none = bookOf({ PRICE_2: { '1NA': 990 } });
      const leftOnly = { ...combo(['1A', 'L'], { PRICE_2: 3100 }), modules: [['1A(LHF)'], ['L(LHF)', 'L(RHF)']] };
      const four = row('1A(LHF)', '2A(RHF)', '1A(RHF)', 'L(RHF)');
      expect(priceOf(four, none, 'PRICE_2', [oneTwo, leftOnly])).toMatchObject({ total: RM(3390 + 3100), unpricedCellIds: [] });
    });

    it('and a big sofa that cannot be sold is told so at once', () => {
      const none = bookOf({ PRICE_2: { '1NA': 990 } });
      const sets = ['1A', '2A', 'L', '2NA'].flatMap((a) => ['1A', '2A', 'L', '2NA'].map((b) => combo([a, b], { PRICE_2: 3000 })));
      const cells = row('1A(LHF)', ...Array.from({ length: 11 }, (_, i) => (i % 3 ? '2NA' : '2A(LHF)')), 'L(RHF)');
      const started = performance.now();
      expect(priceOf([...cells, ...row('1NA')], none, 'PRICE_2', sets).unpricedCellIds.length).toBeGreaterThan(0);
      expect(performance.now() - started).toBeLessThan(1500);
    });

    it('but never change what a sofa costs that could already be sold', () => {
      const priced = bookOf({ PRICE_2: { ...USUAL, '1A(RHF)': 1500 } });
      const four = row('1A(LHF)', '2A(RHF)', '2A(LHF)', 'L(RHF)');
      const at = priceOf(four, priced, 'PRICE_2', [oneTwo, twoAndL]);
      expect(at.groups[0]!.comboIds).toHaveLength(1);
      const usual = at.groups[0]!.comboIds[0] === oneTwo.id ? 3390 + 2400 + 1900 : 3600 + 1500 + 2400;
      expect(at.total).toBe(RM(usual));
    });

    it('and no two sets count the same accessory', () => {
      const cushion = { id: 'c1', modelId: 'cushion', cellId: '1', priceSen: RM(90) };
      const withPiece = { ...oneTwo, accessories: [{ modelId: 'cushion', qty: 1 }] };
      const pairs = row('1A(LHF)', '2A(RHF)', '2A(LHF)', '1A(RHF)');
      const at = (pieces: typeof cushion[]) => computeSofaSellingAtTier(pairs, '24', book, [withPiece], 'PRICE_2', pieces);
      expect(at([cushion]).unpricedCellIds).toHaveLength(1);
      expect(at([cushion, { ...cushion, id: 'c2', cellId: '2' }])).toMatchObject({ total: RM(3390 * 2), unpricedCellIds: [] });
    });
  });

  describe('combosAtTier', () => {
    const both = combo(['2A', 'L'], { PRICE_2: 3800, PRICE_4: 8000 });

    it('gives each level its own prices and leaves out the rest', () => {
      expect(combosAtTier([both], 'PRICE_4')).toMatchObject([{ id: both.id, tier: 'PRICE_4', pricesByHeight: { '24': RM(8000) } }]);
      expect(combosAtTier([both], 'PRICE_2')).toEqual([both]);
      expect(combosAtTier([both], 'PRICE_1')).toEqual([]);
      expect(combosAtTier([both], 'PRICE_HTL')).toEqual([]);
    });
  });

  describe('where sofas are not priced by fabric', () => {
    const base = Object.fromEntries(Object.entries(USUAL).map(([code, rm]) => [code, RM(rm)]));

    it('each module has one price, and combos are those kept at Price 1 or at none', () => {
      const at1 = combo(['2A', 'L'], {}, { tier: 'PRICE_1', pricesByHeight: { '24': RM(3800) }, tierPrices: undefined });
      expect(computeSofaSellingResult(long, '24', base, [at1]).total).toBe(RM(1500 + 1700 + 1900));
      for (const tier of ['PRICE_1', null] as const) expect(computeSofaSellingResult(twoL, '24', base, [{ ...at1, tier }]).total).toBe(RM(3800));
      expect(computeSofaSellingResult(twoL, '24', base, [{ ...at1, tier: 'PRICE_2' }]).total).toBe(RM(2400 + 1900));
    });

    it('and no second set is looked for', () => {
      const pair = combo(['1A', '1A'], {}, { tier: 'PRICE_1', pricesByHeight: { '24': RM(2000) }, tierPrices: undefined });
      const at = computeSofaSellingResult(row('1A(LHF)', '1A(RHF)', '1A(LHF)', '1A(RHF)'), '24', {}, [pair]);
      expect(at.total).toBe(RM(2000));
    });
  });

  describe('a redeemed PWP voucher', () => {
    const book = bookOf({ PRICE_1: USUAL, PRICE_2: USUAL, PRICE_3: USUAL, PRICE_4: LEATHER });
    const redeemed = [comboAtPwpPrices({
      ...combo(['2A', 'L'], { PRICE_2: 3800 }),
      pwpPricesByHeight: { '24': RM(2990) },
      tierPrices: {
        PRICE_3: { pricesByHeight: { '24': RM(6000) }, pwpPricesByHeight: { '24': RM(5200) } },
        PRICE_4: { pricesByHeight: { '24': RM(8000) } },
      },
    })];

    it('charges each level\'s own PWP price, and its normal price where none is set', () => {
      expect(priceOf(twoL, book, 'PRICE_2', redeemed).total).toBe(RM(2990));
      expect(priceOf(twoL, book, 'PRICE_3', redeemed).total).toBe(RM(5200));
      expect(priceOf(twoL, book, 'PRICE_4', redeemed).total).toBe(RM(8000));
      expect(priceOf(twoL, book, 'PRICE_1', redeemed).total).toBe(RM(2400 + 1900));
    });
  });

  describe('a new fabric on a sofa already ordered', () => {
    const change = (soldAt: SofaPriceTier, from: SofaPriceTier, to: SofaPriceTier, at: PerLevel = { PRICE_2: USUAL, PRICE_4: LEATHER }) =>
      fabricTierChange({ soldAt, from, to, priceAt: (tier) => priceOf(long, bookOf(at), tier) });
    const usual = RM(1500 + 1700 + 1900);
    const leather = RM(3000 + 3500 + 4000);

    it('moves by the difference between the two levels', () => {
      expect(change('PRICE_2', 'PRICE_2', 'PRICE_4')).toEqual({ deltaSen: leather - usual, soldAt: 'PRICE_4' });
      expect(change('PRICE_4', 'PRICE_4', 'PRICE_2')).toEqual({ deltaSen: usual - leather, soldAt: 'PRICE_2' });
    });

    it('another fabric of the same level costs nothing, priced or not', () => {
      expect(change('PRICE_4', 'PRICE_4', 'PRICE_4', {})).toEqual({ deltaSen: 0, soldAt: 'PRICE_4' });
      expect(change('PRICE_2', 'PRICE_4', 'PRICE_4', { PRICE_2: USUAL })).toEqual({ deltaSen: 0, soldAt: 'PRICE_2' });
    });

    it('a level with no price cannot be changed to, nor worked out from', () => {
      expect(change('PRICE_2', 'PRICE_2', 'PRICE_HTL')).toEqual({ unpriced: { tier: 'PRICE_HTL', cellIds: ['0', '1', '2'] } });
      expect(change('PRICE_3', 'PRICE_3', 'PRICE_4')).toEqual({ unpriced: { tier: 'PRICE_3', cellIds: ['0', '1', '2'] } });
    });
  });

  describe('bedframePriceAt', () => {
    const bed = { sell_price_sen: RM(1690), pwp_price_sen: RM(1490), pos_tier_prices: { PRICE_4: { sellingPriceSen: RM(2990) }, PRICE_3: { sellingPriceSen: null, pwpPriceSen: RM(100) } } };

    it('is the product\'s own price at Price 2 and the level\'s own everywhere else', () => {
      expect(bedframePriceAt(bed, 'PRICE_2')).toEqual({ sellSen: RM(1690), pwpSen: RM(1490) });
      expect(bedframePriceAt(bed, 'PRICE_4')).toEqual({ sellSen: RM(2990), pwpSen: 0 });
      for (const tier of ['PRICE_1', 'PRICE_3', 'PRICE_HTL', 'PRICE_FTL'] as const) expect(bedframePriceAt(bed, tier).sellSen).toBe(0);
      expect(bedframePriceAt({ sell_price_sen: RM(1690) }, 'PRICE_4')).toEqual({ sellSen: 0, pwpSen: 0 });
    });
  });
});
