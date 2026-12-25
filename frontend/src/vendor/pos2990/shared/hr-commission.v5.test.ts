// The v5 additions (owner 2026-12-09): a group target per showroom, the
// per-person "counts toward group sales" switch, and later changes to a locked
// period carried into the next open one. The v1, v3 and v4 suites keep pinning
// what a showroom with no target of its own, where everyone counts, pays.

import { describe, expect, it } from 'vitest';
import {
  COMMISSION_ENGINE_VERSION,
  EXCLUDED_EARN_GROUP_BONUS,
  computeShowroomCommission,
  computeShowroomGroup,
  groupGoodsCenti,
  showroomTargetCenti,
  type CommissionConfig,
  type GroupMember,
} from './hr-commission';
import {
  baselinesOf,
  carriedBaselines,
  carriedByStaff,
  carriedChanges,
  carryLandsOn,
  lockRangeError,
  payoutPeriodContaining,
  unlockRangeError,
  type OrderBaseline,
} from './hr-commission-carry';

const cfg: CommissionConfig = {
  baseBps: 100,
  personalKpiThresholdCenti: 10_000_000, // RM 100k
  personalKpiBonusBps: 50,
  showroomKpiThresholdCenti: 40_000_000, // RM 400k
  showroomKpiBonusBps: 50,
  overrideBaseBps: 50,
  overrideKpiBonusBps: 50,
};

const order = (docNo: string, staffId: string, goodsCenti: number, kpiUnits: Record<string, number> = {}, excludedCenti = 0): OrderBaseline =>
  ({ docNo, staffId, goodsCenti, excludedCenti, kpiUnits });

describe('engine version', () => {
  it('moved past v4 with the showroom targets and the carry (v6 since KPI counts orders, commission-kpi-units.test.ts)', () => {
    expect(COMMISSION_ENGINE_VERSION).not.toBe('v4');
  });
});

describe('group target per showroom (「A 每间自己设」)', () => {
  const targets = [{ showroomId: '107', thresholdCenti: 30_000_000 }];

  it('a showroom with its own target is judged on it', () => {
    expect(showroomTargetCenti(cfg, targets, '107')).toBe(30_000_000);
  });

  it('a showroom without one is judged on the scheme target', () => {
    expect(showroomTargetCenti(cfg, targets, '108')).toBe(40_000_000);
    expect(showroomTargetCenti(cfg, [], '107')).toBe(40_000_000);
  });

  it('the own target decides the group bonus through the one rate ladder', () => {
    const people = [{ staffId: 'a', tier: 'sales' as const, personalGoodsCenti: 1_000_000, itemKpiCenti: 0 }];
    const own = { ...cfg, showroomKpiThresholdCenti: showroomTargetCenti(cfg, targets, '107') };
    expect(computeShowroomCommission(own, 35_000_000, people)[0]?.personalRateBps, 'RM 350k passes its own RM 300k target').toBe(150);
    expect(computeShowroomCommission(cfg, 35_000_000, people)[0]?.personalRateBps, 'and misses the scheme RM 400k').toBe(100);
  });
});

describe('who counts toward group sales (「list 里面的人那些不算 group sales」)', () => {
  it('sums only the members switched on', () => {
    expect(groupGoodsCenti([
      { personalGoodsCenti: 20_000_000, countsTowardGroup: true },
      { personalGoodsCenti: 15_000_000, countsTowardGroup: false },
      { personalGoodsCenti: 10_000_000, countsTowardGroup: true },
    ])).toBe(30_000_000);
  });

  it('everyone switched on is the v4 total', () => {
    expect(groupGoodsCenti([
      { personalGoodsCenti: 20_000_000, countsTowardGroup: true },
      { personalGoodsCenti: 15_000_000, countsTowardGroup: true },
    ])).toBe(35_000_000);
  });
});

