import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
// Re-import for tsc: the runtime setup (test/setup.ts) loads the matchers, but
// its type augmentation isn't in this tsconfig's program.
import '@testing-library/jest-dom/vitest';

// vitest runs with globals:false, so RTL's automatic cleanup never registers.
afterEach(cleanup);

import type { CommissionReport } from '../../lib/commission-engine';
import type { LockedState, PayoutPeriod } from '../../lib/commission-api';
import { snapshotRows } from '../../lib/commission-snapshot';
import type { SalespersonRevenue } from '../../lib/commission-revenue';

/* The data layer is mocked; the RULES it feeds (splitForRow) run for real. This
   file is about what the SCREEN says given a report — the arithmetic that
   produced it is @2990s/shared/hr-commission, tested where it lives. What is
   worth pinning here is what a component can get wrong on its own: totalling
   the rows, telling an open period from a closed one, surfacing a warning
   instead of a confident number, and never showing a payout it cannot stand
   behind. */
const useCommissionReport = vi.fn();
vi.mock('../../lib/commission-engine', () => ({
  useCommissionReport: (...a: unknown[]) => useCommissionReport(...a),
}));

const closeMutate = vi.fn();
vi.mock('../../lib/commission-api', () => ({
  useClosePayout: () => ({ mutateAsync: closeMutate, isPending: false }),
  useReopenPayout: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

const useCommissionRevenue = vi.fn();
vi.mock('../../lib/commission-revenue-queries', () => ({
  useCommissionRevenue: (...a: unknown[]) => useCommissionRevenue(...a),
}));

import { CommissionTab, type CommissionTabView } from './CommissionTab';

const report = (over: Partial<CommissionReport> = {}): CommissionReport => ({
  from: '2026-08-16',
  to: '2026-09-15',
  config: {
    baseBps: 100,
    personalKpiThresholdCenti: 10_000_000,
    personalKpiBonusBps: 50,
    showroomKpiThresholdCenti: 40_000_000,
    showroomKpiBonusBps: 50,
    overrideBaseBps: 50,
    overrideKpiBonusBps: 50,
    overrideMode: 'showroom',
  },
  warnings: [],
  totalCenti: 565_000,
  carry: null,
  baselines: [],
  showrooms: [
    {
      showroomId: 'kl',
      showroomName: 'Showroom KL',
      showroomGoodsCenti: 30_000_000,
      targetCenti: 40_000_000,
      showroomKpiHit: false,
      rows: [
        {
          staffId: 's1', staffName: 'Seller A', tier: 'sales',
          personalGoodsCenti: 20_000_000,       // RM 200,000
          personalRateBps: 150,
          personalCommissionCenti: 300_000,     // RM 3,000
          overrideRateBps: 0, overrideCommissionCenti: 0,
          itemKpiCenti: 15_000,                 // RM 150
          kpiDetail: [{
            label: 'BF — Bloom fabric', qty: 3, bonusCenti: 5_000, lineCenti: 15_000,
            orders: [
              { docNo: '2990-SO-2608-070', qty: 1, lineCenti: 5_000 },
              { docNo: '2990-SO-2608-068', qty: 1, lineCenti: 5_000 },
              { docNo: '2990-SO-2608-066', qty: 1, lineCenti: 5_000 },
            ],
          }],
          totalCenti: 315_000,
          countsTowardGroup: true, carried: null, orders: [],
        },
        {
          staffId: 's2', staffName: 'Aiman', tier: 'manager',
          personalGoodsCenti: 10_000_000,
          personalRateBps: 100,
          personalCommissionCenti: 100_000,
          overrideRateBps: 50, overrideCommissionCenti: 150_000,
          itemKpiCenti: 0, kpiDetail: [],
          totalCenti: 250_000,
          countsTowardGroup: true, carried: null, orders: [],
        },
      ],
    },
  ],
  ...over,
});

const mockReport = (
  data: CommissionReport | null,
  extra: { closed?: PayoutPeriod | null; locked?: LockedState | null; isLoading?: boolean; error?: unknown } = {},
) => {
  useCommissionReport.mockReturnValue({
    report: data, closed: null, locked: null, isLoading: false, error: null, ...extra,
  });
};

/* Seller A: RM 200,000 goods (nothing excluded) + RM 500 service.
   Aiman: RM 100,000 goods + RM 100 service. */
const REVENUE: Record<string, SalespersonRevenue> = {
  s1: { totalCenti: 20_050_000, goodsCenti: 20_000_000, goodsKnown: true, orders: 4 },
  s2: { totalCenti: 10_010_000, goodsCenti: 10_000_000, goodsKnown: true, orders: 2 },
};

const mockRevenue = (
  byStaff: Record<string, SalespersonRevenue> | null = REVENUE,
  extra: Record<string, unknown> = {},
) => {
  useCommissionRevenue.mockReturnValue({
    data: byStaff
      ? { byStaff: new Map(Object.entries(byStaff)), orders: [], truncated: false }
      : undefined,
    isLoading: false, isFetching: false, error: null, ...extra,
  });
};

/* The tab defaults its period to the CURRENT payout period, 16th to 15th
   (currentPayoutPeriod → Date.now()), while every fixture in this file is the
   16 August – 15 September 2026 period. Left on the real clock, "freezes the
   computed rows when a period is closed" passes only while it really is that
   period — the month version blocked the deploy on 2026-09-01 (Actions run
   33483816568). Pin the clock to the period the fixtures describe. Date only —
   RTL needs the real timers. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-08-20T00:00:00Z'));
  mockRevenue();
  closeMutate.mockReset();
});
afterEach(() => { vi.useRealTimers(); });

describe('CommissionTab', () => {
  it('hands a host page the period on screen for its own controls', () => {
    /* The ERP adds its Excel and PDF export here (owner 2026-12-15). It must
       get what the page shows, totals included, and the POS shows nothing. */
    mockReport(report());
    const seen: CommissionTabView[] = [];
    render(<CommissionTab canManage toolbar={(v) => { seen.push(v); return <button type="button">Export</button>; }} />);
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    const v = seen.at(-1)!;
    expect(v.report.from).toBe('2026-08-16');
    expect(v.closed).toBeNull();
    expect(v.totals.payoutCenti).toBe(565_000);
    expect(v.splits.size).toBe(2);
    cleanup();
    render(<CommissionTab canManage />);
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  });

  it('hands a host page a closed period as it was approved', () => {
    mockReport(report(), {
      closed: {
        id: 'p1', from: '2026-08-16', to: '2026-09-15', revision: 1, status: 'CLOSED',
        engineVersion: 'v5', totalCenti: 565_000, rowCount: 2, rows: snapshotRows(report(), new Map()),
        closedByName: 'Loo', closedAt: '2026-09-16T02:00:00Z',
        reopenedByName: null, reopenedAt: null, reopenReason: null,
      },
    });
    const seen: CommissionTabView[] = [];
    render(<CommissionTab canManage toolbar={(v) => { seen.push(v); return null; }} />);
    expect(seen.at(-1)!.closed?.revision).toBe(1);
    expect(seen.at(-1)!.report.totalCenti).toBe(565_000);
  });

  it('totals every row across the company, not just the first showroom', () => {
    const two = report({
      totalCenti: 620_000,
      showrooms: [
        ...report().showrooms,
        {
          showroomId: 'pj', showroomName: 'Showroom PJ',
          showroomGoodsCenti: 5_000_000, targetCenti: 40_000_000, showroomKpiHit: false,
          rows: [{
            staffId: 's3', staffName: 'Wei', tier: 'sales',
            personalGoodsCenti: 5_000_000, personalRateBps: 100,
            personalCommissionCenti: 50_000, overrideRateBps: 0, overrideCommissionCenti: 0,
            itemKpiCenti: 5_000, kpiDetail: [], totalCenti: 55_000,
            countsTowardGroup: true, carried: null, orders: [],
          }],
        },
      ],
    });
    mockReport(two);
    render(<CommissionTab canManage />);

    expect(screen.getByText('RM 350,000.00')).toBeInTheDocument(); // product sales
    expect(screen.getByText('RM 4,500.00')).toBeInTheDocument();   // revenue commission
    expect(screen.getByText('RM 6,200.00')).toBeInTheDocument();   // total payout
    expect(screen.getByText(/3 salespeople/)).toBeInTheDocument();
  });

  it('shows an open period as recalculating live, and offers to close it', () => {
    mockReport(report());
    render(<CommissionTab canManage />);
    expect(screen.getByText(/Open · recalculates live/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Close period/ })).toBeInTheDocument();
  });

  it('freezes the computed rows when a period is closed', () => {
    /* Commission is computed in the POS, so a bare range would leave the server
       to recompute from inputs it cannot read. What is stored is a record of
       what the approver was looking at. */
    mockReport(report());
    render(<CommissionTab canManage />);
    fireEvent.click(screen.getByRole('button', { name: /Close period/ }));
    expect(closeMutate).toHaveBeenCalledWith(expect.objectContaining({
      from: '2026-08-16', to: '2026-09-15', totalCenti: 565_000,
    }));
    expect((closeMutate.mock.calls[0]![0] as { rows: unknown[] }).rows).toHaveLength(2);
  });

  it('shows a closed period as frozen, and offers to reopen it', () => {
    mockReport(report(), {
      closed: {
        id: 'p1', from: '2026-08-16', to: '2026-09-15', revision: 2, status: 'CLOSED',
        engineVersion: 'v3', totalCenti: 565_000, rowCount: 2, rows: [],
        closedByName: 'Loo', closedAt: '2026-09-01T02:00:00Z',
        reopenedByName: null, reopenedAt: null, reopenReason: null,
      },
    });
    render(<CommissionTab canManage />);
    expect(screen.getByText(/Closed · revision 2/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Reopen period/ })).toBeInTheDocument();
  });

  it('hides every period control from a read-only viewer', () => {
    mockReport(report());
    render(<CommissionTab canManage={false} />);
    // The figures still render — read-only means read, not blank.
    expect(screen.getByText('Seller A')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close period/ })).not.toBeInTheDocument();
  });

  it('explains an empty scheme instead of printing a confident zero', () => {
    mockReport(report({ showrooms: [], totalCenti: 0 }));
    render(<CommissionTab canManage />);
    expect(screen.getByText(/No salesperson is on the commission scheme yet/)).toBeInTheDocument();
  });

  it('surfaces every warning the engine reported', () => {
    /* The engine says WHY a figure may be off rather than shading it — an
       unresolved fabric add-on or a chain mode with no ladder. */
    mockReport(report({ warnings: ['The fabric add-on could not be resolved for 2 item(s)'] }));
    render(<CommissionTab canManage />);
    expect(screen.getByText(/could not be resolved for 2 item/)).toBeInTheDocument();
  });

  it('expands a KPI breakdown whose lines sum to the row figure', () => {
    mockReport(report());
    render(<CommissionTab canManage />);
    expect(screen.queryByText('BF — Bloom fabric')).not.toBeInTheDocument();

    const row = screen.getByText('Seller A').closest('tr')!;
    fireEvent.click(within(row).getByRole('button'));

    expect(screen.getByText('BF — Bloom fabric')).toBeInTheDocument();
    expect(screen.getByText('3 × RM 50.00')).toBeInTheDocument();
  });

  it('names the sales orders a KPI bonus came from', () => {
    /* Loo 2026-08-31: a line reading "12 × RM 50" is not checkable until you can
       see WHICH twelve. */
    mockReport(report());
    render(<CommissionTab canManage />);
    const row = screen.getByText('Seller A').closest('tr')!;
    fireEvent.click(within(row).getByRole('button'));

    /* Scoped to each order's own line: RM 50 appears elsewhere on a busy report,
       and an unscoped match would pass on the wrong cell. */
    for (const docNo of ['2990-SO-2608-070', '2990-SO-2608-068', '2990-SO-2608-066']) {
      const line = screen.getByText(docNo).closest('li')!;
      expect(within(line).getByText('1 × RM 50.00')).toBeInTheDocument();
      expect(within(line).getByText('RM 50.00')).toBeInTheDocument();
    }

    // The per-order amounts add back to the flag's own line (RM 150).
    expect(screen.getAllByText('RM 150.00').length).toBeGreaterThan(0);
  });

  it('lists the orders behind a person\'s line, adding up to it, each opening the order', () => {
    /* Owner 2026-12-10: the KPI list named its orders, but not the orders the
       Products came from. RM 3,000 commission over RM 200,000 = 1.5%. */
    const base = report();
    const seller = base.showrooms[0]!.rows[0]!;
    mockReport({
      ...base,
      showrooms: [{
        ...base.showrooms[0]!,
        rows: [{
          ...seller,
          orders: [
            {
              docNo: '2990-SO-2608-071', soDate: '2026-08-30', productsCenti: 12_000_000, serviceCenti: 30_000,
              kpiItemCenti: 0, totalCenti: 12_030_000, kpiUnits: 0, kpiEarnedCenti: 0, commissionCenti: 180_000, carried: null,
            },
            {
              docNo: '2990-SO-2608-069', soDate: '2026-08-21', productsCenti: 8_000_000, serviceCenti: 20_000,
              kpiItemCenti: 50_000, totalCenti: 8_070_000, kpiUnits: 3, kpiEarnedCenti: 15_000, commissionCenti: 120_000, carried: null,
            },
          ],
        }, base.showrooms[0]!.rows[1]!],
      }],
    });
    render(<CommissionTab canManage />);
    expect(screen.queryByText('2990-SO-2608-071')).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByText('Seller A').closest('tr')!).getByRole('button'));

    const first = screen.getByText('2990-SO-2608-071').closest('tr')!;
    expect(within(first).getByText('RM 120,000.00')).toBeInTheDocument();
    // Revenue commission, and the same as its pay: it earned no KPI amount.
    expect(within(first).getAllByText('RM 1,800.00')).toHaveLength(2);
    expect(screen.getByRole('link', { name: '2990-SO-2608-071' })).toHaveAttribute('href', expect.stringContaining('2990-SO-2608-071'));

    const second = screen.getByText('2990-SO-2608-069').closest('tr')!;
    expect(within(second).getByText('RM 500.00')).toBeInTheDocument();
    // Three KPI items on one order, each counted once.
    expect(within(second).getByText(/3 KPI items/)).toBeInTheDocument();
    // Commission + KPI earned: RM 1,200 + RM 150.
    expect(within(second).getByText('RM 1,350.00')).toBeInTheDocument();

    const total = screen.getByText('Total of 2 orders').closest('tr')!;
    expect(within(total).getByText('RM 200,000.00')).toBeInTheDocument();
    expect(within(total).getByText('RM 3,000.00')).toBeInTheDocument();
    expect(within(total).getByText('RM 3,150.00')).toBeInTheDocument();
  });

  it('keeps the revenue totals when a listed person sold nothing this period', () => {
    /* A person on the scheme with no orders has no entry in the fold. Read as
       unknown, they blanked Total revenue for everyone (seen 2026-12-10). */
    const base = report();
    const idle = {
      ...base.showrooms[0]!.rows[0]!, staffId: 's3', staffName: 'Idle Seller', personalGoodsCenti: 0,
      personalCommissionCenti: 0, itemKpiCenti: 0, kpiDetail: [], totalCenti: 0,
    };
    mockReport({ ...base, showrooms: [{ ...base.showrooms[0]!, rows: [...base.showrooms[0]!.rows, idle] }] });
    render(<CommissionTab canManage />);
    // RM 200,500 + RM 100,100: both sellers' orders, nothing from the idle one.
    expect(screen.getAllByText('RM 300,600.00').length).toBeGreaterThan(0);
    const idleRow = screen.getByText('Idle Seller').closest('tr')!;
    expect(within(idleRow).queryByText('revenue n/a')).not.toBeInTheDocument();
  });

  it('says which quantity tier lifted a KPI amount, and the base it replaced', () => {
    /* Owner 2026-11-15: every order pays the step the period's count reached, so
       "12 × RM 60" must say why it is not the rule's RM 40. */
    const base = report();
    const scarlett = base.showrooms[0]!.rows[0]!;
    mockReport(report({
      showrooms: [{
        ...base.showrooms[0]!,
        rows: [{
          ...scarlett,
          itemKpiCenti: 72_000,
          kpiDetail: [{
            label: 'EMBRACE', qty: 12, bonusCenti: 6_000, lineCenti: 72_000,
            tier: { aboveQty: 10, baseBonusCenti: 4_000 },
            orders: Array.from({ length: 12 }, (_, i) => ({ docNo: `2990-SO-2611-${String(i + 1).padStart(3, '0')}`, qty: 1, lineCenti: 6_000 })),
          }],
        }],
      }],
    }));
    render(<CommissionTab canManage />);
    fireEvent.click(within(screen.getByText('Seller A').closest('tr')!).getByRole('button'));
    expect(screen.getByText('12 × RM 60.00', { selector: 'div > span' })).toBeInTheDocument();
    expect(screen.getByText('more than 10 orders · base RM 40.00')).toBeInTheDocument();
  });

  it('shows a closed period as it was approved, not as it is today', () => {
    /* After the close a change to its orders is paid in the next period, so the
       closed one must not move as well. Live, Seller A now earns RM 3,000; the
       approved figure was RM 2,500. */
    const approved = report();
    approved.showrooms[0]!.rows[0]!.personalCommissionCenti = 250_000;
    mockReport(report(), {
      closed: {
        id: 'p1', from: '2026-08-16', to: '2026-09-15', revision: 1, status: 'CLOSED',
        engineVersion: 'v5', totalCenti: 515_000, rowCount: 2, rows: snapshotRows(approved, new Map()),
        closedByName: 'Loo', closedAt: '2026-09-16T02:00:00Z',
        reopenedByName: null, reopenedAt: null, reopenReason: null,
      },
    });
    render(<CommissionTab canManage />);
    expect(screen.getAllByText('RM 2,500.00').length).toBeGreaterThan(0);
    expect(screen.queryByText('RM 3,000.00')).not.toBeInTheDocument();
  });

  it('names the changes a closed period paid as coming from earlier periods', () => {
    const approved = report();
    const change = { docNo: '2990-SO-2608-001', staffId: approved.showrooms[0]!.rows[0]!.staffId, kind: 'removed' as const, goodsCenti: -500_000, excludedCenti: 0, kpiUnits: {} };
    approved.showrooms[0]!.rows[0]!.carried = { goodsCenti: -500_000, excludedCenti: 0, kpiUnits: {}, changes: [change] };
    mockReport(report(), {
      closed: {
        id: 'p1', from: '2026-08-16', to: '2026-09-15', revision: 1, status: 'CLOSED',
        engineVersion: 'v5', totalCenti: 515_000, rowCount: 2, rows: snapshotRows(approved, new Map()),
        closedByName: 'Loo', closedAt: '2026-09-16T02:00:00Z',
        reopenedByName: null, reopenedAt: null, reopenReason: null,
      },
    });
    render(<CommissionTab canManage />);
    expect(screen.getByRole('heading', { name: 'Changes paid from earlier closed periods' })).toBeInTheDocument();
    expect(screen.queryByText('Changes since the last close')).not.toBeInTheDocument();
    expect(screen.getByText('2990-SO-2608-001')).toBeInTheDocument();
  });

  it('sends what each order put into the payout with the close', () => {
    const orders = [{ docNo: '2990-SO-2608-070', staffId: 's1', goodsCenti: 1_000_000, excludedCenti: 0, kpiUnits: { k: 1 } }];
    mockReport(report({ baselines: orders }));
    render(<CommissionTab canManage />);
    fireEvent.click(screen.getByRole('button', { name: /Close period/ }));
    expect(closeMutate).toHaveBeenCalledWith(expect.objectContaining({
      orders,
      rows: expect.arrayContaining([expect.objectContaining({
        staffId: 's1', split: { serviceCenti: 50_000, kpiCenti: 0, totalCenti: 20_050_000, mismatch: false },
      })]),
    }));
  });

  it('shows a closed period\'s revenue split as closed, not folded from today\'s orders', () => {
    /* After the close s1 sold more and s2's orders changed; the close stored
       s1's split only (s2 stands for a row closed before splits were kept). */
    mockRevenue({
      s1: { totalCenti: 30_050_000, goodsCenti: 30_000_000, goodsKnown: true, orders: 6 },
      s2: { totalCenti: 10_010_000, goodsCenti: 10_000_000, goodsKnown: true, orders: 2 },
    });
    const stored = snapshotRows(report(), new Map([['s1', { productsCenti: 20_000_000, serviceCenti: 50_000, kpiCenti: 0, totalCenti: 20_050_000, mismatch: false }]]));
    useCommissionReport.mockReturnValue({
      report: report(), locked: null, isLoading: false, error: null,
      closed: {
        id: 'p1', from: '2026-08-16', to: '2026-09-15', revision: 1, status: 'CLOSED',
        engineVersion: 'v5', totalCenti: 515_000, rowCount: 2, rows: stored,
        closedByName: 'Loo', closedAt: '2026-09-16T02:00:00Z',
        reopenedByName: null, reopenedAt: null, reopenReason: null,
      },
    });
    render(<CommissionTab canManage />);
    const s1 = screen.getAllByText('Seller A')[0]!.closest('tr')!;
    expect(within(s1).getByText('RM 200,500.00')).toBeInTheDocument();
    expect(screen.queryByText('RM 300,500.00')).not.toBeInTheDocument();
    const s2 = screen.getByText('Aiman').closest('tr')!;
    expect(within(s2).queryByText('RM 100,100.00')).not.toBeInTheDocument();
  });

  it('closes periods in order, and says which one is next', () => {
    mockReport(report(), {
      locked: { landsOn: '2026-07-16', locks: [{ from: '2026-06-16', to: '2026-07-15' }], readFrom: '2026-06-16', readTo: '2026-07-15', baselines: [] },
    });
    render(<CommissionTab canManage />);
    expect(screen.getByRole('button', { name: /Close period/ })).toBeDisabled();
    expect(screen.getByText(/the next one starts on 2026-07-16/)).toBeInTheDocument();
  });

  it('lists the orders of closed periods that changed after the close', () => {
    mockReport(report({
      carry: {
        landsOn: '2026-08-16',
        changes: [{ docNo: '2990-SO-2608-001', staffId: 's1', kind: 'removed', goodsCenti: -500_000, excludedCenti: 0, kpiUnits: {} }],
      },
    }));
    render(<CommissionTab canManage />);
    const line = screen.getByText('2990-SO-2608-001').closest('tr')!;
    expect(within(line).getByText('Taken back')).toBeInTheDocument();
    expect(within(line).getByText('-RM 5,000.00')).toBeInTheDocument();
  });

  it('says so when no order of a closed period changed', () => {
    mockReport(report({ carry: { landsOn: '2026-08-16', changes: [] } }));
    render(<CommissionTab canManage />);
    expect(screen.getByText(/No order of a closed period has changed/)).toBeInTheDocument();
  });

  it('shows the group total against the showroom target, and who is left out of it', () => {
    const base = report();
    mockReport(report({
      showrooms: [{
        ...base.showrooms[0]!,
        targetCenti: 30_000_000,
        rows: [{ ...base.showrooms[0]!.rows[0]!, countsTowardGroup: false }, base.showrooms[0]!.rows[1]!],
      }],
    }));
    render(<CommissionTab canManage />);
    expect(screen.getByText(/of target RM 300,000.00/)).toBeInTheDocument();
    expect(within(screen.getByText('Seller A').closest('tr')!).getByText('not in group sales')).toBeInTheDocument();
  });

  it('refuses to calculate an inverted date range', () => {
    mockReport(report());
    render(<CommissionTab canManage />);
    fireEvent.change(screen.getByLabelText(/From \(SO date\)/), { target: { value: '2026-12-31' } });
    expect(screen.getByText(/the range is empty/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Calculate/ })).toBeDisabled();
  });
});

