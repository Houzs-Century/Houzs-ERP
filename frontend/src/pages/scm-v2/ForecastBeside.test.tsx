/* Actual beside the forecast on the Forecast P&L's Actual (owner 2026-12-22: 「我发现我有一点难做actual pnl 和 forecast
   PNL compare，especially month-by-month，第二点就是因为我看你需要看actual pnl 来做forecast actual pnl的reference / 还有就是
   我希望可以by supplier 去填purchase，就像hookka 这样」, then 「做」 to the picture of it). Pinned on a made-up server:
     • By month, each month gone by is its Actual (the P&L's), the forecast kept for it (rebuilt where none was kept) and
       Actual less the forecast; a month with no forecast its Actual alone; this month's Actual so far beside its forecast,
       which is still typed in; the months ahead as they were; the Total adds up the months from this one on;
     • what Actual holds on no line of the forecast has a row of its own, an estimate is shaded and says so, a figure gone by
       says where it comes from and opens what was booked;
     • a purchase line goes by supplier as billed, the rest of the line Other, beside the suppliers as forecast;
     • how the sales were worked out beside the orders each month took and the sales booked;
     • a department's Actual is its page on the Department P&L, its HQ teams' pay too;
     • the switch Actual beside, kept in the address; Whole shows the forecast alone; a read that fails says so and the
       forecast still shows.
   The forecast's own arithmetic is ForecastActualDepartments.test.tsx; the columns and a month of Actual are
   forecastCompare.test.ts. */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { DepartmentView, DeptNode } from '../../vendor/scm/lib/department-queries';
import type { ActualPnl, ForecastActualDepartmentsResponse, ForecastKeptMonth, ForecastKeptResponse, ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import type { AutoInputs, AutoRevenueMonth } from '../../vendor/shared/forecast-auto';
import type { DepartmentFigures, ForecastLine, SupplierPurchases, TypedMark } from '../../vendor/shared/forecast-pnl';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 1 }));
const auth = { write: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));

import { ForecastPnl } from './ForecastPnl';
import { cellAt, figures, row, rowIds } from './forecastTable.testutil';
import s from './reports/FinanceGrid.module.css';

const ACCOUNTS: ForecastResponse['accounts'] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0003'] },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
];
const INPUTS: AutoInputs = {
  current: '2026-12', remainingFraction: 0.5, window: ['2026-09', '2026-10', '2026-11'], horizon: ['2026-12', '2027-01'],
  history: {
    revenueByOrderMonth: [{ month: '2026-09', orderMonth: '2026-09', sen: 5_000_000 }], ordersByMonth: { '2026-09': 10_000_000 }, poolOwedAtStart: {}, lagSen: { '1': 1 },
    openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
  },
  newOrders: { '2026-12': 10_000_000, '2027-01': 10_000_000 }, newOrdersFrom: 'average',
  profile: { salesWeights: { '500-0003': 1 }, bp: { '601-0003': 6000 }, averageSen: { '900-S001': 1_000_000 } },
};
const SUPPLIERS: ForecastResponse['supplierList'] = [
  { id: 'sup-a', code: '400-A001', name: 'Alpha Trading', active: true, recent: ['601-0003'] },
  { id: 'sup-b', code: '400-B001', name: 'Beta Supplies', active: false, recent: [] },
];
const placed = (...codes: string[]) => codes.map((code) => ({ kind: 'account' as const, code }));
const STORED: ForecastResponse = {
  months: {}, accounts: ACCOUNTS, supplierList: SUPPLIERS, sellsAtFairs: false, auto: { ok: true, inputs: INPUTS },
  layout: { stored: true, blocks: { tradingIncome: placed('500-0003'), costOfSales: placed('601-0003'), expenses: placed('900-S001') } },
};
const SPLIT: ForecastActualDepartmentsResponse = {
  departments: {
    months: ['2026-09', '2026-10', '2026-11'], selling: 'exhibition', service: [],
    columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'ga', label: 'G&A' }],
    lines: { '500-0003': { exhibition: 4_000_000 }, '601-0003': { exhibition: 2_400_000 }, '900-S001': { ga: 1_000_000 } },
    homes: { '500-0003': 'exhibition', '601-0003': 'exhibition', '900-S001': 'ga' },
    between: [],
  },
  teams: [{ key: 'team:FINANCE', label: 'Finance team · salary, EPF', code: '900-S001', averageSen: 300_000 }],
};

