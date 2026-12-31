/* The Forecast P&L's Actual of a company that sells in its showrooms, showroom by showroom (owner 2026-12-29: 「Actual
   forecast 没有each showroom」, then 「应该是一个 showroom 就一个 column 吧，然后才会有 monthly total」). Pinned, on a made-up
   server that keeps what is sent:
     • the bar: one Showroom beside Exhibition, its showrooms to tick; All departments is what it was, and every place added
       up is it, on every line and total;
     • on the Showroom a column under every month for each one ticked, its lines, totals and profit down it, every line to type
       in, and then their Total, not typed in; one ticked alone, or named in the address, its own page;
     • a showroom's sales are its own orders', its goods by what it sells of them, G&A paid on them, every % of its own sales;
     • a figure typed for one is that one's alone, the company's following, sent by Save; what was typed for the showrooms and
       Exhibition as one is each one's part of it, and the others keep theirs when one is typed over;
     • what is no number is kept in its showroom's column and gone back to on Save; what Others holds is said while it is not
       ticked; none ticked, no table; someone who may not write sees no box;
     • how the company's sales are worked out is on All departments, not on a showroom's page;
     • a figure opens, in a showroom's column, what is behind that one's, in the Total each one's part, and the lines booked;
     • sales typed for a showroom on Performance are its new orders here;
     • beside it, each showroom's Actual, its forecast kept (told apart here where it was kept as one, and said) and the
       difference, then the same three of the Total;
     • the Excel: the showrooms in its title and under every month, each with its own figures, and what is left out.
   Half of an order is paid when taken and the rest a month later: December's sales are half its 100,000.00 of orders, January's
   all of it. The arithmetic is backend/tests/forecastActualPlaces.test.ts. */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogProvider } from '../../hooks/useDialog';
import { unitMonth, type DepartmentView, type DeptLines, type DeptNode } from '../../vendor/scm/lib/department-queries';
import {
  withTyping, type ActualPnl, type ForecastActualDepartmentsResponse, type ForecastKeptResponse, type ForecastResponse, type ForecastSave, type ForecastTyping,
} from '../../vendor/scm/lib/forecast-queries';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { effectiveForecast, type AutoInputs } from '../../vendor/shared/forecast-auto';
import type { DepartmentShares } from '../../vendor/shared/forecast-departments';
import { FORECAST_BLOCKS, NO_PURCHASES, typedOn, type DepartmentMonth, type TypedGrid } from '../../vendor/shared/forecast-pnl';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
const xlsx = vi.fn();
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 2 }));
const auth = { write: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));

import { ForecastPnl } from './ForecastPnl';
import { actualByDepartment } from './forecastActualView';
import { PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';
import { cellAt, figuresOn, headRows, row, rowIds, senOf, sharesOn } from './forecastTable.testutil';

const WINDOW = ['2026-09', '2026-10', '2026-11'];
const INPUTS: AutoInputs = {
  current: '2026-12', remainingFraction: 1, window: WINDOW, horizon: ['2026-12', '2027-01'],
  history: {
    revenueByOrderMonth: [{ month: '2026-09', orderMonth: '2026-09', sen: 5_000_000 }], ordersByMonth: { '2026-09': 10_000_000 }, poolOwedAtStart: {}, lagSen: { '1': 1 },
    openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
  },
  newOrders: { '2026-12': 10_000_000, '2027-01': 10_000_000 }, newOrdersFrom: 'average', typedSales: {},
  profile: {
    salesWeights: { '500-0001': 3, '500-0003': 7 }, bp: { '601-0001': 1500, '601-0003': 3500 },
    averageSen: { '900-A014': 800_000, '900-R032': 300_000, '900-R044': 120_000, '900-R048': 500_000 }, rebates: [],
  },
};
const SPLIT: DepartmentShares = {
  months: WINDOW, selling: 'showroom', service: ['503-0000'],
  columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }],
  lines: {
    '500-0001': { showroom: 1_500_000 }, '500-0003': { showroom: 3_500_000 }, '601-0001': { showroom: 750_000 }, '601-0003': { showroom: 1_750_000 },
    '900-A014': { showroom: 800_000 }, '900-R032': { showroom: 300_000 }, '900-R044': { ga: 120_000 }, '900-R048': { showroom: 500_000 },
  },
  homes: Object.fromEntries(PLACE_ACCOUNTS.map((a) => [a.code, a.code === '900-R044' ? 'ga' : 'showroom'])),
  between: [{ id: 'charge:ga', label: 'G&A share', payer: 'showroom', payee: 'ga', bp: 800, averageSen: 0 }],
  places: {
    sell: ['exhibition', '11', '12'], fairs: 'exhibition', others: 'others', department: 'showroom', homes: { '900-R048': '11' },
    columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: '11', label: 'North' }, { key: '12', label: 'South' }, { key: 'others', label: 'Others' }],
    lines: {
      '500-0001': { exhibition: 500_000, 11: 1_000_000 }, '500-0003': { exhibition: 500_000, 11: 3_000_000 }, '601-0001': { exhibition: 250_000, 11: 500_000 },
      '601-0003': { exhibition: 250_000, 11: 1_500_000 }, '900-A014': { exhibition: 200_000, others: 600_000 }, '900-R032': { exhibition: 300_000 }, '900-R048': { 11: 500_000 },
    },
    sold: { typed: {}, averages: { '500-0001': { exhibition: 1_000_000, 11: 2_000_000 }, '500-0003': { exhibition: 1_000_000, 11: 6_000_000 } }, books: {} },
  },
};
const SUPPLIERS: ForecastResponse['supplierList'] = [{ id: 'sup-a', code: '400-A001', name: 'Alpha Trading', active: true, recent: ['601-0003'] }];
const PURCHASES: ForecastResponse['purchases'] = { months: WINDOW, lines: { '601-0003': { 'sup-a': { '2026-11': 900_000 } } } };

