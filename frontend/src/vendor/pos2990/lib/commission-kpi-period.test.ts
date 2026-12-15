import { describe, expect, it } from 'vitest';
import type { ItemKpiFlag, KpiUnit } from '@2990s/shared/hr-commission';
import { settleKpiTallies, tallyKpiUnits, type KpiTallies } from './commission-kpi-units';

/* The period pass: orders are counted per salesperson and rule across the WHOLE
   period (v6, owner 2026-12-15: one count an order), then each rule is settled
   once on its count, every order at the amount the count reached (v4, owner
   2026-11-15). These pin what that changes and what it must not. */

const unit = (over: Partial<KpiUnit> = {}): KpiUnit => ({
  itemCodes: ['ANNSA-3S'], qty: 1, category: 'SOFA', fabricId: 'EM', specialCodes: [],
  lineTotalCenti: 300_000, fabricAddonUnitCenti: 12_500, specialSurchargeUnitCenti: 0, ...over,
});

/* RM 40, more than 5 → RM 50, more than 10 → RM 60. */
const tiered: ItemKpiFlag = {
  id: 'r-embrace', flagType: 'fabric', ref: 'EM', bonusCenti: 4_000,
  qtyTiers: [{ aboveQty: 5, bonusCenti: 5_000 }, { aboveQty: 10, bonusCenti: 6_000 }],
};
const label = (f: ItemKpiFlag) => f.ref;

const settle = (tallies: KpiTallies, staff: string) => settleKpiTallies(tallies.get(staff), label);

/** `n` orders of one sofa each, numbered from `from`. */
const orders = (t: KpiTallies, staff: string, n: number, flags: ItemKpiFlag[], over: Partial<KpiUnit> = {}, from = 1) => {
  for (let i = from; i < from + n; i++) {
    tallyKpiUnits(t, staff, `2990-SO-2611-${String(i).padStart(3, '0')}`, [unit(over)], flags);
  }
};

describe('tally then settle', () => {
  it('a tier is judged on the whole period, and lifts every order in it', () => {
    const t: KpiTallies = new Map();
    orders(t, 'amy', 12, [tiered]);
    const { bonusCenti, detail } = settle(t, 'amy');
    expect(bonusCenti).toBe(72_000); // 12 × RM 60
    expect(detail).toHaveLength(1);
    expect(detail[0]).toMatchObject({
      qty: 12, bonusCenti: 6_000, lineCenti: 72_000,
      tier: { aboveQty: 10, baseBonusCenti: 4_000 },
    });
    // each order is priced at the period's amount, newest first, and they sum to the line
    expect(detail[0]!.orders).toHaveLength(12);
    expect(detail[0]!.orders[0]).toEqual({ docNo: '2990-SO-2611-012', qty: 1, lineCenti: 6_000 });
    expect(detail[0]!.orders.at(-1)).toEqual({ docNo: '2990-SO-2611-001', qty: 1, lineCenti: 6_000 });
    expect(detail[0]!.orders.reduce((s, o) => s + o.lineCenti, 0)).toBe(72_000);
  });

  it('an order counts once however many sofas it holds, so one big order reaches no tier', () => {
    const t: KpiTallies = new Map();
    tallyKpiUnits(t, 'amy', 'A', [unit({ qty: 12 }), unit({ itemCodes: ['BLATT-1S'] })], [tiered]);
    expect(settle(t, 'amy')).toMatchObject({ bonusCenti: 4_000, detail: [{ qty: 1, tier: null }] });
  });

  it('counts each salesperson on their own', () => {
    const t: KpiTallies = new Map();
    orders(t, 'amy', 6, [tiered]);
    orders(t, 'ben', 5, [tiered], {}, 7);
    expect(settle(t, 'amy').bonusCenti).toBe(30_000); // 6 × RM 50
    expect(settle(t, 'ben').bonusCenti).toBe(20_000); // 5 × RM 40 — not more than 5
    expect(settle(t, 'ben').detail[0]!.tier).toBeNull();
  });

  it('counts a series over several library ids as ONE rule', () => {
    const monza: ItemKpiFlag = {
      id: 'r-monza', flagType: 'fabric', ref: 'MONZA', refs: ['MONZA-HL', 'MONZA-FL'], bonusCenti: 4_000,
      qtyTiers: [{ aboveQty: 5, bonusCenti: 5_000 }],
    };
    const t: KpiTallies = new Map();
    orders(t, 'amy', 5, [monza], { fabricId: 'MONZA-HL' });
    // both ids on one order are still one order of the series
    tallyKpiUnits(t, 'amy', '2990-SO-2611-006', [unit({ fabricId: 'MONZA-HL' }), unit({ fabricId: 'MONZA-FL' })], [monza]);
    // 5 + 1 = 6 MONZA orders → the tier, on all six
    expect(settle(t, 'amy').bonusCenti).toBe(30_000);
  });

  it('a category rule beaten by a product rule counts nothing toward its tier', () => {
    const product: ItemKpiFlag = { id: 'p', flagType: 'product', ref: 'ANNSA-3S', bonusCenti: 10_000 };
    const category: ItemKpiFlag = {
      id: 'c', flagType: 'category', ref: 'SOFA', bonusCenti: 1_000,
      qtyTiers: [{ aboveQty: 1, bonusCenti: 2_000 }],
    };
    const t: KpiTallies = new Map();
    tallyKpiUnits(t, 'amy', 'A', [unit()], [product, category]);
    tallyKpiUnits(t, 'amy', 'B', [unit({ itemCodes: ['BLATT-1S'] })], [product, category]);
    const { detail } = settle(t, 'amy');
    // only the BLATT order counts for the category: 1, not more than 1 → base
    expect(detail.find((d) => d.label === 'SOFA')).toMatchObject({ qty: 1, bonusCenti: 1_000, lineCenti: 1_000 });
    expect(detail.find((d) => d.label === 'ANNSA-3S')).toMatchObject({ qty: 1, lineCenti: 10_000 });
  });

  it('without tiers it pays the amount once for each order', () => {
    const flat: ItemKpiFlag = { id: 'd', flagType: 'fabric', ref: 'D', bonusCenti: 5_000 };
    const t: KpiTallies = new Map();
    orders(t, 'amy', 7, [flat], { fabricId: 'D', qty: 2 });
    expect(settle(t, 'amy')).toMatchObject({ bonusCenti: 35_000, detail: [{ qty: 7, bonusCenti: 5_000, tier: null }] });
  });

  it('an item of no quantity or at RM 0 counts nothing, and a salesperson with nothing settles to RM 0', () => {
    const t: KpiTallies = new Map();
    tallyKpiUnits(t, 'amy', 'A', [unit({ qty: 0 })], [tiered]);
    tallyKpiUnits(t, 'amy', 'B', [unit({ lineTotalCenti: 0 })], [tiered]);
    expect(settle(t, 'amy')).toEqual({ bonusCenti: 0, detail: [] });
    expect(settle(t, 'nobody')).toEqual({ bonusCenti: 0, detail: [] });
  });
});