describe('CommissionTab — the revenue split', () => {
  it('shows the four revenue lines Loo named', () => {
    mockReport(report());
    render(<CommissionTab canManage />);
    expect(screen.getByText('Products sales revenue')).toBeInTheDocument();
    expect(screen.getByText('Service sales revenue')).toBeInTheDocument();
    expect(screen.getByText('KPI item sales revenue')).toBeInTheDocument();
    /* "Total revenue" also appears in the explanatory note below the tables, so
       this asserts presence rather than uniqueness. */
    expect(screen.getAllByText('Total revenue').length).toBeGreaterThan(0);
  });

  it('derives service and KPI revenue around the engine base', () => {
    mockReport(report());
    render(<CommissionTab canManage />);
    // Service = (20,050,000 − 20,000,000) + (10,010,000 − 10,000,000) = RM 600.
    expect(screen.getByText('RM 600.00')).toBeInTheDocument();
    // Total revenue = 20,050,000 + 10,010,000 centi = RM 300,600.
    expect(screen.getByText('RM 300,600.00')).toBeInTheDocument();
  });

  it('reports KPI item REVENUE separately from the KPI amount EARNED', () => {
    /* Seller A sold RM 200,175 of goods but the engine paid on RM 200,000 — the
       RM 175 add-on was excluded because it earned a fixed amount instead. That
       RM 175 is the KPI item REVENUE; the RM 150 she was paid for it is a
       different column, and deliberately a different number here. */
    mockRevenue({
      s1: { totalCenti: 20_067_500, goodsCenti: 20_017_500, goodsKnown: true, orders: 4 },
      s2: { totalCenti: 10_012_500, goodsCenti: 10_002_500, goodsKnown: true, orders: 2 },
    });
    mockReport(report());
    render(<CommissionTab canManage />);
    expect(screen.getByText('RM 175.00')).toBeInTheDocument(); // her row
    expect(screen.getByText('RM 200.00')).toBeInTheDocument(); // company tile (hers + RM 25)
    expect(screen.getAllByText('RM 150.00').length).toBeGreaterThan(0); // earned
  });

  it('hides the split rather than showing a wrong number when it cannot reconcile', () => {
    mockRevenue({
      ...REVENUE,
      s1: { totalCenti: 100, goodsCenti: 100, goodsKnown: true, orders: 1 },
    });
    mockReport(report());
    render(<CommissionTab canManage />);

    expect(screen.getByText(/Revenue split unavailable for 1 of 2/)).toBeInTheDocument();
    expect(screen.getByText('revenue n/a')).toBeInTheDocument();
    // The PAYOUT half is untouched — those are the engine's figures.
    expect(screen.getByText('RM 3,000.00')).toBeInTheDocument();
    expect(screen.getByText('RM 5,650.00')).toBeInTheDocument();
  });

  it('keeps Total revenue when only the finance-gated columns are missing', () => {
    // A non-finance viewer loses the per-category buckets but still gets every
    // order's total, so the two halves must fail independently.
    mockRevenue({
      s1: { totalCenti: 20_050_000, goodsCenti: 0, goodsKnown: false, orders: 4 },
      s2: { totalCenti: 10_010_000, goodsCenti: 0, goodsKnown: false, orders: 2 },
    });
    mockReport(report());
    render(<CommissionTab canManage />);

    expect(screen.getByText('RM 300,600.00')).toBeInTheDocument();
    expect(screen.queryByText(/Revenue split unavailable/)).not.toBeInTheDocument();
  });

  it('renders the payout in full when the revenue fold fails outright', () => {
    mockRevenue(null, { error: new Error('500 : {"error":"load_failed"}') });
    mockReport(report());
    render(<CommissionTab canManage />);

    expect(screen.getByText(/The revenue split could not be loaded/)).toBeInTheDocument();
    expect(screen.getByText('RM 5,650.00')).toBeInTheDocument();
  });
});

