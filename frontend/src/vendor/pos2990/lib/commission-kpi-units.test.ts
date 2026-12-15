import { describe, expect, it, vi } from 'vitest';
import { unitKpiCenti, unitKpiExcludedCenti, type ItemKpiFlag } from '@2990s/shared/hr-commission';
import {
  addCarriedUnits, addOrderUnits, buildKpiUnits, flagsInForce, myrToCenti, negativeTallies, orderFigures,
  settleKpiTallies, type CommissionLine, type KpiTallies, type UnitContext,
} from './commission-kpi-units';

const line = (over: Partial<CommissionLine> = {}): CommissionLine => ({
  itemCode: 'ANNSA-3S',
  qty: 1,
  totalCenti: 300_000,
  specialSurchargeCenti: 0,
  itemGroup: 'sofa',
  buildKey: null,
  fabricId: null,
  specialCodes: [],
  specialChoices: {},
  compartmentCode: null,
  ...over,
});

const ctx = (over: Partial<UnitContext> = {}): UnitContext => ({
  categoryOf: () => 'SOFA',
  fabricAddonMyr: () => 125, // RM 125 — Loo's worked example
  ...over,
});

describe('myrToCenti', () => {
  /* 🔴 The one conversion in this module, isolated because it is a silent 100x
     payroll error if it is missed or applied twice. fabricTierAddon() returns
     WHOLE RINGGIT (every POS sell-time caller folds it into a whole-ringgit
     total); KpiUnit wants centi. */
  it('is the whole-ringgit to centi step, and nothing else', () => {
    expect(myrToCenti(125)).toBe(12_500);
    expect(myrToCenti(0)).toBe(0);
  });

  it('rounds a part-ringgit value rather than truncating it', () => {
    expect(myrToCenti(125.005)).toBe(12_501);
  });
});