describe('one showroom under v5', () => {
  const member = (staffId: string, goodsCenti: number, countsTowardGroup: boolean, tier: 'sales' | 'manager' = 'sales'): GroupMember =>
    ({ staffId, tier, personalGoodsCenti: goodsCenti, itemKpiCenti: 0, countsTowardGroup });
  const room = { ...cfg, showroomKpiThresholdCenti: 30_000_000 }; // its own RM 300k

  it('the group total leaves out the member switched off, and is judged on the room target', () => {
    const r = computeShowroomGroup(room, [member('a', 20_000_000, true), member('b', 12_000_000, true), member('c', 11_000_000, false)], false);
    expect(r.groupGoodsCenti).toBe(32_000_000);
    expect(r.groupHit).toBe(true);
  });

  it('a member switched off earns no group bonus when the choice says so', () => {
    const r = computeShowroomGroup(room, [member('a', 20_000_000, true), member('b', 12_000_000, true), member('c', 11_000_000, false)], false);
    expect(r.rows.map((x) => x.personalRateBps), 'a: 1% + 0.5% personal + 0.5% group; c: 1% + 0.5% personal').toEqual([200, 200, 150]);
  });

  it('and does earn it when the choice says so', () => {
    const r = computeShowroomGroup(room, [member('a', 20_000_000, true), member('b', 12_000_000, true), member('c', 11_000_000, false)], true);
    expect(r.rows.map((x) => x.personalRateBps)).toEqual([200, 200, 200]);
  });

  it('the choice the engine uses: a member switched off earns no group bonus (owner, 2026-12-09)', () => {
    expect(EXCLUDED_EARN_GROUP_BONUS).toBe(false);
  });

  it('a group under its target pays no group bonus to anyone', () => {
    const r = computeShowroomGroup(room, [member('a', 20_000_000, true), member('c', 15_000_000, false)], true);
    expect(r.groupHit, 'RM 200k counted against RM 300k').toBe(false);
    expect(r.rows.map((x) => x.personalRateBps)).toEqual([150, 150]);
  });

  it('everyone counting pays exactly what v4 paid', () => {
    const people = [member('a', 20_000_000, true), member('b', 25_000_000, true, 'manager')];
    expect(computeShowroomGroup(cfg, people, false).rows).toEqual(computeShowroomCommission(cfg, 45_000_000, people));
  });

  it('a manager switched off keeps the override on the group total', () => {
    const r = computeShowroomGroup(room, [member('a', 31_000_000, true), member('m', 5_000_000, false, 'manager')], false);
    expect(r.rows[1]?.overrideCommissionCenti, '1% of RM 310k').toBe(310_000);
  });
});

describe('the payout period, 16th to 15th', () => {
  it('a day from the 16th on is in the period that starts that month', () => {
    expect(payoutPeriodContaining('2026-12-16')).toEqual({ from: '2026-12-16', to: '2027-01-15' });
    expect(payoutPeriodContaining('2026-10-31')).toEqual({ from: '2026-10-16', to: '2026-11-15' });
  });

  it('a day up to the 15th is in the period that started the month before', () => {
    expect(payoutPeriodContaining('2026-12-09')).toEqual({ from: '2026-11-16', to: '2026-12-15' });
    expect(payoutPeriodContaining('2027-01-15')).toEqual({ from: '2026-12-16', to: '2027-01-15' });
    expect(payoutPeriodContaining('2027-03-01')).toEqual({ from: '2027-02-16', to: '2027-03-15' });
  });
});

describe('lock order', () => {
  const p1 = { from: '2026-10-16', to: '2026-11-15' };
  const p2 = { from: '2026-11-16', to: '2026-12-15' };

  it('the first lock may start anywhere', () => {
    expect(lockRangeError([], '2026-10-16', '2026-11-15')).toBeNull();
  });

  it('the next lock starts the day after the last one', () => {
    expect(lockRangeError([p1], '2026-11-16', '2026-12-15')).toBeNull();
    expect(lockRangeError([p1], '2026-11-20', '2026-12-15')).toMatch(/2026-11-16/);
    expect(lockRangeError([p1, p2], '2026-10-16', '2026-11-15'), 'no going back').toMatch(/2026-12-16/);
  });

  it('refuses a backwards range', () => {
    expect(lockRangeError([], '2026-11-15', '2026-10-16')).toMatch(/before/);
  });

  it('only the latest lock can be undone', () => {
    expect(unlockRangeError([p1, p2], p2.from, p2.to)).toBeNull();
    expect(unlockRangeError([p1, p2], p1.from, p1.to)).toMatch(/2026-11-16 to 2026-12-15 first/);
    expect(unlockRangeError([p1], p2.from, p2.to)).toMatch(/not locked/);
  });
});

describe('where the carried changes land', () => {
  it('on the day after the latest locked period', () => {
    expect(carryLandsOn([{ to: '2026-11-15' }, { to: '2026-12-15' }])).toBe('2026-12-16');
    expect(carryLandsOn([{ to: '2026-12-31' }])).toBe('2027-01-01');
  });

  it('nowhere while nothing is locked', () => {
    expect(carryLandsOn([])).toBeNull();
  });
});

