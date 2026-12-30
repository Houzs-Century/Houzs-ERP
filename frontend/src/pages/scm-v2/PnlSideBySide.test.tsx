/* The company's P&L views side by side, All departments of the Department P&L (owner 2026-11-25:
   一张表并排; 2026-12-04: the Overall P&L moved under the Department P&L). Pinned:
   one table on the P&L's rows, a column per view named in the address (each
   with its % of its own sales), then the difference — Actual less Forecast —
   on every line a view names; an old link's Performance left out (owner
   2026-11-28: Remove Performance View 的 P&L), its own lines with it; the
   range read as its whole months; no Forecast for the months, said, and its
   column left out; a view the reader may not open left out; one view is not
   a table. By month (the same day: 可以by month 显示两份以上吗？): the Total
   over the months, then each month newest first, each the server's read for
   it, the views and their differences under its name; a month with no
   forecast left blank there and said; the range's newest 12 months at most.
   Performance beside the Forecast's Performance (owner 2026-12-04: 「这个没有办法看performance
   vs forecast performance?」): All departments on orders and the Forecast P&L with its fairs,
   read only for a company that sells at fairs, the two on the forecast's rows with their
   difference; by month each month its own All departments read, a month with no fair and no
   forecast month said; one that sells in its showrooms (owner 2026-12-28) by place, on its
   accounts, with no fair read. The replies are made up in the server's own shape. */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { LaidNode } from '../../vendor/scm/lib/report-layout';
import type { PnlViewSide, PnlViewsPayload } from '../../vendor/scm/lib/pnl-views-queries';
import type { ForecastDepartmentsResponse, ForecastFairsResponse, ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import type { TypedGrid } from '../../vendor/shared/forecast-pnl';
import departments from './DepartmentPnl.fixture.json';
import { PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';

const { fetchMock, auth } = vi.hoisted(() => ({
  fetchMock: vi.fn(async (_path: string): Promise<unknown> => ({})),
  auth: { access: new Set<string>() },
}));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (path: string) => fetchMock(path) }));
vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ user: null, can: () => false, pageAccess: (k: string) => (auth.access.has(k) ? 'full' : 'none') }),
}));

import { PnlSideBySideTab, differencesOf, monthPeriods, sideBySideColumns, sideBySideLegend } from './PnlSideBySide';

const acct = (code: string, name: string, amountSen: number, base: number): LaidNode =>
  ({ kind: 'account', id: `acc:${code}`, label: `${code} · ${name}`, code, key: code, amountSen, pct: Math.round((amountSen / base) * 1000) / 10, children: [] });
const cat = (id: string, label: string, kids: LaidNode[], base: number): LaidNode => {
  const amountSen = kids.reduce((s, k) => s + k.amountSen, 0);
  return { kind: 'category', id, label, amountSen, pct: Math.round((amountSen / base) * 1000) / 10, children: kids };
};
const side = (salesSen: number, cost: LaidNode[], costSen: number, expenseSen: number): PnlViewSide => ({
  layout: {
    baseSen: salesSen,
    tradingIncome: [cat('pl:sales', 'Sales', [acct('500-0001', 'SALES OF BEDDING', salesSen, salesSen)], salesSen)],
    costOfSales: cost,
    otherIncome: [],
    expenses: [cat('pl:general', 'Administrative expense', [acct('900-O001', 'OFFICE EXPENSE', expenseSen, salesSen)], salesSen)],
    taxation: [],
  },
  taxation: [],
  totals: {
    tradingIncomeSen: salesSen, costOfSalesSen: costSen, grossProfitSen: salesSen - costSen, otherIncomeSen: 0,
    expensesSen: expenseSen, profitBeforeTaxSen: salesSen - costSen - expenseSen, taxationSen: 0, netProfitSen: salesSen - costSen - expenseSen,
  },
});
const ORDERS_COST: LaidNode = { kind: 'account', id: 'acc:orders-cost', label: 'Cost of the goods on the orders', amountSen: 600_000_00, pct: 50, children: [] };
const payload = (withForecast: boolean): PnlViewsPayload => ({
  from: '2026-11-01', to: '2026-11-30', months: ['2026-11'],
  actual: side(1_000_000_00, [acct('601-0001', 'PURCHASE OF BEDDING', 550_000_00, 1_000_000_00)], 550_000_00, 100_000_00),
  performance: side(1_200_000_00, [ORDERS_COST], 600_000_00, 100_000_00),
  forecast: withForecast ? side(1_500_000_00, [acct('601-0001', 'PURCHASE OF BEDDING', 750_000_00, 1_500_000_00)], 750_000_00, 120_000_00) : null,
});