type Line = ForecastLine & TypedMark;
const line = (code: string, block: Line['block'], amountSen: number, bySupplier: Line['bySupplier'] = []): Line => {
  const a = ACCOUNTS.find((x) => x.code === code)!;
  return { code, name: a.name, section: a.section, block, amountSen, bp: null, basisSen: 0, keyed: 'average', bySupplier, typed: null, systemSen: amountSen };
};
const totalsOf = (sales: number, cost: number, pay: number) => ({
  tradingIncomeSen: sales, costOfSalesSen: cost, grossProfitSen: sales - cost, otherIncomeSen: 0, expensesSen: pay, betweenSen: 0,
  profitBeforeTaxSen: sales - cost - pay, taxationSen: 0, netProfitSen: sales - cost - pay,
});
const kept = (month: string, keptOn: string, rebuilt: boolean, sales: number, newOrders: number): ForecastKeptMonth => {
  const cost = sales * 0.6;
  const bought = [{ supplierId: 'sup-a', amountSen: cost / 2, bp: null, keyed: 'share' as const, shareSen: cost / 2 }, { supplierId: 'other', amountSen: cost / 2, bp: null, keyed: 'share' as const, shareSen: cost / 2 }];
  const lines = [line('500-0003', 'tradingIncome', sales), line('601-0003', 'costOfSales', cost, bought), line('900-S001', 'expenses', 1_000_000)];
  const dept = (key: string, label: string, ls: Line[], t: ReturnType<typeof totalsOf>): DepartmentFigures => ({ key, label, fairs: [], lines: ls, figures: [], between: [], totals: t });
  const revenue: AutoRevenueMonth = {
    month, newOrdersSen: newOrders, newOrdersTyped: false, depositBp: 5000, depositTyped: false, undatedBp: 0, undatedTyped: false,
    depositSen: newOrders / 2, bookedSen: 0, datedSen: sales - newOrders / 2, undatedSen: 0, newOrdersBalanceSen: 0, revenueSen: sales,
  };
  return {
    month, keptOn, rebuilt, revenue,
    figures: {
      baseSen: sales,
      total: { salesSen: sales, events: 0, estimated: 0, fairs: [], lines, figures: [], totals: totalsOf(sales, cost, 1_000_000) },
      departments: [
        dept('exhibition', 'Exhibition', lines.slice(0, 2), totalsOf(sales, cost, 0)),
        dept('ga', 'G&A', lines.slice(2), totalsOf(0, 0, 1_000_000)),
      ],
    },
  };
};
const KEPT: ForecastKeptResponse = {
  from: '2026-09', to: '2026-12',
  months: [kept('2026-10', '2026-12-22', true, 8_000_000, 12_000_000), kept('2026-11', '2026-11-01', false, 9_000_000, 11_000_000)],
  newOrders: { '2026-09': 9_000_000, '2026-10': 13_000_000, '2026-11': 10_500_000, '2026-12': 4_000_000 },
};
const BOUGHT: SupplierPurchases = {
  months: ['2026-09', '2026-10', '2026-11', '2026-12'],
  lines: { '601-0003': { 'sup-a': { '2026-10': 3_000_000, '2026-11': 5_000_000, '2026-12': 1_000_000 }, 'sup-b': { '2026-09': 4_200_000 } } },
};

const pnl = (sales: number, cost: number, pay: number, extra: ActualPnl['expenses'] = [], estimates: ActualPnl['estimates'] = []): ActualPnl => {
  const expenses = [...(pay !== 0 ? [{ code: '900-S001', name: 'SALARY', amountSen: pay }] : []), ...extra];
  const paid = expenses.reduce((x, l) => x + l.amountSen, 0);
  return {
    tradingIncome: [{ code: '500-0003', name: 'SALES OF SOFA', amountSen: sales }], costOfSales: [{ code: '601-0003', name: 'PURCHASE OF SOFA', amountSen: cost }],
    otherIncome: [], expenses, taxation: [],
    totals: { tradingIncomeSen: sales, costOfSalesSen: cost, grossProfitSen: sales - cost, otherIncomeSen: 0, expensesSen: paid, profitBeforeTaxSen: sales - cost - paid, taxationSen: 0, netProfitSen: sales - cost - paid },
    estimates,
  };
};
const PNL: Record<string, ActualPnl> = {
  '2026-09-01': pnl(7_000_000, 4_200_000, 900_000, [{ code: '900-Z999', name: 'OLD ACCOUNT', amountSen: 50_000 }]),
  '2026-10-01': pnl(8_500_000, 5_000_000, 1_000_000),
  '2026-11-01': pnl(9_500_000, 5_700_000, 1_200_000, [], [{ code: '900-S001', name: 'SALARY', ym: '2026-11', sen: 200_000, fromYm: '2026-10', partly: true, release: null }]),
  '2026-12-01': pnl(3_000_000, 2_000_000, 0),
};

