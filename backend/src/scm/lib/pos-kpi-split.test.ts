
import { describe, expect, it } from 'vitest';
import { deliveryFeeSenForDocs, kpiSenForDocs, posKpiSenForDocs, splitScopeRevenue, type PosKpiRule } from './pos-kpi-split';
import type { ItemKpiFlag, KpiUnit } from '../shared/hr-commission';

const sofa: KpiUnit = {
  itemCodes: ['ANNSA-3S'],
  qty: 1,
  category: 'SOFA',
  fabricId: 'fab-D',
  specialCodes: [],
  lineTotalSen: 312_500,
  fabricAddonUnitSen: 12_500,
  specialSurchargeUnitSen: 0,
};
const fabricFlag: ItemKpiFlag[] = [{ flagType: 'fabric', ref: 'fab-D', bonusSen: 5_000 }];

describe('kpiSenForDocs', () => {
  it('sums the excluded portion across the scope’s orders', () => {
    const units = new Map([['SO-1', [sofa]], ['SO-2', [sofa]]]);
    expect(kpiSenForDocs(['SO-1', 'SO-2'], units, fabricFlag)).toBe(25_000);
  });

  it('is 0 when no flag is configured', () => {
    expect(kpiSenForDocs(['SO-1'], new Map([['SO-1', [sofa]]]), [])).toBe(0);
  });

  it('counts a doc with no units as 0 rather than throwing', () => {
    expect(kpiSenForDocs(['SO-1', 'SO-ABSENT'], new Map([['SO-1', [sofa]]]), fabricFlag)).toBe(12_500);
  });

  it('an empty scope is 0', () => {
    expect(kpiSenForDocs([], new Map(), fabricFlag)).toBe(0);
  });
});

describe('splitScopeRevenue', () => {
  it('carves KPI OUT of Products, and the rows sum to the total', () => {
    const r = splitScopeRevenue({ totalSen: 337_500, goodsSen: 312_500, kpiSen: 12_500 });
    expect(r.total).toBe(3_375);
    expect(r.products).toBe(3_000);
    expect(r.service).toBe(250);
    expect(r.kpi).toBe(125);
    expect(r.products + r.service + r.kpi).toBe(r.total);
  });

  it('with no KPI, Products is the whole goods figure', () => {
    const r = splitScopeRevenue({ totalSen: 337_500, goodsSen: 312_500, kpiSen: 0 });
    expect(r.products).toBe(3_125);
    expect(r.kpi).toBe(0);
    expect(r.products + r.service + r.kpi).toBe(r.total);
  });

  it('clamps KPI to goods, so Products never goes negative', () => {
    const r = splitScopeRevenue({ totalSen: 337_500, goodsSen: 312_500, kpiSen: 999_999 });
    expect(r.kpi).toBe(3_125);
    expect(r.products).toBe(0);
    expect(r.products + r.service + r.kpi).toBe(r.total);
  });

  it('a service-only order is all Service', () => {
    const r = splitScopeRevenue({ totalSen: 25_000, goodsSen: 0, kpiSen: 0 });
    expect(r).toEqual({ total: 250, products: 0, service: 250, kpi: 0 });
  });

  it('an empty scope is all zeroes, not NaN', () => {
    const r = splitScopeRevenue({ totalSen: 0, goodsSen: 0, kpiSen: 0 });
    expect(r).toEqual({ total: 0, products: 0, service: 0, kpi: 0 });
  });

  it('never reports negative Service when goods exceed the total', () => {
    const r = splitScopeRevenue({ totalSen: 100_000, goodsSen: 312_500, kpiSen: 0 });
    expect(r.service).toBe(0);
  });

  it('survives NaN inputs rather than propagating them to the tile', () => {
    const r = splitScopeRevenue({ totalSen: Number.NaN, goodsSen: Number.NaN, kpiSen: Number.NaN });
    expect(r).toEqual({ total: 0, products: 0, service: 0, kpi: 0 });
  });
});