describe('buildKpiUnits', () => {
  it('makes one unit per ordinary line', () => {
    const { units } = buildKpiUnits([line(), line({ itemCode: 'BLATT-1S' })], ctx());
    expect(units).toHaveLength(2);
    expect(units[0]!.lineTotalCenti).toBe(300_000);
  });

  it('does NOT merge two separate purchases of the same SKU on one order', () => {
    // Keying a non-build line on its item code would collapse these into one
    // unit and pay a single bonus for two sofas.
    const { units } = buildKpiUnits([line(), line()], ctx());
    expect(units).toHaveLength(2);
  });

  it('collapses a split sofa back into ONE unit', () => {
    /* Three module lines of one build. The bonus and the exclusion must each
       count once per built sofa — an N-module sofa paying N bonuses is the bug
       the server side fixed in PR #693. */
    const modules = ['ANNSA-1A(LHF)', 'ANNSA-CNR', 'ANNSA-1B(RHF)'].map((code, i) =>
      line({
        itemCode: code, buildKey: 'bk-1', fabricId: 'fab-D',
        totalCenti: [400_000, 200_000, 200_000][i]!,
        compartmentCode: ['1A(LHF)', 'CNR', '1B(RHF)'][i]!,
      }),
    );
    const { units } = buildKpiUnits(modules, ctx());
    expect(units).toHaveLength(1);
    const u = units[0]!;
    expect(u.itemCodes).toHaveLength(3);
    expect(u.lineTotalCenti).toBe(800_000);
    // RM 125 ONCE for the build, not three times.
    expect(u.fabricAddonUnitCenti).toBe(12_500);
  });

  it('passes every module compartment to the add-on resolver', () => {
    // The per-compartment override (migration 0184) takes the MAX across the
    // build's cells, so it needs all of them, not just the lead module's.
    const fabricAddonMyr = vi.fn(() => 125);
    buildKpiUnits(
      [
        line({ buildKey: 'bk-1', fabricId: 'fab-D', compartmentCode: '1A(LHF)' }),
        line({ buildKey: 'bk-1', fabricId: 'fab-D', compartmentCode: 'CNR' }),
      ],
      ctx({ fabricAddonMyr }),
    );
    expect(fabricAddonMyr).toHaveBeenCalledWith(
      expect.objectContaining({ compartments: ['1A(LHF)', 'CNR'] }),
    );
  });

  it('takes a build qty once instead of summing its modules', () => {
    const { units } = buildKpiUnits([
      line({ buildKey: 'bk-1', qty: 2 }),
      line({ buildKey: 'bk-1', qty: 2 }),
    ], ctx());
    expect(units[0]!.qty).toBe(2);
  });

  it('takes the special surcharge once per build, not once per module', () => {
    // It is charged on the BUILD and written onto each module line; summing
    // would multiply it by the module count.
    const { units } = buildKpiUnits([
      line({ buildKey: 'bk-1', specialSurchargeCenti: 8_000, specialCodes: ['SPC-1'] }),
      line({ buildKey: 'bk-1', specialSurchargeCenti: 8_000, specialCodes: ['SPC-1'] }),
    ], ctx());
    expect(units[0]!.specialSurchargeUnitCenti).toBe(8_000);
    expect(units[0]!.specialCodes).toEqual(['SPC-1']);
  });

  it('drops service lines entirely', () => {
    /* A service line is not in the goods buckets the percentage runs on, so
       excluding it would reduce goods that never held it. */
    const { units } = buildKpiUnits(
      [line(), line({ itemCode: 'SVC-DELIVERY', itemGroup: 'service' })],
      ctx(),
    );
    expect(units).toHaveLength(1);
    expect(units[0]!.itemCodes).toEqual(['ANNSA-3S']);
  });

  it('reports an unresolvable fabric add-on instead of calling it zero', () => {
    /* Zero means "no add-on charged". Unresolved means "we do not know", and on
       a payroll screen those must not look the same. */
    const { units, unresolvedFabric } = buildKpiUnits(
      [line({ fabricId: 'fab-D' })],
      ctx({ fabricAddonMyr: () => null }),
    );
    expect(unresolvedFabric).toEqual(['ANNSA-3S']);
    // Left un-excluded, which OVER-pays rather than under-pays — the safer
    // direction — but the caller is told.
    expect(units[0]!.fabricAddonUnitCenti).toBe(0);
  });

  it('never asks for an add-on on a line with no fabric', () => {
    const fabricAddonMyr = vi.fn(() => 125);
    buildKpiUnits([line({ fabricId: null })], ctx({ fabricAddonMyr }));
    expect(fabricAddonMyr).not.toHaveBeenCalled();
  });

  it('leaves the category null when the SKU is unknown, so no category rule fires', () => {
    const { units } = buildKpiUnits([line({ itemCode: 'MAT-001', itemGroup: 'mattress' })], ctx({ categoryOf: () => null }));
    expect(units[0]!.category).toBeNull();
    const flags: ItemKpiFlag[] = [{ flagType: 'category', ref: 'MATTRESS', bonusCenti: 3_000 }];
    expect(unitKpiCenti(units[0]!, flags)).toBe(0);
  });

  it('reads a sofa off the tablet as a sofa from its own line, so its fabric rule still pays', () => {
    /* The catalogue lists only the SKUs shown on the tablet; switching one off
       must not take back a fabric bonus its sofa already earned. */
    const { units } = buildKpiUnits([line({ fabricId: 'fab-D' })], ctx({ categoryOf: () => null }));
    expect(units[0]!.category).toBe('SOFA');
    const flags: ItemKpiFlag[] = [{ flagType: 'fabric', ref: 'fab-D', bonusCenti: 5_000 }];
    expect(unitKpiCenti(units[0]!, flags)).toBe(5_000);
  });
});