const node = (n: Pick<DeptNode, 'id' | 'label'> & Partial<DeptNode>): DeptNode => ({ kind: 'account', amountSen: 0, pct: null, children: [], ...n });
const GA: DepartmentView = {
  from: '2026-09-01', to: '2026-12-31', dept: 'ga', label: 'G&A', months: ['2026-09', '2026-10', '2026-11', '2026-12'], basis: 'actual',
  rates: {} as DepartmentView['rates'], selling: 'exhibition', orders: null, merchandiseAccounts: [], rebateRules: null, logisticsProblem: null,
  releaseEstimate: null, commissionBills: false, commissionStandIn: null, boothSetup: null, showrooms: null, betweenRows: [],
  perMonth: ['2026-09', '2026-10', '2026-11', '2026-12'].map((month, i) => ({
    month, salesSen: 0, costOfSalesSen: 0, grossSen: 0, otherIncomeSen: 0, expensesSen: [400_000, 450_000, 480_000, 0][i]!, taxationSen: 0,
    betweenSen: [300_000, 300_000, 300_000, 100_000][i]!, baseSen: 0, netSen: [-100_000, -150_000, -180_000, 100_000][i]!,
  })),
  tree: {
    tradingIncome: [], costOfSales: [], otherIncome: [], taxation: [],
    expenses: [
      node({ id: 'team:FINANCE', key: 'team:FINANCE', label: 'Finance', code: '900-S001', cells: { '2026-09': 150_000, '2026-10': 200_000, '2026-11': 230_000 } }),
      node({ id: 'a:900-S001', label: 'SALARY', code: '900-S001', cells: { '2026-09': 250_000, '2026-10': 250_000, '2026-11': 250_000 } }),
    ],
  },
  between: [node({ id: 'charge:ga', label: 'G&A share', cells: { '2026-09': 300_000, '2026-10': 300_000, '2026-11': 300_000, '2026-12': 100_000 } })],
  estimated: { 'team:FINANCE': { '2026-11': 30_000 } },
  teams: [{ team: 'FINANCE', label: 'Finance', lines: [{ lineId: 'l1', day: '2026-11-28', accountCode: '900-S001', notes: 'Finance', amountSen: 200_000 }] }],
};

let asked: string[];
let fail: string | null;
let split: ForecastActualDepartmentsResponse;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T04:00:00Z'));
  auth.write = true;
  asked = [];
  fail = null;
  split = SPLIT;
  window.localStorage.clear();
  fetched.mockReset();
  fetched.mockImplementation((path: string) => {
    asked.push(path);
    if (fail && path.startsWith(fail)) return Promise.reject(new Error('the server is away'));
    if (path === '/accounting/forecast') return Promise.resolve(STORED);
    if (path === '/accounting/forecast/actual-departments') return Promise.resolve(split);
    const range = /^\/accounting\/forecast\/(kept|bought)\?from=(\d{4}-\d{2})&to=(\d{4}-\d{2})$/.exec(path);
    if (range) {
      const [, what, from, to] = range as unknown as [string, string, string, string];
      const within = (m: string) => m >= from && m <= to;
      if (what === 'bought') return Promise.resolve({ ...BOUGHT, months: BOUGHT.months.filter(within) });
      return Promise.resolve({ from, to, months: KEPT.months.filter((k) => within(k.month)), newOrders: Object.fromEntries(Object.entries(KEPT.newOrders).filter(([m]) => within(m))) });
    }
    const month = /^\/accounting\/reports\/pnl\?from=(\d{4}-\d{2}-01)&to=\d{4}-\d{2}-\d{2}$/.exec(path)?.[1];
    if (month && month in PNL) return Promise.resolve(PNL[month]);
    if (path === '/acc-events/departments/dept?d=ga&dbasis=actual&from=2026-09-01&to=2026-12-31') return Promise.resolve(GA);
    if (path.startsWith('/acc-events/departments/lines?')) {
      return Promise.resolve({ lines: [{ id: 'e1', day: '2026-10-31', month: '2026-10', ref: 'JE-1', accountCode: '900-S001', accountName: 'SALARY', text: 'October pay', source: 'ledger', sen: 1_000_000 }], totalSen: 1_000_000, releaseEstimate: null });
    }
    return Promise.reject(new Error(`unexpected read ${path}`));
  });
  return () => { vi.useRealTimers(); };
});