const node = (n: Pick<DeptNode, 'id' | 'label'> & Partial<DeptNode>): DeptNode => ({ kind: 'account', amountSen: 0, pct: null, children: [], ...n });
const NOV = '2026-11';
const at = (byUnit: Record<string, number>) => Object.fromEntries(Object.entries(byUnit).map(([unit, sen]) => [unitMonth(unit, NOV), sen]));
const monthOf = (unit: string, salesSen: number, costOfSalesSen: number, expensesSen: number, betweenSen: number) => ({
  unit, month: NOV, salesSen, costOfSalesSen, grossSen: salesSen - costOfSalesSen, otherIncomeSen: 0, expensesSen, taxationSen: 0, betweenSen, baseSen: salesSen, netSen: salesSen - costOfSalesSen - expensesSen + betweenSen,
});
const NOTHING_BOOKED = { month: NOV, salesSen: 0, costOfSalesSen: 0, grossSen: 0, otherIncomeSen: 0, expensesSen: 0, taxationSen: 0, betweenSen: 0, baseSen: 0, netSen: 0 };
const EMPTY = { tradingIncome: [], costOfSales: [], otherIncome: [], expenses: [], taxation: [] };
const SHOWROOM_BOOKS: DepartmentView = {
  from: '2026-11-01', to: '2026-12-31', dept: 'showroom', label: 'Showroom', months: [NOV], basis: 'actual', rates: {} as DepartmentView['rates'], selling: 'showroom', orders: null,
  merchandiseAccounts: [], rebateRules: null, logisticsProblem: null, releaseEstimate: null, commissionBills: false, commissionStandIn: null, boothSetup: null, operating: null, ordersFrom: null, betweenRows: [],
  perMonth: [NOTHING_BOOKED], tree: EMPTY, between: [], estimated: {}, teams: null,
  showrooms: {
    units: [{ key: '11', label: 'North' }, { key: '12', label: 'South' }, { key: 'others', label: 'Others' }],
    tree: {
      ...EMPTY,
      tradingIncome: [node({ id: 'a:500-0003', label: 'SOFA', code: '500-0003', cells: at({ 11: 2_000_000, 12: 500_000 }) })],
      costOfSales: [node({ id: 'a:601-0003', label: 'PURCHASE SOFA', code: '601-0003', cells: at({ 11: 1_000_000, 12: 250_000 }) })],
      expenses: [node({ id: 'a:900-R048', label: 'RENTAL NORTH', code: '900-R048', cells: at({ 11: 500_000 }) })],
    },
    between: [node({ id: 'charge:ga', label: 'G&A share', cells: at({ 11: -160_000, 12: -40_000 }) })],
    perMonth: [monthOf('11', 2_000_000, 1_000_000, 500_000, -160_000), monthOf('12', 500_000, 250_000, 0, -40_000)],
    estimated: {}, orders: {}, accounts: [],
  },
};
const booked = (sales: number): ActualPnl => ({
  tradingIncome: sales === 0 ? [] : [{ code: '500-0003', name: 'SOFA', amountSen: sales }], costOfSales: [], otherIncome: [], expenses: [], taxation: [], estimates: [],
  totals: { tradingIncomeSen: sales, costOfSalesSen: 0, grossProfitSen: sales, otherIncomeSen: 0, expensesSen: 0, profitBeforeTaxSen: sales, taxationSen: 0, netProfitSen: sales },
});
const keptWith = (d: DepartmentShares): DepartmentMonth =>
  actualByDepartment(['2026-12'], effectiveForecast({}, {}, {}, INPUTS, PLACE_ACCOUNTS, {}, NO_PURCHASES), { grid: {}, sup: {}, departments: {} }, INPUTS, PLACE_ACCOUNTS, NO_PURCHASES, d).months['2026-12']!;