/* Owner 2026-12-23: every listed order shows how much came off and why. */
describe('delivery fees not collected', () => {
  const withFee = () => {
    const r = report();
    r.showrooms[0]!.rows[0]!.orders = [{
      docNo: '2990-SO-2612-074', soDate: '2026-12-13', productsCenti: 386_500, serviceCenti: 25_000, kpiItemCenti: 0,
      totalCenti: 411_500, kpiUnits: 0, kpiEarnedCenti: 0, commissionCenti: 5_797, carried: null,
      deliveryFee: { centi: 25_000, reason: 'Delivery fee not collected' },
    }];
    return r;
  };

  it('lists the order, its salesperson, the reason and the figures before and after', () => {
    mockReport(withFee());
    render(<CommissionTab canManage />);
    const card = screen.getByText('Delivery fee deductions').closest('div')!.parentElement!;
    const row = within(card).getByText('2990-SO-2612-074').closest('tr')!;
    expect(row).toHaveTextContent('Seller A');
    expect(row).toHaveTextContent('Delivery fee not collected');
    expect(row).toHaveTextContent(/4,115\.00.*-RM\s?250\.00.*3,865\.00/);
  });

  it('shows nothing on a period without one', () => {
    mockReport(report());
    render(<CommissionTab canManage />);
    expect(screen.queryByText('Delivery fee deductions')).toBeNull();
  });
});