const draw = (search = '') => render(
  <MemoryRouter initialEntries={[`/scm/forecast${search}`]}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><ForecastPnl /></QueryClientProvider>
  </MemoryRouter>,
);
const settled = async () => { await waitFor(() => expect(screen.queryByText('Reading Actual for the months beside the forecast…')).toBeNull()); };
const open = async (search = '') => {
  draw(search);
  await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
  await waitFor(() => expect(cellAt('acc:500-0003', 'A:2026-10')).toBeTruthy());
  await settled();
};
const heads = () => screen.getAllByRole('columnheader').map((h) => h.textContent);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const toggle = () => fireEvent.click(screen.getByRole('switch', { name: 'Actual beside' }));

const panels = () => screen.queryAllByRole('region', { name: /^Lines of/ }).map((p) => p.textContent);
const ESTIMATED = "Includes an estimate, not posted: the payroll teams with nothing recorded yet show last month's amount (Nov 2026: 2,000.00, Oct 2026's amount).";
const REBUILT = 'Rebuilt as at 2026/10/01: worked out from the books and the orders as they stood that day, nothing typed.';
const KEPT_ON = 'The forecast as it stood on 2026/11/01, kept that day.';
const HEADS = [
  'Account', 'TotalDec 2026 – Jan 2027', 'Sep 2026', 'Oct 2026', 'Nov 2026', 'Dec 2026', 'Jan 2027Auto',
  'Actual', 'Actual', 'Forecastrebuilt', 'Difference', 'Actual', 'Forecastkept 2026/11/01', 'Difference', 'Actualto 2026/12/21', 'ForecastAuto', 'Difference',
];
const ALONE = ['Account', 'TotalDec 2026 – Jan 2027', 'Dec 2026Auto', 'Jan 2027Auto'];
const AT = ['T', 'A:2026-09', 'A:2026-10', '2026-10', 'D:2026-10', 'A:2026-11', '2026-11', 'D:2026-11', 'A:2026-12', '2026-12', 'D:2026-12', '2027-01'];