let stored: ForecastResponse;
let split: DepartmentShares;
let performance: TypedGrid;
let sent: ForecastSave[];
let asked: string[];
let kept: DepartmentMonth;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T04:00:00Z'));
  auth.write = true;
  stored = {
    months: {}, accounts: PLACE_ACCOUNTS, supplierList: SUPPLIERS, purchases: PURCHASES, sellsAtFairs: false, sellsInShowrooms: true, auto: { ok: true, inputs: INPUTS },
    layout: { stored: true, blocks: Object.fromEntries(FORECAST_BLOCKS.map((block) => [block.key, []])) },
  };
  split = SPLIT;
  performance = {};
  sent = [];
  asked = [];
  kept = keptWith(SPLIT);
  window.localStorage.clear();
  window.sessionStorage.clear();
  xlsx.mockReset();
  fetched.mockReset();
  fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    asked.push(path);
    if (path === '/accounting/forecast' && init?.method === 'PUT') {
      const body = JSON.parse(init.body ?? '{}') as ForecastSave;
      sent.push(body);
      stored = { ...stored, ...body };
      return Promise.resolve({ ok: true, removed: [], ...body });
    }
    if (path === '/accounting/forecast') return Promise.resolve(stored);
    if (path === '/accounting/forecast/performance' && init?.method === 'PUT') {
      const change = JSON.parse(init.body ?? '{}') as ForecastTyping;
      performance = withTyping(performance, change);
      split = { ...split, places: { ...split.places!, sold: { ...split.places!.sold!, typed: performance } } };
      return Promise.resolve({ month: change.month, line: change.line, cells: typedOn(performance, change.month, change.line) });
    }
    if (path === '/accounting/forecast/performance') return Promise.resolve({ months: performance });
    if (path === '/accounting/forecast/actual-departments') return Promise.resolve({ departments: split } satisfies ForecastActualDepartmentsResponse);
    if (path === '/accounting/forecast/departments') return Promise.resolve({ departments: PLACE_DEPTS });
    if (path.startsWith('/acc-events/departments/lines?')) return Promise.resolve({ lines: [], totalSen: 0, releaseEstimate: null });
    if (path.startsWith('/accounting/forecast/kept?')) {
      return Promise.resolve({ from: NOV, to: '2026-12', months: [{ month: NOV, keptOn: '2026-11-01', rebuilt: false, figures: kept, revenue: null }], newOrders: {} } satisfies ForecastKeptResponse);
    }
    if (path.startsWith('/accounting/forecast/bought?')) return Promise.resolve(NO_PURCHASES);
    if (path.startsWith('/accounting/reports/pnl?')) return Promise.resolve(booked(path.includes(`from=${NOV}-01`) ? 3_000_000 : 0));
    if (path.startsWith('/acc-events/departments/dept?d=showroom&')) return Promise.resolve(SHOWROOM_BOOKS);
    return Promise.reject(new Error(`unexpected read ${path}`));
  });
  return () => { vi.useRealTimers(); };
});

const page = (search: string) => render(
  <MemoryRouter initialEntries={[`/scm/forecast?${search}`]}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}><DialogProvider><ForecastPnl /></DialogProvider></QueryClientProvider>
  </MemoryRouter>,
);
const department = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name }));
const bar = () => within(screen.getByRole('group', { name: 'Department' })).getAllByRole('button').map((b) => b.textContent);
const told = () => waitFor(() => expect(bar()).toContain('Showroom'));
const draw = async (search = '') => { page(`fbeside=0${search}`); await screen.findByRole('table', { name: /^Forecast P&L, Actual/ }); await told(); };
const view = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Forecast view' })).getByRole('button', { name }));
const ticks = () => within(screen.getByRole('group', { name: 'Showrooms' })).getAllByRole<HTMLInputElement>('checkbox');
const ticked = () => ticks().map((x) => [x.closest('label')!.textContent, x.checked]);
const tick = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Showrooms' })).getByLabelText(name));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const shown = (label: string) => box(label).value || box(label).placeholder;
const pair = (label: string) => [shown(`${label} amount`), shown(`${label} percent`)];
const type = (label: string, value: string) => {
  const el = box(label);
  act(() => el.focus());
  fireEvent.change(el, { target: { value } });
  fireEvent.keyDown(el, { key: 'Enter' });
};
const save = async () => { press('Save'); await waitFor(() => expect(sent.length).toBeGreaterThan(0)); return sent.at(-1)!; };
const [NORTH, SOUTH] = ['11', '12'];
const months = (id: string, on: string | null = null) => figuresOn(id, on).slice(1);
const dec = (id: string, on: string | null = null) => months(id, on)[0];
const sales = () => rowIds().filter((id) => id.startsWith('acc:50'));
const RENT = '900-R048';
const SOFA = '500-0003';