describe('baselines', () => {
  it('the latest locked period that recorded an order wins', () => {
    const p1 = { from: '2026-10-16', to: '2026-11-15', orders: [order('A', 's1', 100_000), order('B', 's1', 50_000)] };
    const p2 = { from: '2026-11-16', to: '2026-12-15', orders: [order('A', 's1', 120_000), order('C', 's2', 70_000)] };
    const b = baselinesOf([p2, p1]);
    expect(b.get('A')?.goodsCenti, 'A was carried in P2, so P2 holds its baseline').toBe(120_000);
    expect(b.get('B')?.goodsCenti).toBe(50_000);
    expect(b.get('C')?.goodsCenti).toBe(70_000);
  });
});

describe('carried changes (his pick A: adds to or takes from the next period)', () => {
  const locked = new Map([
    ['A', order('A', 's1', 300_000, { latex: 1 }, 50_000)],
    ['B', order('B', 's1', 200_000)],
    ['C', order('C', 's2', 100_000)],
    ['D', order('D', 's2', 90_000)],
  ]);

  it('lists only what moved, signed', () => {
    const today = new Map([
      ['A', order('A', 's1', 337_500, { latex: 2 }, 100_000)], // changed: an upgrade added
      // B cancelled: absent today
      ['C', order('C', 's3', 100_000)], // moved to another salesperson
      ['D', order('D', 's2', 90_000)], // untouched
      ['E', order('E', 's2', 40_000)], // keyed late into the locked range
    ]);
    expect(carriedChanges(locked, today)).toEqual([
      { docNo: 'A', staffId: 's1', kind: 'changed', goodsCenti: 37_500, excludedCenti: 50_000, kpiUnits: { latex: 1 } },
      { docNo: 'B', staffId: 's1', kind: 'removed', goodsCenti: -200_000, excludedCenti: 0, kpiUnits: {} },
      { docNo: 'C', staffId: 's2', kind: 'removed', goodsCenti: -100_000, excludedCenti: 0, kpiUnits: {} },
      { docNo: 'C', staffId: 's3', kind: 'added', goodsCenti: 100_000, excludedCenti: 0, kpiUnits: {} },
      { docNo: 'E', staffId: 's2', kind: 'added', goodsCenti: 40_000, excludedCenti: 0, kpiUnits: {} },
    ]);
  });

  it('a cancelled order takes back its KPI units too', () => {
    const changes = carriedChanges(new Map([['A', order('A', 's1', 300_000, { latex: 2 })]]), new Map());
    expect(changes[0]?.kpiUnits).toEqual({ latex: -2 });
  });

  it('nothing moved, nothing carried', () => {
    expect(carriedChanges(locked, new Map(locked))).toEqual([]);
  });

  it('a RM 0 order cancelled after the lock carries nothing', () => {
    expect(carriedChanges(new Map([['Z', order('Z', 's1', 0)]]), new Map())).toEqual([]);
  });

  it('sums per salesperson', () => {
    const t = carriedByStaff(carriedChanges(locked, new Map([
      ['A', order('A', 's1', 337_500, { latex: 2 }, 100_000)],
      ['C', order('C', 's2', 100_000)],
      ['D', order('D', 's2', 90_000)],
    ])));
    expect(t.get('s1')).toMatchObject({ goodsCenti: 37_500 - 200_000, excludedCenti: 50_000, kpiUnits: { latex: 1 } });
    expect(t.get('s1')?.changes.map((c) => c.docNo)).toEqual(['A', 'B']);
    expect(t.has('s2'), 'C and D did not move').toBe(false);
  });
});

describe('what locking the receiving period records', () => {
  it('each carried order at today\'s figures, a cancelled one at zero', () => {
    const locked = new Map([['A', order('A', 's1', 300_000)], ['B', order('B', 's1', 200_000)], ['C', order('C', 's2', 100_000)]]);
    const today = new Map([['A', order('A', 's1', 337_500)], ['C', order('C', 's3', 100_000)]]);
    const next = carriedBaselines(carriedChanges(locked, today), today);
    expect(next).toEqual([
      order('A', 's1', 337_500),
      order('B', 's1', 0),
      order('C', 's3', 100_000),
    ]);
  });

  it('so the next period carries the cancellation once, not again', () => {
    const p1 = { from: '2026-10-16', to: '2026-11-15', orders: [order('B', 's1', 200_000)] };
    const carried = carriedChanges(baselinesOf([p1]), new Map());
    expect(carried.map((c) => c.goodsCenti), 'P2 takes it back').toEqual([-200_000]);
    const p2 = { from: '2026-11-16', to: '2026-12-15', orders: carriedBaselines(carried, new Map()) };
    expect(carriedChanges(baselinesOf([p1, p2]), new Map()), 'P3 has nothing left to take').toEqual([]);
  });
});