describe('Actual beside the forecast, By month', () => {
  test('each month gone by is its Actual, its forecast as kept and the difference; one with no forecast its Actual alone; this month so far beside its forecast', async () => {
    await open();
    expect(heads()).toEqual(HEADS);
    expect(row('acc:500-0003').querySelectorAll('td[data-col]')[1]!.getAttribute('data-col')).toBe('T');
    expect(figures('acc:500-0003')).toEqual([
      '150,000.00', '70,000.00', '85,000.00', '80,000.00', '5,000.00', '95,000.00', '90,000.00', '5,000.00', '30,000.00', '50,000.00', '(20,000.00)', '100,000.00',
    ]);
    expect(figures('acc:601-0003')).toEqual([
      '90,000.00', '42,000.00', '50,000.00', '48,000.00', '2,000.00', '57,000.00', '54,000.00', '3,000.00', '20,000.00', '30,000.00', '(10,000.00)', '60,000.00',
    ]);
    expect(figures('net')).toEqual(['40,000.00', '18,500.00', '25,000.00', '22,000.00', '3,000.00', '26,000.00', '26,000.00', '', '10,000.00', '10,000.00', '', '30,000.00']);
    expect([cellAt('acc:500-0003', '2026-10').title, cellAt('acc:500-0003', '2026-11').title, cellAt('acc:500-0003', 'D:2026-11').title])
      .toEqual([REBUILT, KEPT_ON, 'Actual less the forecast.']);
  });

  test('only this month and the months ahead are typed in; nothing gone by has a box', async () => {
    await open();
    for (const m of ['2026-12', '2027-01']) expect(screen.getByLabelText(`${m} 900-S001 amount`)).toBeTruthy();
    expect(screen.queryAllByLabelText(/^2026-(09|10|11) /)).toEqual([]);
    for (const key of AT.slice(1, 9)) expect(cellAt('acc:900-S001', key).querySelector('input'), key).toBeNull();
    expect(screen.getByRole('button', { name: 'Where SALARY, Dec 2026 · Forecast comes from' })).toBeTruthy();
  });

  test('what Actual holds on no line of the forecast has its own row; an estimate is shaded and says so; a figure gone by opens what was booked', async () => {
    await open();
    expect(row('others:expenses').textContent).toMatch(/^Not on a forecast line/);
    expect(figures('others:expenses')).toEqual(['', '500.00', '', '', '', '', '', '', '', '', '', '']);
    expect(figures('total:expenses').slice(1, 2)).toEqual(['9,500.00']);
    const estimated = cellAt('acc:900-S001', 'A:2026-11');
    expect([estimated.title, estimated.classList.contains(s.estimate!)]).toEqual([ESTIMATED, true]);
    expect(cellAt('acc:900-S001', 'A:2026-10').classList.contains(s.estimate!)).toBe(false);
    fireEvent.click(within(cellAt('acc:900-S001', 'A:2026-10')).getByRole('button'));
    expect(await screen.findByText('October pay')).toBeTruthy();
    expect(asked.at(-1)).toBe('/acc-events/departments/lines?view=all&dbasis=actual&from=2026-10-01&to=2026-10-31&block=expenses&d=all&keys=900-S001');
    expect(within(cellAt('acc:900-S001', '2026-10')).queryByRole('button')).toBeNull();
    expect(within(cellAt('acc:900-S001', 'D:2026-10')).queryByRole('button')).toBeNull();
  });

  test('a purchase line goes by supplier as billed, the rest of the line Other, beside the suppliers as forecast', async () => {
    await open();
    press('Show the suppliers of 601-0003');
    expect(rowIds().filter((id) => id.startsWith('sup:'))).toEqual(['sup:601-0003:sup-a', 'sup:601-0003:sup-b', 'sup:601-0003:other', 'sup:601-0003:add']);
    expect(row('sup:601-0003:sup-b').textContent).toMatch(/^Beta Supplies/);
    expect(figures('sup:601-0003:sup-a')).toEqual(['', '', '30,000.00', '24,000.00', '6,000.00', '50,000.00', '27,000.00', '23,000.00', '10,000.00', '', '', '']);
    expect(figures('sup:601-0003:sup-b').slice(0, 3)).toEqual(['', '42,000.00', '']);
    expect(figures('sup:601-0003:other')).toEqual(['', '', '20,000.00', '24,000.00', '(4,000.00)', '7,000.00', '27,000.00', '(20,000.00)', '10,000.00', '', '', '']);
    expect(figures('acc:601-0003').slice(8, 11)).toEqual(['20,000.00', '30,000.00', '(10,000.00)']);
    expect([cellAt('sup:601-0003:sup-a', 'A:2026-10').title, cellAt('sup:601-0003:other', 'A:2026-10').title])
      .toEqual(['What it billed the line this month.', 'The rest of the line: what no supplier billed (a journal, the stock).']);
    expect(cellAt('sup:601-0003:sup-b', '2026-10').title).toBe('');
  });

  test('how the sales were worked out, beside the orders each month took and the sales booked', async () => {
    await open();
    expect(figures('auto:new-orders')).toEqual([
      '200,000.00', '90,000.00', '130,000.00', '120,000.00', '10,000.00', '105,000.00', '110,000.00', '(5,000.00)', '40,000.00', '100,000.00', '(60,000.00)', '100,000.00',
    ]);
    expect(figures('auto:deposit-rate')).toEqual(['', '', '', '50.0%', '', '', '50.0%', '', '', '50.0%', '', '50.0%']);
    expect(figures('total:auto').slice(1, 5)).toEqual(['70,000.00', '85,000.00', '80,000.00', '5,000.00']);
    expect([cellAt('auto:new-orders', 'A:2026-10').title, cellAt('total:auto', 'A:2026-10').title])
      .toEqual(['The orders taken this month, drafts and cancelled ones left out.', "The month's sales in the books."]);
    expect(screen.queryByLabelText('2026-10 new orders')).toBeNull();
  });
});