describe('the departments', () => {
  test('one Showroom beside Exhibition, its showrooms ticked, Others not; All departments is as it was', async () => {
    await draw();
    expect(bar()).toEqual(['All departments', 'Exhibition', 'Showroom', 'G&A']);
    expect(screen.queryByRole('group', { name: 'Showrooms' })).toBeNull();
    expect([months('acc:500-0003'), months('acc:500-0001'), months('total:tradingIncome'), dec('net')]).toEqual([['35,000.00', '70,000.00'], ['15,000.00', '30,000.00'], ['50,000.00', '100,000.00'], '7,800.00']);
    expect(row('auto')).not.toBeNull();
    department('Showroom');
    expect(ticked()).toEqual([['North', true], ['South', true], ['Others', false]]);
  });

  test('every place added up is All departments, on every line and total; the charges between them come to nothing', async () => {
    await draw();
    type(`2026-12 ${SOFA} amount`, '70000');
    const ids = rowIds().filter((id) => !/^(total:)?auto|:unassigned$/.test(id));
    const whole = new Map(ids.map((id) => [id, figuresOn(id, null).map(senOf)]));
    const added = new Map(ids.map((id) => [id, [0, 0, 0]]));
    const between = [0, 0, 0];
    const add = () => {
      for (const id of ids.filter((x) => rowIds().includes(x))) figuresOn(id, null).forEach((x, i) => { added.get(id)![i]! += senOf(x); });
      figuresOn('total:between', null).forEach((x, i) => { between[i]! += senOf(x); });
    };
    for (const name of ['Exhibition', 'G&A', 'Showroom']) {
      department(name);
      if (name === 'Showroom') tick('Others');
      add();
    }
    expect(added).toEqual(whole);
    expect(between).toEqual([0, 0, 0]);
    const inColumns = rowIds().map((id) => [id, ['11', '12', 'others'].map((on) => figuresOn(id, on).map(senOf)).reduce((a, b) => a.map((x, i) => x + b[i]!))]);
    expect(inColumns).toEqual(rowIds().map((id) => [id, figuresOn(id, null).map(senOf)]));
  });
});