describe('a fabric rule pays on sofas only (owner 2026-12-15)', () => {
  const fabricD: ItemKpiFlag = { id: 'r-d', flagType: 'fabric', ref: 'fab-D', bonusCenti: 5_000 };
  const categories: Record<string, string> = { 'ANNSA-3S': 'SOFA', 'PILLOW-L': 'FABRIC_ACCESSORY', 'BF-1': 'BEDFRAME' };
  const byCatalogue = ctx({ categoryOf: (code) => categories[code] ?? null });

  it('pays a sofa and leaves out a pillow and a bed frame in the same fabric, free or not', () => {
    const { figures } = orderFigures(
      { docNo: '2990-SO-2611-002', salespersonId: 's1', goodsCenti: 462_500 },
      [
        line({ fabricId: 'fab-D' }),
        line({ itemCode: 'PILLOW-L', itemGroup: 'fabric_accessory', qty: 4, totalCenti: 0, fabricId: 'fab-D' }),
        line({ itemCode: 'BF-1', itemGroup: 'bedframe', totalCenti: 150_000, fabricId: 'fab-D' }),
      ],
      [fabricD],
      byCatalogue,
    );
    expect(figures.kpiUnits).toEqual({ 'r-d': 1 });
    expect(figures.excludedCenti).toBe(12_500); // the sofa's add-on only
  });

  it('a pillow whose SKU is off the tablet stays out too', () => {
    const { units } = buildKpiUnits(
      [line({ itemCode: 'PILLOW-OLD', itemGroup: 'fabric_accessory', fabricId: 'fab-D' })],
      ctx({ categoryOf: () => null }),
    );
    expect(units[0]!.category).toBeNull();
    expect(unitKpiCenti(units[0]!, [fabricD])).toBe(0);
  });
});

describe('end to end against the engine', () => {
  /* Loo's worked example, run through the real shared engine: a sofa whose base
     is RM 3,000 with a RM 125 fabric-tier add-on, fabric flagged at RM 50. */
  const sofa = () => buildKpiUnits(
    [line({ totalCenti: 312_500, fabricId: 'fab-D' })],
    ctx(),
  ).units[0]!;

  it('default rule: earns RM 50, and the RM 125 leaves goods', () => {
    const flags: ItemKpiFlag[] = [{ flagType: 'fabric', ref: 'fab-D', bonusCenti: 5_000 }];
    expect(unitKpiCenti(sofa(), flags)).toBe(5_000);
    expect(unitKpiExcludedCenti(sofa(), flags)).toBe(12_500);
    expect(sofa().lineTotalCenti - unitKpiExcludedCenti(sofa(), flags)).toBe(300_000);
  });

  it('with countsAsRevenue: earns RM 50 AND keeps the whole RM 3,125', () => {
    const flags: ItemKpiFlag[] = [
      { flagType: 'fabric', ref: 'fab-D', bonusCenti: 5_000, countsAsRevenue: true },
    ];
    expect(unitKpiCenti(sofa(), flags)).toBe(5_000);
    expect(unitKpiExcludedCenti(sofa(), flags)).toBe(0);
    expect(sofa().lineTotalCenti - unitKpiExcludedCenti(sofa(), flags)).toBe(312_500);
  });
});

describe('flagsInForce', () => {
  /* 2990-0043, 9 Nov 2026: BROWNIE / KN rules added in November must pay from
     October only. No period is ever closed, so without a start date every past
     month picked them up. */
  const brownie = { flagType: 'fabric' as const, ref: 'BROWNIE', bonusCenti: 25_000, countsAsRevenue: false, effectiveFrom: '2026-10-01' };
  const d = { flagType: 'fabric' as const, ref: 'D', bonusCenti: 5_000, countsAsRevenue: false, effectiveFrom: null };
  const unit = buildKpiUnits([line({ fabricId: 'BROWNIE' })], ctx()).units[0]!;
  const bonusOn = (soDate: string | null) => unitKpiCenti(unit, flagsInForce([brownie], soDate));

  it('pays nothing on a September SO for a rule that starts in October', () => {
    expect(bonusOn('2026-09-30')).toBe(0);
    expect(unitKpiExcludedCenti(unit, flagsInForce([brownie], '2026-09-30'))).toBe(0);
  });

  it('pays on an SO dated on or after the start', () => {
    expect(bonusOn('2026-10-01')).toBe(25_000);
    expect(bonusOn('2026-10-15T08:00:00+08:00')).toBe(25_000);
  });

  it('always applies a rule with no start date', () => {
    expect(flagsInForce([d], '2026-08-01')).toEqual([d]);
    expect(flagsInForce([d], null)).toEqual([d]);
  });
});