describe('a department', () => {
  test("its Actual is its page on the Department P&L: its part of each line, its HQ teams' pay, what it charges the others, its profit", async () => {
    draw('?fdept=ga');
    await screen.findByRole('table', { name: 'Forecast P&L, Actual, G&A' });
    await waitFor(() => expect(cellAt('acc:900-S001', 'A:2026-10')).toBeTruthy());
    await settled();
    expect(asked).toContain('/acc-events/departments/dept?d=ga&dbasis=actual&from=2026-09-01&to=2026-12-31');
    expect(figures('acc:900-S001')).toEqual(['20,000.00', '4,000.00', '4,500.00', '10,000.00', '(5,500.00)', '4,800.00', '10,000.00', '(5,200.00)', '', '10,000.00', '(10,000.00)', '10,000.00']);
    expect(row('team:FINANCE').textContent).toMatch(/^of which Finance team/);
    expect(figures('team:FINANCE').slice(1, 6)).toEqual(['1,500.00', '2,000.00', '3,000.00', '(1,000.00)', '2,300.00']);
    expect(figures('between:charge:ga').slice(1, 5)).toEqual(['3,000.00', '3,000.00', '', '3,000.00']);
    expect(figures('net').slice(1, 5)).toEqual(['(1,000.00)', '(1,500.00)', '(10,000.00)', '8,500.00']);
    expect(cellAt('acc:900-S001', 'A:2026-11').title).toBe("Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Nov 2026: 300.00, Oct 2026's amount).");
    expect(figures('total:auto').slice(1, 2)).toEqual(['70,000.00']);
    fireEvent.click(within(cellAt('acc:900-S001', 'A:2026-10')).getByRole('button'));
    expect(await screen.findByText('October pay')).toBeTruthy();
    expect(asked.at(-1)).toBe('/acc-events/departments/lines?view=dept&dbasis=actual&from=2026-10-01&to=2026-10-31&block=expenses&d=ga&keys=900-S001');
    expect(panels()).toHaveLength(1);
  });
});

describe('the switch, the views and what fails', () => {
  test('Actual beside goes off and on, kept in the address; off, nothing of it is read', async () => {
    await open();
    expect(screen.getByRole('switch', { name: 'Actual beside' }).getAttribute('aria-checked')).toBe('true');
    toggle();
    expect(heads()).toEqual(ALONE);
    expect(figures('acc:500-0003')).toEqual(['150,000.00', '50,000.00', '100,000.00']);
    toggle();
    expect(heads()).toEqual(HEADS);
    cleanup();
    asked = [];
    draw('?fbeside=0');
    await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
    expect(heads()).toEqual(ALONE);
    expect(screen.getByRole('switch', { name: 'Actual beside' }).getAttribute('aria-checked')).toBe('false');
    expect(asked.filter((p) => /forecast\/(kept|bought)|reports\/pnl|departments\/dept/.test(p))).toEqual([]);
  });

  test('Whole range is the forecast alone, with no switch; a department with no page of its own too', async () => {
    await open();
    press('Whole range');
    expect(heads()).toEqual(['Account', 'TotalDec 2026 – Jan 2027']);
    expect(screen.queryByRole('switch', { name: 'Actual beside' })).toBeNull();
    press('By month');
    expect(heads()).toEqual(HEADS);
    cleanup();
    const d = SPLIT.departments;
    split = { ...SPLIT, departments: { ...d, columns: [...d.columns, { key: 'none', label: 'No department yet' }], lines: { ...d.lines, '900-S001': { ga: 900_000, none: 100_000 } } } };
    draw('?fdept=none');
    await screen.findByRole('table', { name: 'Forecast P&L, Actual, No department yet' });
    expect(heads()).toEqual(ALONE);
    expect(screen.queryByRole('switch', { name: 'Actual beside' })).toBeNull();
  });

  test('dates of their own: the months gone by in them, at most a year back; dates all ahead have none', async () => {
    draw('?ffrom=2026-11-01&fto=2027-01-31');
    await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
    await waitFor(() => expect(cellAt('acc:500-0003', 'A:2026-11')).toBeTruthy());
    expect(row('acc:500-0003').querySelector('td[data-col="A:2026-10"]')).toBeNull();
    cleanup();
    draw('?ffrom=2027-01-01&fto=2027-01-31');
    await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
    expect(heads()).toEqual(['Account', 'Jan 2027Auto']);
  });

  test('a read that fails says so, and the forecast still shows', async () => {
    fail = '/accounting/forecast/kept';
    draw();
    await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
    expect(await screen.findByText('Actual could not be set beside the forecast: the forecasts kept: the server is away.', {}, { timeout: 5000 })).toBeTruthy();
    expect(figures('acc:500-0003').slice(-4)).toEqual(['30,000.00', '50,000.00', '(20,000.00)', '100,000.00']);
  });
});