const draw = (search: string) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[`/scm/accounting?tab=pnlviews${search}`]}>
      <QueryClientProvider client={qc}><PnlSideBySideTab /></QueryClientProvider>
    </MemoryRouter>,
  );
};
const table = () => screen.findByRole('table', { name: 'All departments, views side by side' });
const rowText = (t: HTMLElement, text: string) => within(t).getAllByRole('row').find((r) => r.textContent.includes(text))?.textContent ?? '';
const heads = (t: HTMLElement) => within(t).getAllByRole('columnheader').map((h) => h.textContent);

beforeEach(() => {
  auth.access = new Set(['scm.finance', 'scm.finance.accounting', 'scm.finance.reports', 'scm.finance.forecast']);
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => payload(true));
});

describe('the columns', () => {
  test('a view each, then Actual less the Forecast where the Forecast is on', () => {
    expect(differencesOf(['actual', 'forecast'])).toEqual([['actual', 'forecast']]);
    expect(differencesOf(['actual'])).toEqual([]);
    expect(sideBySideColumns(['actual', 'forecast'], [{ key: null, label: 'Nov 2026', from: '2026-11-01', to: '2026-11-30' }], 'fairs')
      .map((c) => [c.key, c.label, c.kind, c.pct, c.group?.label ?? null])).toEqual([
      ['actual', 'Actual', 'period', true, null], ['forecast', 'Forecast', 'period', true, null], ['actual-forecast', 'Actual − Forecast', 'change', false, null],
    ]);
  });

  test('by month: the views and their difference under each period’s name, keyed by the period', () => {
    const cols = sideBySideColumns(['actual', 'forecast'], monthPeriods('2026-10-01', '2026-11-30', '2026-12-05'), 'fairs');
    expect(cols.map((c) => [c.key, c.label, c.group?.label])).toEqual([
      ['total:actual', 'Actual', 'Total'], ['total:forecast', 'Forecast', 'Total'], ['total:actual-forecast', 'Actual − Forecast', 'Total'],
      ['2026-11:actual', 'Actual', 'Nov 2026'], ['2026-11:forecast', 'Forecast', 'Nov 2026'], ['2026-11:actual-forecast', 'Actual − Forecast', 'Nov 2026'],
      ['2026-10:actual', 'Actual', 'Oct 2026'], ['2026-10:forecast', 'Forecast', 'Oct 2026'], ['2026-10:actual-forecast', 'Actual − Forecast', 'Oct 2026'],
    ]);
    expect(cols.filter((c) => c.group?.key === '2026-10').map((c) => [c.from, c.to])).toEqual(Array(3).fill(['2026-10-01', '2026-10-31']));
  });

  /* Owner 2026-12-22 「帮我用颜色区分吧，pnl 那边也是，不然看了很乱」: with two views or more each in its colour — Performance
     blue as the Cash Flow's orders, a forecast purple, a difference grey, Actual plain — and a legend naming them. */
  test('two views or more: each its colour and its mark, the differences grey, a legend; one view alone plain', () => {
    const nov = [{ key: null, label: 'Nov 2026', from: '2026-11-01', to: '2026-11-30' }];
    expect(sideBySideColumns(['actual', 'performance', 'forecast'], nov, 'fairs').map((c) => [c.key, c.mark ?? null, c.tint ?? null])).toEqual([
      ['actual', 'petrol', null], ['performance', 'blue', 'orders'], ['forecast', 'violet', 'forecast'],
      ['actual-forecast', null, 'difference'], ['performance-forecast', null, 'difference'],
    ]);
    expect(sideBySideLegend(['actual', 'performance', 'forecast'], 'fairs').map((it) => [it.label, it.tint, it.says])).toEqual([
      ['Actual', null, 'by sales invoice'], ['Performance', 'orders', 'by sales order'], ['Forecast Performance', 'forecast', 'by the fairs'],
      ['Difference', 'difference', 'the first less the second'],
    ]);
    expect(sideBySideLegend(['actual', 'forecast'], 'fairs').map((it) => [it.label, it.tint, it.says])).toEqual([
      ['Actual', null, 'by sales invoice'], ['Forecast', 'forecast', 'the targets'], ['Difference', 'difference', 'the first less the second'],
    ]);
    expect(sideBySideLegend(['actual', 'performance'], 'fairs').map((it) => it.label)).toEqual(['Actual', 'Performance']);
    expect(sideBySideColumns(['forecast'], nov, 'fairs').map((c) => c.tint ?? null)).toEqual([null]);
    expect(sideBySideLegend(['forecast'], 'fairs')).toEqual([]);
  });
});