/* ── v5: one order's figures, and carried units (owner 2026-12-09) ─────────── */

describe('orderFigures — what a lock records for one order', () => {
  const fabricD: ItemKpiFlag = { id: 'r-d', flagType: 'fabric', ref: 'fab-D', bonusCenti: 5_000 };

  it('records the goods, the upgrade amount taken off, and the units per rule', () => {
    const { figures } = orderFigures(
      { docNo: '2990-SO-2611-001', salespersonId: 's1', goodsCenti: 612_500 },
      [line({ fabricId: 'fab-D' }), line({ itemCode: 'BLATT-1S', fabricId: 'fab-D' }), line({ itemCode: 'X', fabricId: 'fab-Z' })],
      [fabricD],
      ctx(),
    );
    expect(figures).toEqual({
      docNo: '2990-SO-2611-001', staffId: 's1', goodsCenti: 612_500,
      excludedCenti: 25_000, // two flagged units × the RM 125 add-on
      kpiUnits: { 'r-d': 2 },
    });
  });

  it('an order no rule fires on records its goods only', () => {
    const { figures } = orderFigures({ docNo: 'D', salespersonId: 's1', goodsCenti: 300_000 }, [line()], [fabricD], ctx());
    expect(figures).toMatchObject({ excludedCenti: 0, kpiUnits: {} });
  });
});

describe('carried units in the period count', () => {
  const latex: ItemKpiFlag = {
    id: 'r-latex', flagType: 'special', ref: 'Latex Seat', bonusCenti: 5_000,
    qtyTiers: [{ aboveQty: 4, bonusCenti: 7_000 }, { aboveQty: 9, bonusCenti: 10_000 }],
  };
  const flagByKey = new Map([['r-latex', latex]]);

  it('a unit added after a lock counts toward this period\'s tier', () => {
    const t: KpiTallies = new Map();
    addOrderUnits(t, 's1', 'NEW-1', { 'r-latex': 4 }, flagByKey);
    addCarriedUnits(t, [{ docNo: 'OLD-1', staffId: 's1', kind: 'changed', goodsCenti: 0, excludedCenti: 0, kpiUnits: { 'r-latex': 1 } }], flagByKey);
    const { bonusCenti, detail } = settleKpiTallies(t.get('s1'), () => 'Latex Seat');
    expect(bonusCenti, '5 units reach the RM 70 step').toBe(5 * 7_000);
    expect(detail[0]?.orders.map((o) => [o.docNo, o.qty])).toEqual([['OLD-1', 1], ['NEW-1', 4]]);
  });

  it('units taken back reduce the count, and below zero are reported, not paid', () => {
    const t: KpiTallies = new Map();
    addOrderUnits(t, 's1', 'NEW-1', { 'r-latex': 1 }, flagByKey);
    addCarriedUnits(t, [{ docNo: 'OLD-1', staffId: 's1', kind: 'removed', goodsCenti: 0, excludedCenti: 0, kpiUnits: { 'r-latex': -3 } }], flagByKey);
    expect(settleKpiTallies(t.get('s1'), () => 'x').bonusCenti).toBe(0);
    expect(negativeTallies(t.get('s1')).map((r) => r.qty)).toEqual([-2]);
  });

  it('a unit of a rule no longer active is counted as unplaced', () => {
    const t: KpiTallies = new Map();
    const unplaced = addCarriedUnits(t, [{ docNo: 'OLD-1', staffId: 's1', kind: 'removed', goodsCenti: 0, excludedCenti: 0, kpiUnits: { gone: -2 } }], flagByKey);
    expect(unplaced).toBe(2);
    expect(t.size).toBe(0);
  });
});