describe('deliveryFeeSenForDocs: fees not collected, as 2990 Commission takes them (owner 2026-12-30)', () => {
  const owed = new Map([['A', 25_000], ['B', 25_000], ['ELSEWHERE', 12_500]]);

  it('turns My orders 68,010 / 4,375 into the 67,510 / 4,875 of Commission, total and KPI unchanged', () => {
    const docs = [{ doc_no: 'A', goods_sen: '3000000' }, { doc_no: 'B', goods_sen: 3_000_000 }, { doc_no: 'C', goods_sen: 1_126_000 }];
    const fee = deliveryFeeSenForDocs(docs, owed);
    expect(fee).toBe(50_000);
    expect(splitScopeRevenue({ totalSen: 7_563_500, goodsSen: 7_126_000 - fee, kpiSen: 325_000 }))
      .toEqual({ total: 75_635, products: 67_510, service: 4_875, kpi: 3_250 });
  });

  it("never takes more than the order's own goods", () => {
    expect(deliveryFeeSenForDocs([{ doc_no: 'A', goods_sen: 10_000 }, { doc_no: 'B', goods_sen: null }], owed)).toBe(10_000);
  });
});

describe('posKpiSenForDocs: 2990 rules, 2990-0075, same case as 2990s commission-engine.test.ts', () => {
  const so2612020: KpiUnit = {
    itemCodes: ['KABBIN-2A(LHF)', 'KABBIN-L(RHF)'],
    qty: 1,
    category: 'SOFA',
    fabricId: 'HG1313',
    specialCodes: ['Latex Seat', 'Sofa Full Fabric'],
    lineTotalSen: 374_000,
    fabricAddonUnitSen: 0,
    specialSurchargeUnitSen: 75_000,
    specialPriceUnitSen: { 'Latex Seat': 50_000, 'Sofa Full Fabric': 25_000 },
  };
  const units = new Map([['2990-SO-2612-020', [so2612020]]]);
  const dates = new Map([['2990-SO-2612-020', '2026-12-05']]);
  const latex: PosKpiRule = { flagType: 'special', refs: ['Latex Seat'], countsAsRevenue: false, effectiveFrom: null };

  it('takes out the Latex Seat price only: RM 500', () => {
    expect(posKpiSenForDocs(['2990-SO-2612-020'], units, [latex], dates)).toBe(50_000);
  });

  it('takes out nothing for a countsAsRevenue rule', () => {
    expect(posKpiSenForDocs(['2990-SO-2612-020'], units, [{ ...latex, countsAsRevenue: true }], dates)).toBe(0);
  });

  it('skips a rule that starts after the SO date', () => {
    expect(posKpiSenForDocs(['2990-SO-2612-020'], units, [{ ...latex, effectiveFrom: '2026-12-06' }], dates)).toBe(0);
    expect(posKpiSenForDocs(['2990-SO-2612-020'], units, [{ ...latex, effectiveFrom: '2026-12-05' }], dates)).toBe(50_000);
  });

  it('fires a series rule on any of its refs', () => {
    const series: PosKpiRule = { flagType: 'fabric', refs: ['HG1312', 'HG1313'], countsAsRevenue: false, effectiveFrom: null };
    const withAddon = new Map([['D', [{ ...so2612020, fabricAddonUnitSen: 12_500 }]]]);
    expect(posKpiSenForDocs(['D'], withAddon, [series], new Map())).toBe(12_500);
  });

  it('takes out a fabric add-on on a sofa only, as 2990 pays a fabric rule on sofas only', () => {
    const fabric: PosKpiRule = { flagType: 'fabric', refs: ['fab-D'], countsAsRevenue: false, effectiveFrom: null };
    const bedFrame: KpiUnit = { ...sofa, itemCodes: ['BF-1'], category: 'BEDFRAME', lineTotalSen: 150_000 };
    const unknown: KpiUnit = { ...sofa, category: null };
    const byDoc = new Map([['A', [sofa]], ['B', [bedFrame]], ['C', [unknown]]]);
    expect(posKpiSenForDocs(['A'], byDoc, [fabric], new Map())).toBe(12_500);
    expect(posKpiSenForDocs(['B', 'C'], byDoc, [fabric], new Map())).toBe(0);
  });

  it('lets a product rule beat a category rule', () => {
    const rules: PosKpiRule[] = [
      { flagType: 'product', refs: ['KABBIN-2A(LHF)'], countsAsRevenue: true, effectiveFrom: null },
      { flagType: 'category', refs: ['SOFA'], countsAsRevenue: false, effectiveFrom: null },
    ];
    expect(posKpiSenForDocs(['2990-SO-2612-020'], units, rules, dates)).toBe(0);
  });
});
