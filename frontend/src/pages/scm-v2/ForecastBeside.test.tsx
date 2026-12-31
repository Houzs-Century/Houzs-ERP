/* Actual beside the forecast on the Forecast P&L's Actual (owner 2026-12-22: 「我发现我有一点难做actual pnl 和 forecast
   PNL compare，especially month-by-month，第二点就是因为我看你需要看actual pnl 来做forecast actual pnl的reference / 还有就是
   我希望可以by supplier 去填purchase，就像hookka 这样」, then 「做」 to the picture of it). Pinned on a made-up server:
     • By month, each month gone by is its Actual (the P&L's), the forecast kept for it (rebuilt where none was kept) and
       Actual less the forecast; a month with no forecast its Actual alone to someone who only reads; this month's Actual so
       far beside its forecast; the months ahead as they were; the Total adds up the months from this one on;
     • a month gone by is typed on its Forecast too (owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」): a line, its %, a
       purchase line's supplier, a department's part; its totals and the difference follow; emptied, the forecast kept is
       back; Save sends the months that changed, whole, and leaving with one not saved asks first; on All departments it asks
       before what a department typed goes;
     • what Actual holds on no line of the forecast has a row of its own, an estimate is shaded and says so, a figure gone by
       says where it comes from and opens what was booked;
     • a purchase line goes by supplier as billed, the rest of the line Other, beside the suppliers as forecast;
     • how the sales were worked out beside the orders each month took and the sales booked;
     • a department's Actual is its page on the Department P&L, its HQ teams' pay too;
     • the switch Actual beside, kept in the address; Whole shows the forecast alone; a read that fails says so and the
       forecast still shows.
   The forecast's own arithmetic is ForecastActualDepartments.test.tsx; the columns and a month of Actual are
   forecastCompare.test.ts. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { LeaveGuardBridge } from '../../components/LeaveGuardBridge';
import { DialogProvider } from '../../hooks/useDialog';
import { resetLeaveGuardForTests } from '../../lib/leaveGuard';
import type { DepartmentView, DeptNode } from '../../vendor/scm/lib/department-queries';
import type { ActualPnl, ForecastActualDepartmentsResponse, ForecastKeptMonth, ForecastKeptResponse, ForecastResponse, ForecastSave } from '../../vendor/scm/lib/forecast-queries';
import type { AutoInputs, AutoRevenueMonth } from '../../vendor/shared/forecast-auto';
import type { DepartmentFigures, ForecastLine, SupplierPurchases, TypedMark } from '../../vendor/shared/forecast-pnl';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 1 }));
const auth = { write: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));

import { ForecastPnl } from './ForecastPnl';
import { columnOf } from './forecastCompare';
import { cellAt, figures, row, rowIds, shares } from './forecastTable.testutil';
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
  newOrders: { '2026-12': 10_000_000, '2027-01': 10_000_000 }, newOrdersFrom: 'average', typedSales: {},
  profile: { salesWeights: { '500-0003': 1 }, bp: { '601-0003': 6000 }, averageSen: { '900-S001': 1_000_000 }, rebates: [] },
};
const SUPPLIERS: ForecastResponse['supplierList'] = [
  { id: 'sup-a', code: '400-A001', name: 'Alpha Trading', active: true, recent: ['601-0003'] },
  { id: 'sup-b', code: '400-B001', name: 'Beta Supplies', active: false, recent: [] },
  { id: 'sup-c', code: '400-G001', name: 'Gamma Foam', active: true, recent: [] },
];
const placed = (...codes: string[]) => codes.map((code) => ({ kind: 'account' as const, code }));
const STORED: ForecastResponse = {
  months: {}, accounts: ACCOUNTS, supplierList: SUPPLIERS, sellsAtFairs: false, auto: { ok: true, inputs: INPUTS },
  layout: { stored: true, blocks: { tradingIncome: placed('500-0003'), costOfSales: placed('601-0003'), expenses: placed('900-S001') } },
};
const SPLIT: ForecastActualDepartmentsResponse = {
  departments: {
    months: ['2026-09', '2026-10', '2026-11'], selling: 'exhibition', service: [], places: null,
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
      baseSen: sales, ownSales: {},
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
  releaseEstimate: null, commissionBills: false, commissionStandIn: null, boothSetup: null, operating: null, ordersFrom: null, showrooms: null, betweenRows: [],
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
let refuse: Error | null;
let split: ForecastActualDepartmentsResponse;
let stored: ForecastResponse;
let sent: ForecastSave[];
const keepPast = (was: ForecastResponse['past'], body: ForecastSave): ForecastResponse['past'] => {
  const named = Object.keys(body.past?.months ?? {});
  const after = <T extends object>(old: Record<string, T> = {}, now: Record<string, T> = {}): Record<string, T> => Object.fromEntries(
    [...Object.entries(old).filter(([m]) => !named.includes(m)), ...Object.entries(now)].filter(([, x]) => Object.keys(x).length > 0),
  );
  return { months: after(was?.months, body.past?.months), suppliers: after(was?.suppliers, body.past?.suppliers), departments: after(was?.departments, body.past?.departments) };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T04:00:00Z'));
  auth.write = true;
  asked = [];
  fail = null;
  refuse = null;
  split = SPLIT;
  stored = STORED;
  sent = [];
  window.localStorage.clear();
  fetched.mockReset();
  fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    asked.push(path);
    if (fail && path.startsWith(fail)) return Promise.reject(new Error('the server is away'));
    if (path === '/accounting/forecast' && init?.method === 'PUT') {
      if (refuse) return Promise.reject(refuse);
      const body = JSON.parse(init.body ?? '{}') as ForecastSave;
      sent.push(body);
      stored = { ...stored, ...body, past: keepPast(stored.past, body) };
      return Promise.resolve({ ok: true, removed: [], ...body });
    }
    if (path === '/accounting/forecast') return Promise.resolve(stored);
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
      return Promise.resolve({ lines: [{ id: 'e1', day: '2026-10-31', month: '2026-10', doc: null, document: null, ref: 'JE-1', accountCode: '900-S001', accountName: 'SALARY', text: 'October pay', source: 'ledger', sen: 1_000_000 }], totalSen: 1_000_000, releaseEstimate: null });
    }
    return Promise.reject(new Error(`unexpected read ${path}`));
  });
  return () => { vi.useRealTimers(); };
});

const draw = (search = '') => render(
  <MemoryRouter initialEntries={[`/scm/forecast${search}`]}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><DialogProvider><ForecastPnl /></DialogProvider></QueryClientProvider>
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
const theSwitch = () => {
  if (screen.queryByRole('dialog', { name: 'Display' }) == null) press('Display');
  return screen.queryByRole('switch', { name: 'Actual beside' });
};
const toggle = () => fireEvent.click(theSwitch()!);
const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const type = (label: string, value: string) => { const el = box(label); fireEvent.focus(el); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
const trio = (id: string, m: string) => { const at = AT.indexOf(m); return figures(id).slice(at - 1, at + 2); };

const panels = () => screen.queryAllByRole('region', { name: /^Lines of/ }).map((p) => p.textContent);
const ESTIMATED = "Includes an estimate, not posted: the payroll teams with nothing recorded yet show last month's amount (Nov 2026: 2,000.00, Oct 2026's amount).";
const REBUILT = 'Rebuilt as at 2026/10/01: worked out from the books and the orders as they stood that day, nothing typed.';
const KEPT_ON = 'The forecast as it stood on 2026/11/01, kept that day.';
const MONTHS = ['Account', 'TotalDec 2026 – Jan 2027', 'Sep 2026', 'Oct 2026', 'Nov 2026', 'Dec 2026', 'Jan 2027Auto'];
const KEPT_HEADS = ['Actual', 'Forecastrebuilt', 'Difference', 'Actual', 'Forecastkept 2026/11/01', 'Difference', 'Actualto 2026/12/21', 'ForecastAuto', 'Difference'];
const HEADS = [...MONTHS, 'Actual', 'Forecastnone kept', 'Difference', ...KEPT_HEADS];
const ALONE = ['Account', 'TotalDec 2026 – Jan 2027', 'Dec 2026Auto', 'Jan 2027Auto'];
const AT = ['T', 'A:2026-09', '2026-09', 'D:2026-09', 'A:2026-10', '2026-10', 'D:2026-10', 'A:2026-11', '2026-11', 'D:2026-11', 'A:2026-12', '2026-12', 'D:2026-12', '2027-01'];

describe('Actual beside the forecast, By month', () => {
  test('each month gone by is its Actual, its forecast as kept and the difference, one with no forecast blank there; this month so far beside its forecast', async () => {
    await open();
    expect(heads()).toEqual(HEADS);
    expect(row('acc:500-0003').querySelectorAll('td[data-col]')[1]!.getAttribute('data-col')).toBe('T');
    expect(figures('acc:500-0003')).toEqual([
      '150,000.00', '70,000.00', '', '', '85,000.00', '80,000.00', '5,000.00', '95,000.00', '90,000.00', '5,000.00', '30,000.00', '50,000.00', '(20,000.00)', '100,000.00',
    ]);
    expect(figures('acc:601-0003')).toEqual([
      '90,000.00', '42,000.00', '', '', '50,000.00', '48,000.00', '2,000.00', '57,000.00', '54,000.00', '3,000.00', '20,000.00', '30,000.00', '(10,000.00)', '60,000.00',
    ]);
    expect(figures('net')).toEqual(['40,000.00', '18,500.00', '', '', '25,000.00', '22,000.00', '3,000.00', '26,000.00', '26,000.00', '', '10,000.00', '10,000.00', '', '30,000.00']);
    expect([box('2026-10 500-0003 amount').title, box('2026-11 500-0003 amount').title, cellAt('acc:500-0003', 'D:2026-11').title]).toEqual([REBUILT, KEPT_ON, 'Actual less the forecast.']);
  });

  test('every Forecast is typed in, gone by too; Actual, the difference and the Total are not', async () => {
    await open();
    for (const id of ['acc:500-0003', 'acc:900-S001']) {
      for (const key of AT) expect(cellAt(id, key).querySelector('input') !== null, `${id} ${key}`).toBe(key !== 'T' && columnOf(key).kind === 'forecast');
    }
    expect(screen.getByRole('button', { name: 'Where SALARY, Dec 2026 · Forecast comes from' })).toBeTruthy();
  });

  test('someone who only reads sees the forecasts kept and no box; a month with none kept is its Actual alone', async () => {
    auth.write = false;
    await open();
    expect(heads()).toEqual([...MONTHS, 'Actual', ...KEPT_HEADS]);
    expect(row('acc:500-0003').closest('table')!.querySelectorAll('input[type="text"]')).toHaveLength(0);
    expect(figures('acc:500-0003').slice(1, 5)).toEqual(['70,000.00', '85,000.00', '80,000.00', '5,000.00']);
    expect([cellAt('acc:500-0003', '2026-10').title, cellAt('acc:500-0003', '2026-11').title]).toEqual([REBUILT, KEPT_ON]);
  });

  test('what Actual holds on no line of the forecast has its own row; an estimate is shaded and says so; a figure gone by opens what was booked', async () => {
    await open();
    expect(row('others:expenses').textContent).toMatch(/^Not on a forecast line/);
    expect(figures('others:expenses')).toEqual(AT.map((key) => (key === 'A:2026-09' ? '500.00' : '')));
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
    expect(figures('sup:601-0003:sup-a')).toEqual(['', '', '', '', '30,000.00', '24,000.00', '6,000.00', '50,000.00', '27,000.00', '23,000.00', '10,000.00', '', '', '']);
    expect(figures('sup:601-0003:sup-b').slice(0, 5)).toEqual(['', '42,000.00', '', '', '']);
    expect(figures('sup:601-0003:other')).toEqual(['', '', '', '', '20,000.00', '24,000.00', '(4,000.00)', '7,000.00', '27,000.00', '(20,000.00)', '10,000.00', '', '', '']);
    expect(trio('acc:601-0003', '2026-12')).toEqual(['20,000.00', '30,000.00', '(10,000.00)']);
    expect([cellAt('sup:601-0003:sup-a', 'A:2026-10').title, cellAt('sup:601-0003:other', 'A:2026-10').title])
      .toEqual(['What it billed the line this month.', 'The rest of the line: what no supplier billed (a journal, the stock).']);
    expect(box('2026-10 601-0003 Beta Supplies amount').title).toBe('');
  });

  test('how the sales were worked out, beside the orders each month took and the sales booked', async () => {
    await open();
    expect(figures('auto:new-orders')).toEqual([
      '200,000.00', '90,000.00', '', '', '130,000.00', '120,000.00', '10,000.00', '105,000.00', '110,000.00', '(5,000.00)', '40,000.00', '100,000.00', '(60,000.00)', '100,000.00',
    ]);
    expect(figures('auto:deposit-rate')).toEqual(['', '', '', '', '', '50.0%', '', '', '50.0%', '', '', '50.0%', '', '50.0%']);
    expect(figures('total:auto').slice(1, 7)).toEqual(['70,000.00', '', '', '85,000.00', '80,000.00', '5,000.00']);
    expect([cellAt('auto:new-orders', 'A:2026-10').title, cellAt('total:auto', 'A:2026-10').title])
      .toEqual(['The orders taken this month, drafts and cancelled ones left out.', "The month's sales in the books."]);
    expect(screen.queryByLabelText('2026-10 new orders')).toBeNull();
  });
});

/* Owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」 to 「过去月份的 Forecast 要开放给你补填吗？」. */
describe('a month gone by typed on its Forecast', () => {
  const NOTHING = { months: {}, suppliers: {}, departments: {} };
  const head = (m: string) => { const at = AT.filter((k) => k !== '2027-01' && k !== 'T').indexOf(m); return heads().slice(MONTHS.length)[at]; };
  const save = async (n: number) => { press('Save'); await waitFor(() => expect(sent).toHaveLength(n)); };

  test('a line, RM or %: the totals and the difference follow, Actual stays, its heading says so; Save sends that month alone and it is there again; emptied, the kept figure is back', async () => {
    await open();
    type('2026-10 900-S001 amount', '4,000');
    expect([trio('acc:900-S001', '2026-10'), trio('net', '2026-10'), head('2026-10')]).toEqual([['10,000.00', '4,000.00', '6,000.00'], ['25,000.00', '28,000.00', '(3,000.00)'], 'Forecasttyped over']);
    expect([box('2026-10 900-S001 amount').title, shares('acc:900-S001')[AT.indexOf('2026-10')]]).toEqual(['Typed. Empty the box to go back to 10,000.00.', '5.0%']);
    expect([trio('net', '2026-11'), figures('net')[0]]).toEqual([['26,000.00', '26,000.00', ''], '40,000.00']);
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    await save(1);
    expect(sent[0]).toEqual({ months: {}, suppliers: {}, departments: {}, drivers: {}, autoFill: {}, past: { ...NOTHING, months: { '2026-10': { '900-S001': { amtSen: 400_000 } } } } });
    expect(await screen.findByText('Forecast saved · 1 month')).toBeTruthy();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    cleanup();

    await open();
    expect([box('2026-10 900-S001 amount').value, head('2026-10')]).toEqual(['4,000.00', 'Forecasttyped over']);
    type('2026-10 900-S001 percent', '10');
    expect(trio('acc:900-S001', '2026-10')).toEqual(['10,000.00', '8,000.00', '2,000.00']);
    type('2026-10 900-S001 percent', '');
    expect([trio('net', '2026-10'), box('2026-10 900-S001 amount').title, head('2026-10')]).toEqual([['25,000.00', '22,000.00', '3,000.00'], REBUILT, 'Forecastrebuilt']);
    await save(2);
    expect(sent[1]!.past).toEqual({ ...NOTHING, months: { '2026-10': {} } });
    expect(stored.past).toEqual(NOTHING);
  });

  test('its sales typed: the cost of goods follows at the share it had, the other lines stay; how the sales were worked out stands grey', async () => {
    await open();
    type('2026-11 500-0003 amount', '100,000');
    expect([trio('acc:601-0003', '2026-11'), trio('acc:900-S001', '2026-11'), trio('net', '2026-11')])
      .toEqual([['57,000.00', '60,000.00', '(3,000.00)'], ['12,000.00', '10,000.00', '2,000.00'], ['26,000.00', '30,000.00', '(4,000.00)']]);
    expect(box('2026-11 601-0003 amount').title).toBe('It follows the sales typed on this month, at the share of them it had. The forecast kept had 54,000.00.');
    expect([cellAt('total:auto', '2026-11').title, cellAt('total:auto', '2026-10').title]).toEqual(['Sales are typed on the lines below: each stands in place of its own part of this.', REBUILT]);
    expect(screen.queryByLabelText('2026-11 new orders amount')).toBeNull();
  });

  test("a purchase line's suppliers: one typed, the others keep theirs and the line is their sum, to read; one bought from for the first time is added", async () => {
    await open();
    press('Show the suppliers of 601-0003');
    type('2026-10 601-0003 Alpha Trading amount', '30,000');
    expect([trio('sup:601-0003:sup-a', '2026-10'), trio('sup:601-0003:other', '2026-10'), trio('acc:601-0003', '2026-10')])
      .toEqual([['30,000.00', '30,000.00', ''], ['20,000.00', '24,000.00', '(4,000.00)'], ['50,000.00', '54,000.00', '(4,000.00)']]);
    expect([box('2026-10 601-0003 Alpha Trading amount').title, box('2026-10 601-0003 amount').readOnly, box('2026-11 601-0003 amount').readOnly])
      .toEqual(['Typed. Empty the box to go back to 24,000.00.', true, false]);
    fireEvent.change(screen.getByLabelText('Add a supplier under 601-0003'), { target: { value: 'sup-c' } });
    type('2026-10 601-0003 Gamma Foam percent', '5');
    expect(trio('acc:601-0003', '2026-10')).toEqual(['50,000.00', '58,000.00', '(8,000.00)']);
    await save(1);
    expect(sent[0]!.past).toEqual({ months: { '2026-10': {} }, suppliers: { '2026-10': { '601-0003': { 'sup-a': { amtSen: 3_000_000 }, 'sup-c': { bp: 500 } } } }, departments: {} });
    cleanup();
    await open();
    expect(box('2026-10 601-0003 Alpha Trading amount').value).toBe('30,000.00');
    type('2026-10 601-0003 Alpha Trading amount', '');
    expect(trio('acc:601-0003', '2026-10')).toEqual(['50,000.00', '52,000.00', '(2,000.00)']);
  });

  test("a department's part: its own there and in the company's, which says whose; × on All departments takes the whole month's off", async () => {
    draw('?fdept=ga');
    await screen.findByRole('table', { name: 'Forecast P&L, Actual, G&A' });
    await waitFor(() => expect(cellAt('acc:900-S001', 'A:2026-10')).toBeTruthy());
    await settled();
    expect(box('2026-10 900-S001 amount').title).toBe("Its part of the company's 10,000.00, split as in the forecast kept.");
    type('2026-10 900-S001 amount', '5,000');
    expect([trio('acc:900-S001', '2026-10'), trio('net', '2026-10')]).toEqual([['4,500.00', '5,000.00', '(500.00)'], ['(1,500.00)', '(5,000.00)', '3,500.00']]);
    expect(screen.queryByRole('button', { name: 'Clear Oct 2026' })).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name: 'All departments' }));
    expect([trio('acc:900-S001', '2026-10'), box('2026-10 900-S001 amount').title]).toEqual([['10,000.00', '5,000.00', '5,000.00'], 'Typed for G&A. Empty the box to go back to 10,000.00.']);
    await save(1);
    expect(sent[0]!.past).toEqual({ months: { '2026-10': {} }, suppliers: {}, departments: { '2026-10': { '900-S001': { ga: { amtSen: 500_000 } } } } });
    press('Clear Oct 2026');
    expect([trio('net', '2026-10'), head('2026-10')]).toEqual([['25,000.00', '22,000.00', '3,000.00'], 'Forecastrebuilt']);
    await save(2);
    expect(stored.past).toEqual(NOTHING);
  });

  test("over a department's figure, All departments asks first: kept, it stays; replaced, the month is the company's", async () => {
    stored = { ...STORED, past: { ...NOTHING, departments: { '2026-10': { '900-S001': { ga: { amtSen: 500_000 } } } } } };
    await open();
    const pick = async (name: string) => { await act(async () => press(name)); };
    type('2026-10 900-S001 amount', '6,000');
    expect(screen.getByText(/^900-S001 · SALARY, Oct 2026\s+G&A: 5,000\.00\s+6,000\.00 typed on All departments takes their place/)).toBeTruthy();
    await pick('Keep theirs');
    expect([trio('acc:900-S001', '2026-10'), screen.queryByText('Unsaved changes')]).toEqual([['10,000.00', '5,000.00', '5,000.00'], null]);
    type('2026-10 900-S001 amount', '6,000');
    await pick('Replace them');
    expect(trio('acc:900-S001', '2026-10')).toEqual(['10,000.00', '6,000.00', '4,000.00']);
    await save(1);
    expect(sent[0]!.past).toEqual({ ...NOTHING, months: { '2026-10': { '900-S001': { amtSen: 600_000 } } } });
  });

  test('one no forecast was kept for: what is typed is its forecast, and the difference comes with it', async () => {
    await open();
    type('2026-09 500-0003 amount', '80,000');
    type('2026-09 601-0003 percent', '50');
    expect([trio('acc:500-0003', '2026-09'), trio('acc:601-0003', '2026-09'), trio('net', '2026-09'), head('2026-09')])
      .toEqual([['70,000.00', '80,000.00', '(10,000.00)'], ['42,000.00', '40,000.00', '2,000.00'], ['18,500.00', '40,000.00', '(21,500.00)'], 'Forecastas typed']);
    expect(trio('others:expenses', '2026-09')).toEqual(['500.00', '', '500.00']);
    await save(1);
    expect(sent[0]!.past).toEqual({ ...NOTHING, months: { '2026-09': { '500-0003': { amtSen: 8_000_000 }, '601-0003': { bp: 5000 } } } });
  });

  test('what was typed on a month while it ran is not on the grid once it is gone by, nor sent again; it stands as its forecast where none was kept', async () => {
    stored = { ...STORED, months: { '2026-09': { '900-S001': { amtSen: 700_000 } }, '2026-10': { '900-S001': { amtSen: 1 } }, '2027-01': { '900-S001': { amtSen: 2_000_000 } } } };
    await open();
    expect([trio('acc:900-S001', '2026-09'), trio('acc:900-S001', '2026-10'), head('2026-09')]).toEqual([['9,000.00', '7,000.00', '2,000.00'], ['10,000.00', '10,000.00', ''], 'Forecastas typed']);
    type('2026-09 900-S001 amount', '6,000');
    await save(1);
    expect([sent[0]!.months, sent[0]!.past]).toEqual([{ '2027-01': { '900-S001': { amtSen: 2_000_000 } } }, { ...NOTHING, months: { '2026-09': { '900-S001': { amtSen: 600_000 } } } }]);
    toggle();
    expect(heads()).toEqual(ALONE);
  });

  test('what is no number stays in red and holds Save back, which brings Actual beside and the month back to it; so does a figure the server refuses', async () => {
    await open();
    type('2026-10 900-S001 amount', 'four');
    toggle();
    expect(heads()).toEqual(ALONE);
    press('Save');
    expect(sent).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe('October 2026, 900-S001 · SALARY: Enter a number, like 1980 or 45.');
    await waitFor(() => expect(document.activeElement).toBe(box('2026-10 900-S001 amount')));
    expect(heads()).toEqual(HEADS);
    type('2026-10 900-S001 amount', '4,000');
    refuse = Object.assign(new Error('2026-10 900-S001 amount: amount must be a whole number of sen'), { status: 400 });
    toggle();
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toContain('amount must be a whole number of sen');
    await waitFor(() => expect(document.activeElement).toBe(box('2026-10 900-S001 amount')));
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
  });

  test('leaving with one typed and not saved asks first', async () => {
    resetLeaveGuardForTests();
    window.history.replaceState(null, '', '/scm/forecast');
    render(
      <BrowserRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><DialogProvider><ForecastPnl /><LeaveGuardBridge /></DialogProvider></QueryClientProvider>
      </BrowserRouter>,
    );
    const closingAsks = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    await waitFor(() => expect(cellAt('acc:900-S001', 'A:2026-10')).toBeTruthy());
    await settled();
    expect(closingAsks()).toBe(false);
    type('2026-10 900-S001 amount', '4,000');
    expect(closingAsks()).toBe(true);
    await save(1);
    await waitFor(() => expect(closingAsks()).toBe(false));
    resetLeaveGuardForTests();
  });

  test('Add month with one gone by goes to its Forecast; one more than 12 months back is not offered', async () => {
    const add = (m: string) => {
      press('Add month');
      fireEvent.change(screen.getByLabelText('Month to add'), { target: { value: 'other' } });
      fireEvent.change(screen.getByLabelText('Other month to add'), { target: { value: m } });
      press('Add');
    };
    draw('?fbeside=0');
    await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
    expect(heads()).toEqual(ALONE);
    add('2026-09');
    await waitFor(() => expect(heads()).toEqual(HEADS));
    expect(screen.getByText('September 2026 has gone by · type on its Forecast, beside its Actual')).toBeTruthy();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    add('2025-11');
    expect(screen.getByRole('alert').textContent).toBe('November 2025 has gone by, and only the last 12 months gone by can be typed.');
    press('Add month');
    expect((screen.getByLabelText('Month to add') as HTMLSelectElement).options[0]!.value).toBe('2027-02');
  });
});