describe('by month’s periods', () => {
  test('the Total over the months, then each month newest first; the month still running says to which day', () => {
    expect(monthPeriods('2026-09-01', '2026-11-30', '2026-11-25').map((p) => [p.key, p.label, p.sub ?? '', p.from, p.to])).toEqual([
      ['total', 'Total', '3 months', '2026-09-01', '2026-11-30'],
      ['2026-11', 'Nov 2026', 'to 2026/11/25', '2026-11-01', '2026-11-30'],
      ['2026-10', 'Oct 2026', '', '2026-10-01', '2026-10-31'],
      ['2026-09', 'Sep 2026', '', '2026-09-01', '2026-09-30'],
    ]);
  });

  test('one month is that month alone; a longer range its newest 12 months', () => {
    expect(monthPeriods('2026-10-01', '2026-10-31', '2026-11-25').map((p) => p.key)).toEqual(['2026-10']);
    const long = monthPeriods('2025-10-01', '2026-11-30', '2026-11-25');
    expect(long).toHaveLength(13);
    expect(long[0]).toMatchObject({ key: 'total', sub: '12 months', from: '2025-12-01', to: '2026-11-30' });
    expect(long.at(-1)?.key).toBe('2025-12');
  });
});

describe('the table', () => {
  test('Actual and Forecast on the P&L’s rows with their difference; an old link’s Performance left out; the range read as its whole months', async () => {
    draw('&views=actual,performance,forecast&from=2026-11-01&to=2026-11-25');
    const t = await table();
    expect(fetchMock).toHaveBeenCalledWith('/accounting/reports/pnl-views?from=2026-11-01&to=2026-11-30');
    for (const h of ['Actual', 'Forecast', 'Actual − Forecast']) expect(heads(t).some((x) => x.startsWith(h))).toBe(true);
    expect(heads(t).some((x) => x.includes('Performance'))).toBe(false);
    const sales = rowText(t, 'SALES OF BEDDING');
    expect(sales).toContain('1,000,000.00');
    expect(sales).toContain('1,500,000.00');
    expect(sales).toContain('(500,000.00)');
    expect(sales).not.toContain('1,200,000.00');
    expect(within(t).queryByText('Cost of the goods on the orders')).toBeNull();
    expect(rowText(t, 'NET PROFIT')).toContain('350,000.00');
    expect(screen.getByText(/Each % is of that view’s own sales/)).toBeTruthy();
  });

  test('Actual alone (an old Actual and Performance link) is not a table', async () => {
    draw('&views=actual,performance&from=2026-11-01&to=2026-11-30');
    expect(await screen.findByText('Turn on the Forecast with Actual or Performance above to see them side by side.')).toBeTruthy();
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
  });

  test('no Forecast for the months: said, and its column left out', async () => {
    fetchMock.mockImplementation(async () => payload(false));
    draw('&views=actual,forecast&from=2026-11-01&to=2026-11-30');
    expect(await screen.findByText(/No forecast for Nov 2026/)).toBeTruthy();
    const t = await table();
    expect(heads(t).some((h) => h.startsWith('Actual'))).toBe(true);
    expect(heads(t).some((h) => h.startsWith('Forecast') || h.includes('− Forecast'))).toBe(false);
  });

  test('the Show switch reads the table month by month', async () => {
    draw('&views=actual,forecast&from=2026-09-01&to=2026-11-30');
    await table();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'By month' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/accounting/reports/pnl-views?from=2026-09-01&to=2026-09-30'));
    expect(screen.getByRole('button', { name: 'By month' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('a view the reader may not open is left out; one view is not a table', async () => {
    auth.access = new Set(['scm.finance', 'scm.finance.accounting', 'scm.finance.reports']);
    draw('&views=actual,forecast&from=2026-11-01&to=2026-11-30');
    expect(await screen.findByText('Turn on the Forecast with Actual or Performance above to see them side by side.')).toBeTruthy();
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
  });
});

describe('by month', () => {
  const reply = (actualSen: number, perfSen: number, forecastSen: number | null): PnlViewsPayload => ({
    from: '', to: '', months: [],
    actual: side(actualSen, [acct('601-0001', 'PURCHASE OF BEDDING', actualSen / 2, actualSen)], actualSen / 2, 0),
    performance: side(perfSen, [{ ...ORDERS_COST, amountSen: perfSen / 2 }], perfSen / 2, 0),
    forecast: forecastSen === null ? null : side(forecastSen, [acct('601-0001', 'PURCHASE OF BEDDING', forecastSen / 2, forecastSen)], forecastSen / 2, 0),
  });
  const PATH = (from: string, to: string) => `/accounting/reports/pnl-views?from=${from}&to=${to}`;
  const BY_PATH: Record<string, PnlViewsPayload> = {
    [PATH('2026-09-01', '2026-11-30')]: reply(600_000_00, 710_000_00, 610_000_00),
    [PATH('2026-11-01', '2026-11-30')]: reply(300_000_00, 330_000_00, 360_000_00),
    [PATH('2026-10-01', '2026-10-31')]: reply(200_000_00, 260_000_00, 250_000_00),
    [PATH('2026-09-01', '2026-09-30')]: reply(100_000_00, 120_000_00, null),
  };
  const amounts = (t: HTMLElement, text: string) => {
    const row = within(t).getAllByRole('row').find((r) => r.textContent.includes(text))!;
    return within(row).getAllByRole('cell').map((td) => td.textContent.replace(td.querySelector('[data-pct]')?.textContent ?? '', ''));
  };
  const headings = (t: HTMLElement) => within(t).getAllByRole('columnheader').filter((h) => h.getAttribute('scope') === 'colgroup').map((h) => h.textContent);

  beforeEach(() => {
    fetchMock.mockImplementation(async (path: string) => BY_PATH[path] ?? payload(true));
  });

  test('the Total, then each month newest first, each its own read: the views and their difference under its name', async () => {
    draw('&views=actual,forecast&from=2026-09-01&to=2026-11-25&by=month');
    const t = await table();
    expect(fetchMock.mock.calls.map((c) => c[0]).sort()).toEqual(Object.keys(BY_PATH).sort());
    expect(headings(t)).toEqual([
      expect.stringMatching(/^Total3 months/), expect.stringMatching(/^Nov 2026/), expect.stringMatching(/^Oct 2026/), expect.stringMatching(/^Sep 2026/),
    ]);
    expect(within(t).queryByText('Cost of the goods on the orders')).toBeNull();
    expect(screen.getByText(/By month: the Total over the months, then each month, newest first/)).toBeTruthy();
  });

  test('a month with no forecast: its Forecast and differences blank, and said', async () => {
    draw('&views=actual,forecast&from=2026-09-01&to=2026-11-30&by=month');
    expect(await screen.findByText('No forecast for Sep 2026 — the Forecast P&L has none for that month.')).toBeTruthy();
    const t = await table();
    expect(amounts(t, 'SALES OF BEDDING')).toEqual([
      '600,000.00', '610,000.00', '(10,000.00)',
      '300,000.00', '360,000.00', '(60,000.00)',
      '200,000.00', '250,000.00', '(50,000.00)',
      '100,000.00', '', '',
    ]);
  });
});

describe('Performance beside the Forecast’s Performance', () => {
  const FORECAST: ForecastResponse = {
    months: { '2026-09': { '900-S100': { amtSen: 500_000 } }, '2026-10': { '900-S100': { amtSen: 500_000 } } },
    suppliers: {},
    accounts: [
      { code: '501-0000', name: 'SALES', section: 'SALES', type: 'x' },
      { code: '900-B003', name: 'BOOTH SET UP', section: 'EXPENSES', type: 'x' },
      { code: '900-S100', name: 'STAFF SALARIES & OVERTIME', section: 'EXPENSES', type: 'x' },
    ],
    layout: { stored: true, blocks: { expenses: [{ kind: 'category', id: 'pl:staff', label: 'STAFF COSTS', children: [{ kind: 'account', code: '900-S100' }] }] } },
    sellsAtFairs: true,
  };
  const FAIRS: ForecastFairsResponse = {
    from: '2026-09', to: '2026-10', sellsAtFairs: true, standIns: { sales: ['501-0000'], setup: ['900-B003'] },
    months: [{ month: '2026-09', events: 1, estimated: 0, amounts: { sales: 3_000_000, setup: 300_000 } }],
  };
  const DEPARTMENTS = {
    months: ['2026-08', '2026-09', '2026-10'], columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'ga', label: 'G&A' }], selling: 'exhibition', setupDismantle: null,
    lines: {}, homes: {}, figures: [], between: [], salesShares: {}, rebates: [], places: null,
  };
  const answer = (forecast: ForecastResponse, averages: ForecastDepartmentsResponse = { departments: DEPARTMENTS }, typed: TypedGrid = {}) => async (path: string): Promise<unknown> => {
    if (path === '/accounting/forecast') return forecast;
    if (path === '/accounting/forecast/departments') return averages;
    if (path === '/accounting/forecast/performance') return { months: typed };
    if (path.startsWith('/accounting/forecast/fairs?')) return { ...FAIRS, months: path.includes('from=2026-09') ? FAIRS.months : [] };
    if (path.startsWith('/acc-events/departments/all?dbasis=performance&')) return departments.all;
    throw new Error(`unexpected read ${path}`);
  };
  const asked = () => fetchMock.mock.calls.map((c) => c[0]);

  beforeEach(() => {
    fetchMock.mockImplementation(answer(FORECAST));
  });

  test('the two on the forecast’s rows with their difference, each % of its own sales; the reads', async () => {
    draw('&views=performance,forecast&from=2026-09-01&to=2026-10-31');
    const t = await table();
    expect(asked().sort()).toEqual([
      '/acc-events/departments/all?dbasis=performance&from=2026-09-01&to=2026-10-31', '/accounting/forecast', '/accounting/forecast/departments',
      '/accounting/forecast/fairs?from=2026-09&to=2026-10', '/accounting/forecast/performance',
    ]);
    for (const h of ['Performance', 'Forecast Performance', 'Performance − Forecast']) expect(heads(t).some((x) => x.startsWith(h))).toBe(true);
    const booth = rowText(t, 'Booth setup');
    expect(booth).toContain('8,500.00');
    expect(booth).toContain('3,000.00');
    expect(booth).toContain('5,500.00');
    expect(booth).toContain('19.8%');
    expect(rowText(t, 'STAFF SALARIES')).toContain('(4,830.00)');
    expect(rowText(t, 'Only in Performance')).toBeTruthy();
    expect(rowText(t, 'NET PROFIT')).toContain('(3,375.00)');
    expect(rowText(t, 'NET PROFIT')).toContain('17,000.00');
    expect(within(t).getByText('Booth setup').closest('th')!.getAttribute('title')).toMatch(/^Performance: 900-B003 as on Performance/);
    expect(screen.getByText(/Forecast Performance is the Forecast P&L’s Performance view/)).toBeTruthy();
  });

  test('a line the forecast has not keyed takes its 3-month average', async () => {
    const withDirector: ForecastResponse = { ...FORECAST, accounts: [...FORECAST.accounts, { code: '900-D100', name: 'DIRECTOR REMUNERATION', section: 'EXPENSES', type: 'x' }] };
    const averages: ForecastDepartmentsResponse = { departments: { ...DEPARTMENTS, lines: { '900-D100': { ga: 200_000 } }, homes: { '900-D100': 'ga' } } };
    fetchMock.mockImplementation(answer(withDirector, averages));
    draw('&views=performance,forecast&from=2026-09-01&to=2026-10-31');
    const t = await table();
    const director = rowText(t, 'DIRECTOR REMUNERATION');
    expect(director).toContain('4,100.00');
    expect(director).toContain('4,000.00');
    expect(director).toContain('100.00');
    expect(screen.getByText(/with Finance’s other lines, else their 3-month average/)).toBeTruthy();
  });

  test('a company whose books start on a day: the note says which orders Performance counts (owner 2026-12-30)', async () => {
    const reply = answer(FORECAST);
    fetchMock.mockImplementation(async (path: string) => (path.startsWith('/acc-events/departments/all?') ? { ...departments.all, ordersFrom: '2026-09-01' } : reply(path)));
    draw('&views=performance,forecast&from=2026-09-01&to=2026-10-31');
    await table();
    expect(screen.getByText(/Only orders sold from 2026\/09\/01, the day the books start, are counted/)).toBeTruthy();
    cleanup();
    fetchMock.mockImplementation(reply);
    draw('&views=performance,forecast&from=2026-09-01&to=2026-10-31');
    await table();
    expect(screen.queryByText(/Only orders sold from/)).toBeNull();
  });

  test('what Finance typed over the Performance view is its figure here too', async () => {
    fetchMock.mockImplementation(answer(FORECAST, undefined, { '2026-09': { 'fair:setup': { exhibition: { amtSen: 120_000 } } } }));
    draw('&views=performance,forecast&from=2026-09-01&to=2026-10-31');
    const booth = rowText(await table(), 'Booth setup');
    expect(booth).toContain('1,200.00');
    expect(booth).toContain('7,300.00');
  });

  test('a company that does not sell at fairs: said, and neither the fairs nor Performance read', async () => {
    fetchMock.mockImplementation(answer({ ...FORECAST, sellsAtFairs: false }));
    draw('&views=performance,forecast&from=2026-09-01&to=2026-10-31');
    expect(await screen.findByText(/This company does not sell at fairs/)).toBeTruthy();
    expect(asked()).toEqual(['/accounting/forecast']);
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('a company told apart by place: each product group on its accounts beside the places added up, no fair read', async () => {
    const byPlace: ForecastResponse = { ...FORECAST, months: {}, accounts: PLACE_ACCOUNTS, layout: { stored: true, blocks: {} }, sellsAtFairs: false, sellsInShowrooms: true };
    const typed: TypedGrid = { '2026-09': { 'acc:500-0001': { exhibition: { amtSen: 0 }, 11: { amtSen: 5_000_000 } }, 'acc:900-A014': { all: { amtSen: 700_000 } } } };
    fetchMock.mockImplementation(answer(byPlace, { departments: PLACE_DEPTS }, typed));
    draw('&views=performance,forecast&from=2026-09-01&to=2026-09-30');
    const t = await table();
    expect(asked().filter((x) => x.includes('/fairs'))).toEqual([]);
    const cells = (text: string) => within(within(t).getAllByRole('row').find((r) => r.textContent.includes(text))!).getAllByRole('cell')
      .map((td) => td.textContent.replace(td.querySelector('[data-pct]')?.textContent ?? '', ''));
    expect([cells('BEDDING'), cells('PURCHASE BEDDING'), cells('ADVERTISING')]).toEqual([
      ['43,000.00', '50,000.00', '(7,000.00)'], ['17,000.00', '30,000.00', '(13,000.00)'], ['', '7,000.00', '(7,000.00)'],
    ]);
    expect(within(t).queryByText('Booth setup')).toBeNull();
    expect(heads(t).some((h) => h.startsWith('Forecast Performanceby place'))).toBe(true);
    expect(screen.getByText(/the sales typed for each showroom and Exhibition \(one with none typed for a month at its 3-month average\)/)).toBeTruthy();
  });

  test('one with no Showroom project yet: said, no table', async () => {
    fetchMock.mockImplementation(answer({ ...FORECAST, sellsAtFairs: false, sellsInShowrooms: true }, { departments: null }));
    draw('&views=performance,forecast&from=2026-09-01&to=2026-10-31');
    expect(await screen.findByText('This company does not sell at fairs and has no Showroom project, so its forecast has no Performance view to set beside Performance.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('by month each month is its own read; a month with no fair and no forecast month is said, its Forecast Performance blank', async () => {
    draw('&views=performance,forecast&by=month&from=2026-09-01&to=2026-11-30');
    expect(await screen.findByText('No forecast for Nov 2026 — no fair starts then and the Forecast P&L has none for that month.')).toBeTruthy();
    const t = await table();
    expect(asked().filter((x) => x.startsWith('/acc-events/')).sort()).toEqual([
      '/acc-events/departments/all?dbasis=performance&from=2026-09-01&to=2026-09-30',
      '/acc-events/departments/all?dbasis=performance&from=2026-09-01&to=2026-11-30',
      '/acc-events/departments/all?dbasis=performance&from=2026-10-01&to=2026-10-31',
      '/acc-events/departments/all?dbasis=performance&from=2026-11-01&to=2026-11-30',
    ]);
    expect(asked()).toContain('/accounting/forecast/fairs?from=2026-09&to=2026-11');
    const cells = within(within(t).getAllByRole('row').find((r) => r.textContent.includes('Booth setup'))!).getAllByRole('cell')
      .map((td) => td.textContent.replace(td.querySelector('[data-pct]')?.textContent ?? '', ''));
    expect(cells.slice(3, 6)).toEqual(['8,500.00', '', '']);
  });
});
