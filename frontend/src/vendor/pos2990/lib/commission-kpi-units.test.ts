import { describe, expect, it, vi } from 'vitest';
import {
  COMMISSION_ENGINE_VERSION, unitKpiCenti, unitKpiExcludedCenti, type ItemKpiFlag,
} from '@2990s/shared/hr-commission';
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
    // sofa, and take one upgrade out of goods for two.
    const { units } = buildKpiUnits([line(), line()], ctx());
    expect(units).toHaveLength(2);
  });

  it('collapses a split sofa back into ONE unit', () => {
    /* Three module lines of one build. The exclusion must count once per built
       sofa: once per module is the bug the server side fixed in PR #693. */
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

describe('a sofa keyed in the ERP: loose pieces, no buildKey', () => {
  const piece = (itemCode: string, over: Partial<CommissionLine> = {}): CommissionLine =>
    line({ itemCode, compartmentCode: itemCode.slice(itemCode.indexOf('-') + 1), fabricId: 'fab-D', ...over });
  const build = (lines: CommissionLine[], over: Partial<UnitContext> = {}) => buildKpiUnits(lines, ctx(over)).units;

  it('reads the pieces of one model in one fabric as ONE sofa, priced as a whole', () => {
    const fabricAddonMyr = vi.fn(() => 125);
    const units = build([
      piece('ANNSA-L(LHF)', { totalCenti: 0 }),
      piece('ANNSA-CNR', { totalCenti: 0 }),
      piece('ANNSA-2A(RHF)', { totalCenti: 324_000 }),
    ], { fabricAddonMyr });
    expect(units).toHaveLength(1);
    expect(units[0]).toMatchObject({ qty: 1, lineTotalCenti: 324_000, fabricAddonUnitCenti: 12_500 });
    // Asked once, with every piece: a corner has its own upgrade price.
    expect(fabricAddonMyr).toHaveBeenCalledTimes(1);
    expect(fabricAddonMyr).toHaveBeenCalledWith(expect.objectContaining({ compartments: ['L(LHF)', 'CNR', '2A(RHF)'] }));
  });

  it.each([
    ['two of each piece', [piece('ANNSA-L(LHF)', { qty: 2 }), piece('ANNSA-2A(RHF)', { qty: 2 })], 2],
    ['each piece on two lines', [piece('ANNSA-L(LHF)'), piece('ANNSA-2A(RHF)'), piece('ANNSA-L(LHF)'), piece('ANNSA-2A(RHF)')], 2],
    ['a repeated middle piece', [piece('ANNSA-1A(LHF)'), piece('ANNSA-1NA', { qty: 2 }), piece('ANNSA-1A(RHF)')], 1],
  ])('makes as many sofas as the scarcest piece: %s', (_what, lines, sofas) => {
    expect(build(lines).map((u) => u.qty)).toEqual([sofas]);
  });

  it('keeps a sofa sold whole as its own: two 2-seaters are two sofas', () => {
    expect(build([piece('ANNSA-2S'), piece('ANNSA-2S'), piece('ANNSA-7FT'), piece('ANNSA-1S(P)')])).toHaveLength(4);
    expect(build([piece('ANNSA-CURVE'), piece('ANNSA-CURVE')])).toHaveLength(2);
  });

  it('keeps two models, two fabrics, and a POS build beside loose pieces apart', () => {
    expect(build([piece('ANNSA-L(LHF)'), piece('BLATT-2A(RHF)')])).toHaveLength(2);
    expect(build([piece('ANNSA-L(LHF)'), piece('ANNSA-2A(RHF)', { fabricId: 'fab-Z' })])).toHaveLength(2);
    expect(build([piece('ANNSA-L(LHF)', { buildKey: 'bk-1' }), piece('ANNSA-2A(RHF)')])).toHaveLength(2);
  });

  it('never reads another product as a piece, whatever follows the dash in its code', () => {
    const pillow = piece('PILLOW-L', { itemGroup: 'fabric_accessory' });
    expect(build([pillow, pillow])).toHaveLength(2);
  });
});

describe('a KPI item counts once per order (owner 2026-12-15 「kpi是by order的」)', () => {
  const fabricD: ItemKpiFlag = { id: 'r-d', flagType: 'fabric', ref: 'fab-D', bonusCenti: 5_000 };
  const latex: ItemKpiFlag = { id: 'r-latex', flagType: 'special', ref: 'Latex Seat', bonusCenti: 5_000 };
  const figures = (lines: CommissionLine[]) => {
    const { kpiUnits, excludedCenti } = orderFigures(
      { docNo: 'D', salespersonId: 's1', goodsCenti: 0 }, lines, [fabricD, latex], ctx(),
    ).figures;
    return { kpiUnits, excludedCenti };
  };
  const sofa = (over: Partial<CommissionLine> = {}) => line({ fabricId: 'fab-D', ...over });

  it('is engine v6', () => {
    expect(COMMISSION_ENGINE_VERSION).toBe('v6');
  });

  it('two sofas in the fabric count once, and each upgrade still leaves goods', () => {
    const twice = { kpiUnits: { 'r-d': 1 }, excludedCenti: 25_000 };
    expect(figures([sofa(), sofa({ itemCode: 'BLATT-1S' })])).toEqual(twice);
    expect(figures([sofa({ qty: 2, totalCenti: 600_000 })])).toEqual(twice);
  });

  it('a sofa keyed as loose pieces counts once, and its upgrade leaves goods once', () => {
    expect(figures([
      sofa({ itemCode: 'ANNSA-L(LHF)', compartmentCode: 'L(LHF)', totalCenti: 162_000 }),
      sofa({ itemCode: 'ANNSA-2A(RHF)', compartmentCode: '2A(RHF)', totalCenti: 162_000 }),
    ])).toEqual({ kpiUnits: { 'r-d': 1 }, excludedCenti: 12_500 });
  });

  it('two different KPI items on one order count once each', () => {
    expect(figures([sofa({ specialCodes: ['Latex Seat'], specialSurchargeCenti: 50_000 })]))
      .toEqual({ kpiUnits: { 'r-d': 1, 'r-latex': 1 }, excludedCenti: 62_500 });
  });

  it('a replacement sofa at RM 0 counts nothing and takes nothing out', () => {
    const nothing = { kpiUnits: {}, excludedCenti: 0 };
    expect(figures([sofa({ totalCenti: 0, specialCodes: ['Latex Seat'] })])).toEqual(nothing);
    // A free sofa beside a paid one in another fabric is still free.
    expect(figures([line({ fabricId: 'fab-Z' }), sofa({ totalCenti: 0 })])).toEqual(nothing);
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

  it('records the goods, the upgrade amount taken off, and one count per rule', () => {
    const { figures } = orderFigures(
      { docNo: '2990-SO-2611-001', salespersonId: 's1', goodsCenti: 612_500 },
      [line({ fabricId: 'fab-D' }), line({ itemCode: 'BLATT-1S', fabricId: 'fab-D' }), line({ itemCode: 'X', fabricId: 'fab-Z' })],
      [fabricD],
      ctx(),
    );
    expect(figures).toEqual({
      docNo: '2990-SO-2611-001', staffId: 's1', goodsCenti: 612_500,
      excludedCenti: 25_000, // two flagged sofas × the RM 125 add-on
      kpiUnits: { 'r-d': 1 }, // one order
    });
  });

  it('an order no rule fires on records its goods only', () => {
    const { figures } = orderFigures({ docNo: 'D', salespersonId: 's1', goodsCenti: 300_000 }, [line()], [fabricD], ctx());
    expect(figures).toMatchObject({ excludedCenti: 0, kpiUnits: {} });
  });
});

describe('carried changes in the period count', () => {
  const latex: ItemKpiFlag = {
    id: 'r-latex', flagType: 'special', ref: 'Latex Seat', bonusCenti: 5_000,
    qtyTiers: [{ aboveQty: 4, bonusCenti: 7_000 }, { aboveQty: 9, bonusCenti: 10_000 }],
  };
  const flagByKey = new Map([['r-latex', latex]]);

  const carried = (docNo: string, kind: 'changed' | 'removed', kpiUnits: Record<string, number>) =>
    ({ docNo, staffId: 's1', kind, goodsCenti: 0, excludedCenti: 0, kpiUnits });

  it('an order that became a KPI one after a lock counts toward this period\'s tier', () => {
    const t: KpiTallies = new Map();
    for (const docNo of ['NEW-1', 'NEW-2', 'NEW-3', 'NEW-4']) addOrderUnits(t, 's1', docNo, { 'r-latex': 1 }, flagByKey);
    addCarriedUnits(t, [carried('OLD-1', 'changed', { 'r-latex': 1 })], flagByKey);
    const { bonusCenti, detail } = settleKpiTallies(t.get('s1'), () => 'Latex Seat');
    expect(bonusCenti, '5 orders reach the RM 70 step').toBe(5 * 7_000);
    expect(detail[0]?.orders.map((o) => o.docNo)).toEqual(['OLD-1', 'NEW-4', 'NEW-3', 'NEW-2', 'NEW-1']);
  });

  it('orders taken back reduce the count, and below zero are reported, not paid', () => {
    const t: KpiTallies = new Map();
    addOrderUnits(t, 's1', 'NEW-1', { 'r-latex': 1 }, flagByKey);
    addCarriedUnits(t, ['OLD-1', 'OLD-2', 'OLD-3'].map((d) => carried(d, 'removed', { 'r-latex': -1 })), flagByKey);
    expect(settleKpiTallies(t.get('s1'), () => 'x').bonusCenti).toBe(0);
    expect(negativeTallies(t.get('s1')).map((r) => r.qty)).toEqual([-2]);
  });

  it('an order of a rule no longer active is counted as unplaced', () => {
    const t: KpiTallies = new Map();
    expect(addCarriedUnits(t, [carried('OLD-1', 'removed', { gone: -1 })], flagByKey)).toBe(1);
    expect(t.size).toBe(0);
  });
});
