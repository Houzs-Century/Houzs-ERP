import { describe, expect, it } from 'vitest';
import type { CommissionReport } from './commission-engine';
import { snapshotReport, snapshotRows, storedSplit } from './commission-snapshot';

const config: CommissionReport['config'] = {
  baseBps: 100, personalKpiThresholdCenti: 10_000_000, personalKpiBonusBps: 50,
  showroomKpiThresholdCenti: 40_000_000, showroomKpiBonusBps: 50,
  overrideBaseBps: 50, overrideKpiBonusBps: 50, overrideMode: 'showroom',
};
const row = (staffId: string, goods: number) => ({
  staffId, staffName: staffId, tier: 'sales' as const, personalGoodsCenti: goods, personalRateBps: 100,
  personalCommissionCenti: goods / 100, overrideRateBps: 0, overrideCommissionCenti: 0,
  itemKpiCenti: 0, kpiDetail: [], totalCenti: goods / 100, countsTowardGroup: true, carried: null, orders: [],
});
const live: CommissionReport = {
  from: '2026-10-16', to: '2026-11-15', config, warnings: [], totalCenti: 0, carry: null, baselines: [],
  showrooms: [
    { showroomId: 'pj', showroomName: 'PJ', showroomGoodsCenti: 31_000_000, targetCenti: 30_000_000, showroomKpiHit: true, rows: [row('a', 20_000_000), row('b', 11_000_000)] },
    { showroomId: 'jb', showroomName: 'JB', showroomGoodsCenti: 5_000_000, targetCenti: 40_000_000, showroomKpiHit: false, rows: [row('c', 5_000_000)] },
  ],
};

describe('a closed period', () => {
  it('comes back exactly as it was closed', () => {
    const back = snapshotReport({ from: live.from, to: live.to, totalCenti: 123, rows: snapshotRows(live, new Map()) }, config);
    expect(back.showrooms.map((s) => [s.showroomId, s.showroomGoodsCenti, s.targetCenti, s.showroomKpiHit, s.rows.length]))
      .toEqual([['pj', 31_000_000, 30_000_000, true, 2], ['jb', 5_000_000, 40_000_000, false, 1]]);
    expect(back.totalCenti).toBe(123);
  });

  it('a row closed before v5 shows its showroom on the sum of its rows and the scheme target', () => {
    const old = [{ ...row('a', 20_000_000), showroomId: 'pj', showroomName: 'PJ' }];
    const back = snapshotReport({ from: live.from, to: live.to, totalCenti: 0, rows: old }, config);
    expect(back.showrooms[0]).toMatchObject({ showroomGoodsCenti: 20_000_000, targetCenti: 40_000_000, showroomKpiHit: false });
  });

  it('lists the changes it paid from the lock before it', () => {
    const change = { docNo: 'X', staffId: 'a', kind: 'added' as const, goodsCenti: 100, excludedCenti: 0, kpiUnits: {} };
    const withCarry: CommissionReport = {
      ...live,
      showrooms: [{ ...live.showrooms[0]!, rows: [{ ...row('a', 1), carried: { goodsCenti: 100, excludedCenti: 0, kpiUnits: {}, changes: [change] } }] }],
    };
    const back = snapshotReport({ from: live.from, to: live.to, totalCenti: 0, rows: snapshotRows(withCarry, new Map()) }, config);
    expect(back.carry?.changes).toEqual([change]);
  });

  it('keeps the revenue split it was closed with, and knows none for an older close', () => {
    const splits = new Map([['a', { productsCenti: 20_000_000, serviceCenti: 5_000, kpiCenti: 0, totalCenti: 20_005_000, mismatch: false }]]);
    const back = snapshotReport({ from: live.from, to: live.to, totalCenti: 0, rows: snapshotRows(live, splits) }, config);
    const [a, b] = back.showrooms[0]!.rows;
    expect(storedSplit(a!, 20_000_000)).toEqual({ productsCenti: 20_000_000, serviceCenti: 5_000, kpiCenti: 0, totalCenti: 20_005_000, mismatch: false });
    expect(storedSplit(b!, 11_000_000)).toEqual({ productsCenti: 11_000_000, serviceCenti: null, kpiCenti: null, totalCenti: null, mismatch: false });
  });
});