describe('a department', () => {
  test("its Actual is its page on the Department P&L: its part of each line, its HQ teams' pay, what it charges the others, its profit", async () => {
    draw('?fdept=ga');
    await screen.findByRole('table', { name: 'Forecast P&L, Actual, G&A' });
    await waitFor(() => expect(cellAt('acc:900-S001', 'A:2026-10')).toBeTruthy());
    await settled();
    expect(asked).toContain('/acc-events/departments/dept?d=ga&dbasis=actual&from=2026-09-01&to=2026-12-31');
    expect(figures('acc:900-S001')).toEqual([
      '20,000.00', '4,000.00', '', '', '4,500.00', '10,000.00', '(5,500.00)', '4,800.00', '10,000.00', '(5,200.00)', '', '10,000.00', '(10,000.00)', '10,000.00',
    ]);
    expect(row('team:FINANCE').textContent).toMatch(/^of which Finance team/);
    expect(figures('team:FINANCE').slice(1, 8)).toEqual(['1,500.00', '', '', '2,000.00', '3,000.00', '(1,000.00)', '2,300.00']);
    expect(figures('between:charge:ga').slice(1, 7)).toEqual(['3,000.00', '', '', '3,000.00', '', '3,000.00']);
    expect(figures('net').slice(1, 7)).toEqual(['(1,000.00)', '', '', '(1,500.00)', '(10,000.00)', '8,500.00']);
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
    expect(theSwitch()!.getAttribute('aria-checked')).toBe('true');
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
    expect(theSwitch()!.getAttribute('aria-checked')).toBe('false');
    expect(asked.filter((p) => /forecast\/(kept|bought)|reports\/pnl|departments\/dept/.test(p))).toEqual([]);
  });

  test('Whole range is the forecast alone, with no switch; a department with no page of its own too', async () => {
    await open();
    press('Whole range');
    expect(heads()).toEqual(['Account', 'TotalDec 2026 – Jan 2027']);
    expect(theSwitch()).toBeNull();
    press('By month');
    expect(heads()).toEqual(HEADS);
    cleanup();
    const d = SPLIT.departments;
    split = { ...SPLIT, departments: { ...d, columns: [...d.columns, { key: 'none', label: 'No department yet' }], lines: { ...d.lines, '900-S001': { ga: 900_000, none: 100_000 } } } };
    draw('?fdept=none');
    await screen.findByRole('table', { name: 'Forecast P&L, Actual, No department yet' });
    expect(heads()).toEqual(ALONE);
    expect(theSwitch()).toBeNull();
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