describe('the Showroom', () => {
  test('under every month a column for each one ticked, every line of it to type in, and then their Total', async () => {
    await draw('&fdept=showroom');
    const each = ['North', 'South', 'Total'];
    expect(headRows()).toEqual([['Account', 'Dec 2026 – Jan 2027', 'Dec 2026', 'Jan 2027'], [...each, ...each, ...each]]);
    expect(sales()).toEqual(['acc:500-0001', 'acc:500-0003']);
    expect([figuresOn('acc:500-0003', NORTH), figuresOn('acc:500-0003', SOUTH), figuresOn('acc:500-0003', null)])
      .toEqual([['90,000.00', '30,000.00', '60,000.00'], ['', '', ''], ['90,000.00', '30,000.00', '60,000.00']]);
    expect([cellAt('acc:500-0003', '2026-12').querySelector('input'), cellAt('acc:500-0003', '2026-12').title]).toEqual([null, 'North + South, added up.']);
    expect([pair(`2026-12 ${RENT} North`), pair(`2026-12 ${RENT} South`)]).toEqual([['5,000.00', '12.5%'], ['', '']]);
    expect(screen.queryByRole('button', { name: /^(Show|Hide) the/ })).toBeNull();
    type(`2026-12 ${RENT} South amount`, '2000');
    const down = (on: string | null) => ['total:tradingIncome', 'gross', 'between:charge:ga', 'total:expenses', 'net'].map((id) => dec(id, on));
    expect([down(NORTH), down(SOUTH), down(null)]).toEqual([
      ['40,000.00', '20,000.00', '(3,200.00)', '5,000.00', '11,800.00'], ['', '', '', '2,000.00', '(2,000.00)'], ['40,000.00', '20,000.00', '(3,200.00)', '7,000.00', '9,800.00'],
    ]);
  });

  test('typed for one it is that one’s alone: its goods, what it pays G&A, the Total and the company follow; Save sends it', async () => {
    await draw('&fdept=showroom');
    type(`2026-12 ${SOFA} South amount`, '10000');
    expect([dec('acc:500-0003', NORTH), dec('acc:500-0003', SOUTH), dec('acc:500-0003')]).toEqual(['30,000.00', '10,000.00', '40,000.00']);
    expect([dec('total:tradingIncome'), dec('between:charge:ga', SOUTH), dec('between:charge:ga')]).toEqual(['50,000.00', '(800.00)', '(4,000.00)']);
    expect(cellAt('acc:500-0003', '2026-12').title).toBe('North + South, added up: as typed for South; any other as it stands.');
    expect([pair('2026-12 601-0003 North')[0], pair('2026-12 601-0003 South')[0]]).toEqual(['14,000.00', '4,666.67']);
    expect((await save()).departments).toEqual({ '2026-12': { [SOFA]: { 12: { amtSen: 1_000_000 } } } });
    department('All departments');
    expect([dec('acc:500-0003'), dec('total:tradingIncome')]).toEqual(['45,000.00', '60,000.00']);
    expect(box(`2026-12 ${SOFA} amount`).title).toContain('Typed for South');
  });

  test('a % is of that showroom’s own sales; emptied, its usual part is back', async () => {
    await draw('&fdept=showroom');
    type(`2026-12 ${RENT} North percent`, '10');
    expect([pair(`2026-12 ${RENT} North`), dec(`acc:${RENT}`)]).toEqual([['4,000.00', '10.0%'], '4,000.00']);
    expect(box(`2026-12 ${RENT} North percent`).title).toMatch(/^10% of its own sales\. Typed\. Its part of the company's figure is 5,000\.00\./);
    type(`2026-12 ${RENT} North percent`, '');
    expect(pair(`2026-12 ${RENT} North`)).toEqual(['5,000.00', '12.5%']);
  });

  test('added up, a line’s % is of the sales of all those ticked, whichever of them has the line', async () => {
    await draw('&fdept=showroom');
    type(`2026-12 ${SOFA} South amount`, '10000');
    const pct = (...ids: string[]) => ids.map((id) => sharesOn(id, null)[1]);
    expect([dec('total:tradingIncome'), ...pct('acc:500-0001', `acc:${SOFA}`, `acc:${RENT}`, 'total:expenses')]).toEqual(['50,000.00', '20.0%', '80.0%', '10.0%', '10.0%']);
    expect([dec('acc:500-0001'), dec('acc:601-0001'), dec('acc:601-0003'), ...pct('acc:601-0001', 'acc:601-0003')]).toEqual(['10,000.00', '6,000.00', '18,666.67', '60.0%', '46.7%']);
    expect([sharesOn('acc:601-0003', SOUTH)[1], sharesOn('total:costOfSales', NORTH)[1], sharesOn('between:charge:ga', SOUTH)[1]]).toEqual(['46.7%', '50.0%', '(8.0%)']);
    tick('Others');
    expect(pct('acc:900-A014', `acc:${RENT}`, 'total:expenses')).toEqual(['12.0%', '10.0%', '22.0%']);
  });

  test('what was typed for the showrooms and Exhibition as one is each one’s part of it; one typed over, the others keep theirs', async () => {
    stored = { ...stored, departments: { '2026-12': { '900-A014': { showroom: { amtSen: 1_600_000 } } } } };
    await draw('&fdept=exhibition');
    expect(pair('2026-12 900-A014')[0]).toBe('4,000.00');
    type('2026-12 900-A014 amount', '1000');
    expect(pair('2026-12 900-A014')[0]).toBe('1,000.00');
    expect((await save()).departments).toEqual({ '2026-12': { '900-A014': { exhibition: { amtSen: 100_000 }, others: { amtSen: 1_200_000 } } } });
    department('All departments');
    expect(pair('2026-12 900-A014')[0]).toBe('13,000.00');
  });

  test('one ticked alone, or named in the address, is its own page: its boxes on the lines, the suppliers only read', async () => {
    await draw('&fdept=showroom');
    tick('South');
    expect(screen.getByRole('table', { name: 'Forecast P&L, Actual, North' })).toBeTruthy();
    expect(headRows()).toEqual([['Account', 'Total', 'Dec 2026', 'Jan 2027']]);
    expect(pair(`2026-12 ${RENT}`)).toEqual(['5,000.00', '12.5%']);
    expect(box(`2026-12 ${SOFA} amount`).title).toBe("Its part of the company's 35,000.00, by its own orders: the deposits of its new ones, as typed for it on Performance or at their 3-month average, and what its earlier ones still owe.");
    expect(box('2026-12 601-0003 amount').title).toBe("Its part of the company's 17,500.00, by its own sales of the product.");
    expect(box(`2026-12 ${RENT} amount`).title).toBe("Its part of the company's 5,000.00, by what each place had of the line over Sep 2026 – Nov 2026.");
    press('Show the suppliers of 601-0003');
    expect([months('sup:601-0003:sup-a'), cellAt('sup:601-0003:sup-a', '2026-12').querySelector('input')]).toEqual([['15,000.00', '30,000.00'], null]);
    tick('South');
    expect(cellAt('acc:500-0003', '12|2026-12').querySelector('input')).not.toBeNull();
  });

  test('its suppliers typed for the company, a purchase line is not typed at a place: its part of their sum is read, and with none there is no box', async () => {
    stored = { ...stored, suppliers: { '2026-12': { '601-0003': { 'sup-a': { bp: 6000 } } } } };
    await draw('&fdept=showroom');
    const SUM = 'Its part of the suppliers’ sum this month. The suppliers are typed on All departments.';
    expect([pair('2026-12 601-0003 North'), box('2026-12 601-0003 North amount').readOnly, box('2026-12 601-0003 North amount').title]).toEqual([['18,000.00', '60.0%'], true, SUM]);
    const none = cellAt('acc:601-0003', '12|2026-12');
    expect([none.textContent, none.title, none.querySelector('input')]).toEqual(['', SUM, null]);
    expect(pair('2027-01 601-0003 South')).toEqual(['', '']);
  });

  test('how the company’s sales are worked out is not on a place’s page; what a place pays G&A is said there', async () => {
    await draw('&fdept=11');
    expect(row('auto')).toBeNull();
    press('About these figures');
    expect(screen.getByText(/^Typed for this place only\. Its part of the company's figures: its sales follow the orders typed for it on Performance/)).toBeTruthy();
    expect(screen.getByText('Pays G&A 8% of the sales excluding service.')).toBeTruthy();
    department('G&A');
    expect([rowIds().includes('auto'), dec('between:charge:ga')]).toEqual([true, '4,000.00']);
  });

  test('what Others holds is said while it is not ticked; none ticked, no table', async () => {
    await draw('&fdept=showroom');
    const said = () => screen.queryByText(/^Others is not ticked/)?.textContent ?? null;
    expect(said()).toBe('Others is not ticked: RM 12,000.00 of expenses with no showroom written on them are not in these figures.');
    tick('Others');
    expect([said(), dec('acc:900-A014', 'others'), dec('acc:900-A014')]).toEqual([null, '6,000.00', '6,000.00']);
    for (const name of ['North', 'South', 'Others']) tick(name);
    expect(screen.getByText('Tick at least one showroom.')).toBeTruthy();
    expect(document.querySelector('tr[data-row]')).toBeNull();
  });

  test('what is no number stays in its showroom’s column, holds Save back, and is gone back to with its group open', async () => {
    stored = { ...stored, layout: { stored: true, blocks: { ...stored.layout.blocks, expenses: [{ kind: 'category', id: 'office', label: 'Office', children: [{ kind: 'account', code: RENT }] }] } } };
    await draw('&fdept=showroom');
    type(`2026-12 ${RENT} South amount`, 'ten');
    press('Close Office');
    expect(row(`acc:${RENT}`)).toBeNull();
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toBe('December 2026, 900-R048 · RENTAL NORTH, South: Enter a number, like 1980 or 45.');
    expect([box(`2026-12 ${RENT} South amount`).value, document.activeElement === box(`2026-12 ${RENT} South amount`)]).toEqual(['ten', true]);
    expect(sent).toEqual([]);
    department('G&A');
    press('Save');
    await waitFor(() => expect(box(`2026-12 ${RENT} amount`).value).toBe('ten'));
    expect(ticked()).toEqual([['North', false], ['South', true], ['Others', false]]);
  });

  test('a figure opens, in the Total each showroom’s part and the lines booked for those ticked, in a showroom’s column its own', async () => {
    await draw('&fdept=showroom');
    const panel = () => screen.getAllByRole('table').map((t) => t.closest('tr')?.textContent ?? '').find((t) => t !== '') ?? '';
    const lines = (showrooms: string) => `/acc-events/departments/lines?view=dept&dbasis=actual&from=2026-09-01&to=2026-11-30&block=expenses&d=showroom&showrooms=${showrooms}&keys=900-R048`;
    fireEvent.click(within(cellAt(`acc:${RENT}`, '2026-12')).getByRole('button'));
    expect(panel()).toContain('Dec 2026 · Showroom · forecast');
    press('Show the lines booked over Sep 2026 – Nov 2026');
    await waitFor(() => expect(asked.at(-1)).toBe(lines('11%2C12')));
    press('Where RENTAL NORTH, Dec 2026 · North comes from');
    expect(panel()).toContain('Dec 2026 · North · forecast');
    await waitFor(() => expect(asked.at(-1)).toBe(lines('11')));
    expect(within(cellAt(`acc:${RENT}`, '12|2026-12')).queryByRole('button')).toBeNull();
    fireEvent.click(within(cellAt('total:expenses', '11|T')).getByRole('button'));
    expect(panel()).toContain('Dec 2026 – Jan 2027 · North · forecast');
    fireEvent.click(within(cellAt('between:charge:ga', '11|2026-12')).getByRole('button'));
    expect(panel()).toContain('Dec 2026 · North · forecast');
  });

  test('lines the layout has in blocks that read the other way: each showroom’s figure turned round, its % still of its sales, what is typed its amount', async () => {
    const placed = (...codes: string[]) => codes.map((code) => ({ kind: 'account' as const, code }));
    stored = { ...stored, layout: { stored: true, blocks: { ...stored.layout.blocks, otherIncome: placed(RENT), costOfSales: placed(SOFA) } } };
    await draw('&fdept=showroom');
    expect([months(`acc:${RENT}`), months(`acc:${RENT}`, NORTH), pair(`2026-12 ${RENT} North`)]).toEqual([['(5,000.00)', '(5,000.00)'], ['(5,000.00)', '(5,000.00)'], ['(5,000.00)', '(12.5%)']]);
    expect([dec(`acc:${SOFA}`), dec(`acc:${SOFA}`, NORTH), pair('2026-12 601-0003 North')]).toEqual(['(30,000.00)', '(30,000.00)', ['15,000.00', '50.0%']]);
    expect([dec('total:tradingIncome'), dec('gross'), dec('total:otherIncome'), dec('net')]).toEqual(['10,000.00', '20,000.00', '(5,000.00)', '11,800.00']);
    type(`2026-12 ${RENT} South amount`, '1000');
    type(`2026-12 ${SOFA} South amount`, '10000');
    expect([dec(`acc:${RENT}`, SOUTH), dec(`acc:${RENT}`), dec(`acc:${SOFA}`, SOUTH), pair('2026-12 601-0003 South')]).toEqual(['(1,000.00)', '(6,000.00)', '(10,000.00)', ['4,666.67', '46.7%']]);
    expect((await save()).departments).toEqual({ '2026-12': { [RENT]: { 12: { amtSen: 100_000 } }, [SOFA]: { 12: { amtSen: 1_000_000 } } } });
    fireEvent.click(within(cellAt(`acc:${RENT}`, '2026-12')).getByRole('button'));
    press('Show the lines booked over Sep 2026 – Nov 2026');
    await waitFor(() => expect(asked.at(-1)).toBe('/acc-events/departments/lines?view=dept&dbasis=actual&from=2026-09-01&to=2026-11-30&block=otherIncome&d=showroom&showrooms=11%2C12&keys=900-R048'));
  });

  test('someone who may not write: each showroom’s figures, no box', async () => {
    auth.write = false;
    await draw('&fdept=showroom');
    expect(document.querySelector('table input[type="text"]')).toBeNull();
    expect([months(`acc:${SOFA}`, NORTH), months(`acc:${SOFA}`, SOUTH)]).toEqual([['30,000.00', '60,000.00'], ['', '']]);
    press('About these figures');
    expect(screen.getByText('The showrooms ticked, side by side in every month, then their Total. A showroom’s % is of its own sales.')).toBeTruthy();
  });

  test('over the whole range a column for each showroom and the Total, under no heading; one month alone, the same three', async () => {
    await draw('&fdept=showroom&fm=whole');
    expect(headRows()).toEqual([['Account', 'North', 'South', 'Total']]);
    expect(row(`acc:${SOFA}`).querySelectorAll('td[data-col]')).toHaveLength(4);
    expect([figuresOn(`acc:${SOFA}`, NORTH), figuresOn(`acc:${SOFA}`, null)]).toEqual([['90,000.00'], ['90,000.00']]);
    fireEvent.click(within(screen.getByRole('group', { name: 'Whole range or by month' })).getByRole('button', { name: 'By month' }));
    expect(headRows()).toHaveLength(2);
  });
});

test('sales typed for a showroom on Performance are its new orders here', async () => {
  await draw('&fdept=showroom');
  view('Performance');
  await screen.findByRole('table', { name: /^Forecast P&L, Performance/ });
  type('2026-12 500-0003 · SOFA, South amount', '40000');
  await waitFor(() => expect(performance).toEqual({ '2026-12': { 'acc:500-0003': { 12: { amtSen: 4_000_000 } } } }));
  view('Actual');
  await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
  await waitFor(() => expect(senOf(dec('acc:500-0003', SOUTH)!)).toBeGreaterThan(0));
  expect(asked.filter((p) => p === '/accounting/forecast/actual-departments')).toHaveLength(2);
});

test('the Excel: the showrooms in its title and under every month, each with its own figures, and what is left out', async () => {
  await draw('&fdept=showroom');
  press('Excel');
  await waitFor(() => expect(xlsx).toHaveBeenCalledTimes(1));
  const [sheet, file] = xlsx.mock.calls[0] as [ReportSheet, string];
  expect([file, sheet.title]).toEqual(['forecast-pnl-2026-12-to-2027-01-showroom.xlsx', 'Forecast P&L · Showroom: North, South']);
  expect(sheet.meta).toContainEqual({ label: 'Not in these figures', value: 'Others: RM 12,000.00 of expenses with no showroom written on them' });
  const { columns, rows } = sheet.tables[0]!;
  const under = (over: string) => ['North', 'South', 'Total'].flatMap((label) => [{ over, group: undefined, label }, { over, group: undefined, label: '%' }]);
  expect(columns.map(({ over, group, label }) => ({ over, group, label }))).toEqual([...under('Dec 2026 – Jan 2027'), ...under('Dec 2026'), ...under('Jan 2027')]);
  expect(rows.find((r) => r.label === 'RENTAL NORTH')!.cells).toEqual([1_000_000, 8.3, '', '', 1_000_000, 8.3, 500_000, 12.5, '', '', 500_000, 12.5, 500_000, 6.3, '', '', 500_000, 6.3]);
  expect(rows.map((r) => r.label)).not.toContain('North');
});

describe('beside the forecast', () => {
  const open = async (search: string) => {
    page(`ffrom=2026-11-01&fto=2026-12-31${search}`);
    await screen.findByRole('table', { name: /^Forecast P&L, Actual/ });
    await waitFor(() => expect(cellAt('acc:500-0003', `A:${NOV}`).textContent).not.toBe(''));
  };
  const november = (id: string, on: string | null = null) => figuresOn(id, on).slice(0, 3);

  test('each showroom’s Actual, its forecast kept and the difference, then those of the Total; a % is of its own sales', async () => {
    await open('&fdept=showroom');
    const kinds = ['Actual', 'Forecast', 'Difference'];
    expect(headRows()).toEqual([['Account', 'Nov 2026', 'Dec 2026'], ['North', 'South', 'Total', 'North', 'South', 'Total'], Array.from({ length: 6 }, () => kinds).flat()]);
    expect(asked.filter((p) => p.startsWith('/acc-events/departments/dept?'))).toEqual(['/acc-events/departments/dept?d=showroom&dbasis=actual&from=2026-11-01&to=2026-12-31']);
    expect(november('acc:500-0003')).toEqual(['25,000.00', '30,000.00', '(5,000.00)']);
    expect([november('acc:500-0003', NORTH), november('acc:500-0003', SOUTH)]).toEqual([['20,000.00', '30,000.00', '(10,000.00)'], ['5,000.00', '', '5,000.00']]);
    expect([november('net', NORTH), november('net', SOUTH), november('net')]).toEqual([['3,400.00', '11,800.00', '(8,400.00)'], ['2,100.00', '', '2,100.00'], ['5,500.00', '11,800.00', '(6,300.00)']]);
    expect(sharesOn(`acc:${RENT}`, NORTH).slice(0, 2)).toEqual(['25.0%', '12.5%']);
    tick('South');
    expect([november(`acc:${RENT}`), sharesOn(`acc:${RENT}`, null).slice(0, 2)]).toEqual([['5,000.00', '5,000.00', ''], ['25.0%', '12.5%']]);
    press('About these figures');
    expect(screen.queryByText(/^The forecast kept has the showrooms and Exhibition as one/)).toBeNull();
  });

  test('a forecast kept with the showrooms as one is told apart here, and says so', async () => {
    kept = keptWith({ ...SPLIT, places: null });
    await open('&fdept=11');
    expect([november(`acc:${SOFA}`), november(`acc:${RENT}`)]).toEqual([['20,000.00', '30,000.00', '(10,000.00)'], ['5,000.00', '5,000.00', '']]);
    const SAID = 'The forecast kept has the showrooms and Exhibition as one: each has its usual share of it here, as over Sep 2026 – Nov 2026.';
    expect(box(`${NOV} ${SOFA} amount`).title).toBe(`Its part of the company's 35,000.00. ${SAID}`);
    press('About these figures');
    expect(screen.getByText(SAID)).toBeTruthy();
  });

  test('Back from a document opened under a showroom’s figure: the same lines stand under it', async () => {
    const line = {
      id: 'l1', month: NOV, day: '2026-11-03', accountCode: RENT, accountName: 'RENTAL NORTH', ref: 'JE-1', doc: 'PV-0001', document: { kind: 'PV', id: 'pv-1', number: 'PV-0001' },
      text: 'November rent', dept: 'showroom', team: null, sen: 500_000, source: 'ledger',
    } satisfies DeptLines['lines'][number];
    const others = fetched.getMockImplementation()!;
    fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) =>
      (path.startsWith('/acc-events/departments/lines?') ? Promise.resolve({ lines: [line], totalSen: 500_000, releaseEstimate: null, oldOrders: null } satisfies DeptLines) : others(path, init)));
    const first = page('ffrom=2026-11-01&fto=2026-12-31&fdept=showroom');
    await waitFor(() => expect(cellAt(`acc:${RENT}`, `11|A:${NOV}`).textContent).not.toBe(''));
    fireEvent.click(within(cellAt(`acc:${RENT}`, `11|A:${NOV}`)).getByRole('button'));
    fireEvent.click(await screen.findByRole('link', { name: 'PV-0001' }));
    first.unmount();
    await open('&fdept=showroom');
    expect(await screen.findByRole('link', { name: 'PV-0001' })).toBeTruthy();
  });

  test('a month gone by is typed for one showroom too, the others keeping the forecast kept', async () => {
    await open('&fdept=showroom');
    type(`${NOV} ${SOFA} South amount`, '1000');
    expect([november('acc:500-0003', NORTH), november('acc:500-0003', SOUTH), november('acc:500-0003')])
      .toEqual([['20,000.00', '30,000.00', '(10,000.00)'], ['5,000.00', '1,000.00', '4,000.00'], ['25,000.00', '31,000.00', '(6,000.00)']]);
    expect((await save()).past?.departments).toEqual({ [NOV]: { [SOFA]: { 12: { amtSen: 100_000 } } } });
  });
});
