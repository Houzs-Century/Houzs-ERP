import { describe, expect, it } from 'vitest';
import { buildOrderRows, shareByWeight, type OrderRowInput } from './commission-order-rows';
import type { CommissionKpiDetail } from './commission-kpi-units';

const order = (docNo: string, soDate: string, goodsCenti: number, excludedCenti: number, totalCenti: number): OrderRowInput => ({
  docNo, soDate, goodsCenti, excludedCenti, totalCenti, goodsKnown: true, carried: null,
});

describe('shareByWeight', () => {
  it('sums to the total to the cent, the leftover cents to the largest remainders', () => {
    expect(shareByWeight(100, [1, 1, 1])).toEqual([34, 33, 33]);
    const shares = shareByWeight(30_640, [1_000_001, 2_333_333, 777_777, 4_444_444]);
    expect(shares.reduce((s, x) => s + x, 0)).toBe(30_640);
  });

  it('is all zeros with nothing to share or no positive weight', () => {
    expect(shareByWeight(0, [5, 5])).toEqual([0, 0]);
    expect(shareByWeight(500, [0, 0])).toEqual([0, 0]);
    expect(shareByWeight(500, [])).toEqual([]);
  });
});

describe('buildOrderRows', () => {
  // One seller, three orders, one with a fabric upgrade that earned a KPI item.
  const inputs = [
    order('SO-2611-187', '2026-11-28', 450_000, 0, 475_000),
    order('SO-2612-008', '2026-12-03', 1_000_000, 25_000, 1_050_000),
    order('SO-2612-023', '2026-12-08', 300_000, 0, 300_000),
  ];
  const detail: CommissionKpiDetail[] = [{
    label: 'Fabric B', qty: 2, bonusCenti: 5_000, lineCenti: 10_000, tier: null,
    orders: [{ docNo: 'SO-2612-008', qty: 2, lineCenti: 10_000 }],
  }];
  // Products 1,725,000 x 1% = 17,250.
  const rows = buildOrderRows(inputs, detail, 17_250);

  it('lists the orders newest first, each with what it put into the line', () => {
    expect(rows.map((r) => r.docNo)).toEqual(['SO-2612-023', 'SO-2612-008', 'SO-2611-187']);
    expect(rows[1]).toMatchObject({
      productsCenti: 975_000, serviceCenti: 50_000, kpiItemCenti: 25_000, totalCenti: 1_050_000,
      kpiUnits: 2, kpiEarnedCenti: 10_000, commissionCenti: 9_750, carried: null,
    });
  });

  it('adds up to the person: products, KPI and commission to the cent', () => {
    const sum = (k: 'productsCenti' | 'kpiItemCenti' | 'commissionCenti' | 'kpiEarnedCenti') =>
      rows.reduce((s, r) => s + r[k], 0);
    expect(sum('productsCenti')).toBe(1_725_000);
    expect(sum('kpiItemCenti')).toBe(25_000);
    expect(sum('commissionCenti')).toBe(17_250);
    expect(sum('kpiEarnedCenti')).toBe(10_000);
  });

  it('shows no service when the goods columns were hidden from the reader', () => {
    const [r] = buildOrderRows([{ ...inputs[0]!, goodsKnown: false }], [], 0);
    expect(r!.serviceCenti).toBeNull();
  });

  it('puts a change carried from a closed period after the orders, with its kind', () => {
    const carried: OrderRowInput = {
      docNo: 'SO-2611-050', soDate: '2026-11-02', goodsCenti: -100_000, excludedCenti: 0,
      totalCenti: null, goodsKnown: false, carried: 'changed',
    };
    const withCarry = buildOrderRows([carried, ...inputs], detail, 16_250);
    expect(withCarry.at(-1)).toMatchObject({ docNo: 'SO-2611-050', carried: 'changed', productsCenti: -100_000, totalCenti: null });
    expect(withCarry.reduce((s, r) => s + r.commissionCenti, 0)).toBe(16_250);
  });
});
