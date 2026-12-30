/* The Forecast P&L page (owner 2026-09-21). Pinned: the rows are the P&L's
   tree over the forecast's accounts (categories with subtotals, the unplaced
   under Unassigned); a sales line takes an amount and its % box is read-only;
   keying a % shows the implied amount in grey and keying an amount clears
   the %; the totals follow the shared arithmetic; Add month inherits the
   percentages and starts the amounts blank; Save sends the whole grid and a
   refused save shows the server's sentence naming the cell; empty lines hide
   and show; a purchase line is shared out to its suppliers by what was bought
   from each lately, one of them typed over, the line then their sum; for a
   company that sells at fairs, Actual | Performance, Performance the fairs'
   forecasts with Finance's other lines, else their 3-month average, by
   department — here as someone who may not type sees it; typing over it is
   ForecastPerformance.test.tsx; for one that sells in its showrooms (owner
   2026-12-28) Performance is by place (ForecastPlaces.test.tsx) and a month
   switched off on Actual takes its sales from the ones typed there; the page is
   not left with something typed and not saved without asking. The server half is backend/tests/
   forecastPnl.test.ts, forecastPerformance.test.ts and forecastDepartments.test.ts. */
import type { ReactElement } from 'react';
import { act, fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { LeaveGuardBridge } from '../../components/LeaveGuardBridge';
import { DialogProvider } from '../../hooks/useDialog';
import { allowNextUnload, resetLeaveGuardForTests } from '../../lib/leaveGuard';
import type { ForecastActualDepartmentsResponse, ForecastDepartmentsResponse, ForecastFairsResponse, ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import type { AutoInputs } from '../../vendor/shared/forecast-auto';
import { PLACE_ACCOUNTS, PLACE_DEPTS } from './forecastPlaces.testutil';
import { cellAt, figures, months, row, shares } from './forecastTable.testutil';
import f from './reports/Forecast.module.css';

const DATA: ForecastResponse = {
  months: {
    '2026-09': { '500-0003': { amtSen: 10_000_000 }, '601-0003': { bp: 6000 }, '900-S001': { amtSen: 2_000_000 } },
  },
  accounts: [
    { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
    { code: '520-0000', name: 'DISCOUNT ALLOWED', section: 'SALES ADJUSTMENTS', type: 'INCOME' },
    { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
    { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
    { code: '900-A001', name: 'ADVERT', section: 'EXPENSES', type: 'EXPENSE' },
    { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
  ],
  layout: {
    stored: true,
    blocks: {
      expenses: [
        { kind: 'category', id: 'pl:general', label: 'Administrative expense', children: [
          { kind: 'category', id: 'pl:general:salary', label: 'Salary & related', children: [{ kind: 'account', code: '900-S001' }] },
          { kind: 'category', id: 'pl:general:office', label: 'Office & admin', children: [{ kind: 'account', code: '900-A001' }] },
        ] },
      ],
    },
  },
};
const mutate = vi.fn();
const state = { data: DATA as ForecastResponse | undefined };
const fairs = { data: undefined as ForecastFairsResponse | undefined, asked: [] as unknown[][] };
const NO_AVERAGES: ForecastDepartmentsResponse = {
  departments: {
    months: ['2026-09', '2026-10', '2026-11'], columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'ga', label: 'G&A' }], selling: 'exhibition', setupDismantle: null,
    lines: {}, homes: { '900-S001': 'ga', '900-A001': 'ga' }, figures: [], between: [], salesShares: {}, rebates: [], places: null,
  },
};
const depts = { data: NO_AVERAGES as ForecastDepartmentsResponse | undefined, asked: [] as unknown[][] };
const ACTUAL_SHARES: ForecastActualDepartmentsResponse = {
  departments: {
    months: ['2026-09', '2026-10', '2026-11'], columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }], selling: 'showroom',
    lines: {}, homes: { '500-0003': 'showroom', '601-0003': 'showroom', '900-S001': 'ga', '900-A001': 'ga' }, between: [], service: [], places: null,
  },
};
const auth = { write: true };
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal() as object), getActiveCompanyId: () => 2 }));
vi.mock('../../vendor/scm/lib/forecast-queries', () => ({
  useForecast: () => ({ data: state.data, isLoading: false, isError: false, error: null }),
  useSaveForecast: () => ({ mutate, isPending: false }),
  useForecastFairs: (...a: unknown[]) => { fairs.asked.push(a); return { data: fairs.data, isLoading: false, isError: false, error: null }; },
  useForecastDepartments: (...a: unknown[]) => { depts.asked.push(a); return { data: depts.data, isLoading: false, isError: false, error: null }; },
  useForecastActualDepartments: () => ({ data: ACTUAL_SHARES, isError: false, error: null }),
  useForecastTyped: () => ({ data: { months: {} }, isError: false, error: null }),
  useTypeForecast: (saved: unknown) => ({ typed: saved, type: vi.fn() }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));
vi.mock('./useForecastCompare', () => ({
  useForecastCompare: () => ({
    on: false, setOn: () => {}, offered: false, shows: false, past: [], forecasts: new Map(), views: {}, says: () => null, revenue: new Map(), current: null,
    others: () => ({}), teams: () => null, newOrders: () => null, waiting: false, problem: null,
  }),
}));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));
const { ForecastPnl } = await import('./ForecastPnl');
const render = (ui: ReactElement) => {
  const client = new QueryClient();
  return renderBare(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}><DialogProvider>{children}</DialogProvider></QueryClientProvider> });
};

const amount = (m: string, code: string) => screen.getByLabelText(`${m} ${code} amount`) as HTMLInputElement;
const percent = (m: string, code: string) => screen.getByLabelText(`${m} ${code} percent`) as HTMLInputElement;
const key = (el: HTMLInputElement, value: string) => { fireEvent.focus(el); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };

const WHILE_SEPTEMBER_IS_AHEAD = new Date('2026-08-15T04:00:00Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(WHILE_SEPTEMBER_IS_AHEAD);
  auth.write = true; mutate.mockReset(); state.data = DATA; fairs.data = undefined; fairs.asked = []; depts.data = NO_AVERAGES; depts.asked = [];
  return () => { vi.useRealTimers(); };
});

const addMonth = (m: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add month' }));
  fireEvent.change(screen.getByLabelText('Month to add'), { target: { value: m } });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
};

describe('the Forecast P&L page', () => {
  test('lays the accounts on the tree, reads the saved cells and the implied figures, and hides the empty lines', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(screen.getByText('Trading income')).toBeTruthy();
    expect(screen.getByText('Administrative expense')).toBeTruthy();
    expect(screen.getByText('Salary & related')).toBeTruthy();
    expect(screen.getByText('SALES OF SOFA')).toBeTruthy();
    expect(amount('2026-09', '500-0003').value).toBe('100,000.00');
    expect(percent('2026-09', '601-0003').value).toBe('60.0%');
    expect(amount('2026-09', '601-0003').placeholder).toBe('60,000.00');
    expect(amount('2026-09', '900-S001').value).toBe('20,000.00');
    expect(percent('2026-09', '900-S001').placeholder).toBe('20.0%');
    expect([figures('gross'), shares('gross'), figures('net'), figures('total:expenses')]).toEqual([['40,000.00'], ['40.0%'], ['20,000.00'], ['20,000.00']]);
    expect(screen.queryByLabelText('2026-09 500-0003 percent')).toBeNull();
    expect(screen.queryByText('ADVERT')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Empty lines' }));
    expect(screen.getByText('ADVERT')).toBeTruthy();
    expect(screen.getByText('DISCOUNT ALLOWED')).toBeTruthy();
  });

  test('keying an amount moves every implied figure; keying the other box clears the first; the page says it is not saved', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    key(amount('2026-09', '500-0003'), '200000');
    expect(amount('2026-09', '601-0003').placeholder).toBe('120,000.00');
    expect(figures('gross')).toEqual(['80,000.00']);
    expect(percent('2026-09', '900-S001').placeholder).toBe('10.0%');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    key(amount('2026-09', '601-0003'), '50,000');
    expect(percent('2026-09', '601-0003').value).toBe('');
    expect(percent('2026-09', '601-0003').placeholder).toBe('25.0%');
    expect(figures('gross')).toEqual(['150,000.00']);
    key(percent('2026-09', '900-S001'), '12.5');
    expect(amount('2026-09', '900-S001').value).toBe('');
    expect(amount('2026-09', '900-S001').placeholder).toBe('25,000.00');
    expect(figures('net')).toEqual(['125,000.00']);
  });

  test('Add month inherits the percentages and none of the amounts; Save sends the whole grid', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    addMonth('2026-10');
    expect(screen.getByText('Oct 2026')).toBeTruthy();
    expect(screen.getByText('October 2026 added · type its sales; every other line kept its %')).toBeTruthy();
    expect(percent('2026-10', '601-0003').value).toBe('60.0%');
    expect(amount('2026-10', '500-0003').value).toBe('');
    expect(amount('2026-10', '601-0003').placeholder).toBe('0.00');
    fireEvent.click(screen.getByText('Save'));
    expect(mutate).toHaveBeenCalledTimes(1);
    const sent = (mutate.mock.calls[0]![0] as { months: Record<string, Record<string, unknown>>; suppliers: unknown }).months;
    expect((mutate.mock.calls[0]![0] as { suppliers: unknown }).suppliers).toEqual({});
    expect(Object.keys(sent).sort()).toEqual(['2026-09', '2026-10']);
    expect(sent['2026-10']).toEqual({ '601-0003': { bp: 6000 } });
    expect(sent['2026-09']).toEqual(DATA.months['2026-09']);
    const opts = mutate.mock.calls[0]![1] as { onSuccess: () => void };
    act(() => { opts.onSuccess(); });
    expect(screen.getByText('Forecast saved · 2 months')).toBeTruthy();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  test('a refused save shows the server\'s sentence naming the cell; a removed month leaves on Save', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    key(amount('2026-09', '900-S001'), '21000');
    fireEvent.click(screen.getByText('Save'));
    const opts = mutate.mock.calls[0]![1] as { onError: (e: unknown) => void; onSuccess: () => void };
    act(() => { opts.onError(new Error('2026-09 900-S001 amount: amount must be a whole number of sen')); });
    expect(within(screen.getByRole('alert')).getByText('2026-09 900-S001 amount: amount must be a whole number of sen')).toBeTruthy();
    expect(document.activeElement).toBe(amount('2026-09', '900-S001'));
    fireEvent.click(screen.getByLabelText('Remove Sep 2026'));
    expect(screen.getByText('No month yet: press Add month.')).toBeTruthy();
    fireEvent.click(screen.getByText('Save'));
    expect(mutate.mock.calls[1]![0]).toEqual({ months: {}, suppliers: {}, departments: {}, drivers: {}, autoFill: {} });
  });

  test('the bar: the months covered as the grey line, the six after the last or Other…, Nothing to save, and Excel of the grid as shown', async () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(screen.getByText('Sep 2026 · 1 month · targets per account on the P&L’s layout')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add month' }));
    const pick = screen.getByLabelText('Month to add') as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(['October 2026', 'November 2026', 'December 2026', 'January 2027', 'February 2027', 'March 2027', 'Other…']);
    fireEvent.click(screen.getByText('Save'));
    expect(mutate).not.toHaveBeenCalled();
    expect(screen.getByText('Nothing to save')).toBeTruthy();
    fireEvent.change(pick, { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('Other month to add'), { target: { value: '2026-08' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.queryByLabelText('Month to add')).toBeNull();
    expect(screen.getByText('Aug 2026')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalledTimes(1));
    const [sheet, file] = xlsx.mock.calls[0]! as [{ title: string; tables: Array<{ columns: Array<{ label: string }>; rows: Array<{ label: string }> }> }, string];
    expect(file).toBe('forecast-pnl-2026-08-to-2026-09.xlsx');
    expect(sheet.title).toBe('Forecast P&L');
    expect(sheet.tables[0]!.columns.map((c) => c.label)).toEqual(['Total', '%', 'Aug 2026', '%', 'Sep 2026', '%']);
    expect(sheet.tables[0]!.rows.map((r) => r.label)).toContain('SALES OF SOFA');
    expect(sheet.tables[0]!.rows.map((r) => r.label)).toContain('NET PROFIT');
  });

  /* A purchase line's % is of its OWN group's sales (owner 2026-09-29: purchase
     of bedding 应该是根据回他的 sales 的 amount 算，而不是 total sales, sofa 同理):
     the account comes with `basis`, the box says so, and the implied figures
     move with that group's sales alone. */
  test("a purchase line's % is of its own group's sales, the box says which, and only that group's sales move it", () => {
    state.data = {
      ...DATA,
      months: { '2026-09': { '500-0003': { amtSen: 10_000_000 }, '500-0001': { amtSen: 4_000_000 }, '601-0003': { bp: 6000 }, '601-0001': { amtSen: 1_000_000 }, '900-S001': { bp: 1000 } } },
      accounts: [
        { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
        { code: '500-0001', name: 'SALES OF BEDDING', section: 'SALES', type: 'INCOME' },
        { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0003'] },
        { code: '601-0001', name: 'PURCHASES OF BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0001'] },
        { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
      ],
    };
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(amount('2026-09', '601-0003').placeholder).toBe('60,000.00');
    expect(percent('2026-09', '601-0001').placeholder).toBe('25.0%');
    expect(amount('2026-09', '900-S001').placeholder).toBe('14,000.00');
    expect(percent('2026-09', '601-0003').title).toBe("60% of this line's own sales: 500-0003");
    expect(percent('2026-09', '900-S001').title).toBe("10% of the month's sales");
    expect(figures('gross')).toEqual(['70,000.00']);
    key(amount('2026-09', '500-0001'), '100000');
    expect(percent('2026-09', '601-0001').placeholder).toBe('10.0%');
    expect(amount('2026-09', '601-0003').placeholder).toBe('60,000.00');
    expect(amount('2026-09', '900-S001').placeholder).toBe('20,000.00');
    expect(figures('gross')).toEqual(['130,000.00']);
  });
});

/* Owner 2026-12-18 (「我希望他是自动算的」): from this month on, a month works itself out under what is typed. Made-up
   figures: half of a month's orders paid as a deposit, the rest a month later; cost of goods at 60% of the sales, the
   salary at its average. */
describe('leaving with something typed and not saved', () => {
  beforeEach(() => { resetLeaveGuardForTests(); return resetLeaveGuardForTests; });
  const open = () => {
    window.history.replaceState(null, '', '/scm/forecast');
    render(
      <BrowserRouter>
        <DialogProvider>
          <Link to="/scm/sales-orders">Sales Orders</Link>
          <Routes>
            <Route path="/scm/forecast" element={<ForecastPnl />} />
            <Route path="/scm/sales-orders" element={<h1>The orders</h1>} />
          </Routes>
          <LeaveGuardBridge />
        </DialogProvider>
      </BrowserRouter>,
    );
  };
  const sales = () => amount('2026-09', '500-0003');
  const goToOrders = () => fireEvent.click(screen.getByRole('link', { name: 'Sales Orders' }));
  const question = () => screen.queryByText('Leave without saving?');
  const closingAsks = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

  test('another page asks first: Stay keeps what is typed, Leave and discard goes', async () => {
    open();
    key(sales(), '200000');
    goToOrders();
    fireEvent.click(await screen.findByRole('button', { name: 'Stay on this page' }));
    await waitFor(() => expect(question()).toBeNull());
    expect([sales().value, screen.queryByText('Unsaved changes') !== null]).toEqual(['200,000.00', true]);
    goToOrders();
    fireEvent.click(await screen.findByRole('button', { name: 'Leave and discard' }));
    expect(await screen.findByText('The orders')).toBeTruthy();
  });

  test('closing or refreshing the browser asks too, once: not again after the company switch has asked', () => {
    open();
    expect(closingAsks()).toBe(false);
    key(sales(), '200000');
    expect(closingAsks()).toBe(true);
    allowNextUnload();
    expect(closingAsks()).toBe(false);
  });

  test('a figure still being typed counts, and so does one left in red; Esc puts it back', () => {
    open();
    fireEvent.change(sales(), { target: { value: '2' } });
    expect([screen.queryByText('Unsaved changes'), closingAsks()]).toEqual([null, true]);
    fireEvent.keyDown(sales(), { key: 'Escape' });
    expect(closingAsks()).toBe(false);
    key(sales(), 'abc');
    expect([sales().getAttribute('aria-invalid'), closingAsks()]).toEqual(['true', true]);
  });

  test('typed back to what it was, or saved, nothing is asked', () => {
    open();
    key(sales(), '200000');
    key(sales(), '100000');
    expect(closingAsks()).toBe(false);
    key(sales(), '200000');
    mutate.mockImplementation((_body: unknown, on: { onSuccess: () => void }) => on.onSuccess());
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    goToOrders();
    expect([question(), screen.queryByText('The orders') !== null]).toEqual([null, true]);
  });
});

describe('a month worked out by itself', () => {
  const INPUTS: AutoInputs = {
    current: '2026-12', remainingFraction: 0.5, window: ['2026-09', '2026-10', '2026-11'], horizon: ['2026-12', '2027-01'],
    history: {
      revenueByOrderMonth: [{ month: '2026-09', orderMonth: '2026-09', sen: 5_000_000 }],
      ordersByMonth: { '2026-09': 10_000_000 },
      poolOwedAtStart: {},
      lagSen: { '1': 1 },
      openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
    },
    newOrders: { '2026-12': 10_000_000, '2027-01': 10_000_000 },
    newOrdersFrom: 'average', typedSales: {},
    profile: { salesWeights: { '500-0003': 1 }, bp: { '601-0003': 6000 }, averageSen: { '900-S001': 1_000_000 }, rebates: [] },
  };
  const AUTO: ForecastResponse = { ...DATA, months: {}, auto: { ok: true, inputs: INPUTS } };
  beforeEach(() => { state.data = AUTO; });

  test('the worked-out figures sit in the empty boxes, the sales part by part above the grid; each month can be switched off', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect((screen.getByLabelText('Work out Dec 2026') as HTMLInputElement).checked).toBe(true);
    expect(amount('2026-12', '500-0003').value).toBe('');
    expect(amount('2026-12', '500-0003').placeholder).toBe('50,000.00');
    expect(amount('2026-12', '601-0003').placeholder).toBe('30,000.00');
    expect(percent('2026-12', '601-0003').placeholder).toBe('60.0%');
    expect(amount('2026-12', '900-S001').placeholder).toBe('10,000.00');
    expect(amount('2026-12', '900-S001').className).toContain('autoBox');
    expect(figures('auto:deposits')).toEqual(['100,000.00', '50,000.00', '50,000.00']);
    expect(figures('total:auto')).toEqual(['150,000.00', '50,000.00', '100,000.00']);
    expect(figures('net')).toEqual(['40,000.00', '10,000.00', '30,000.00']);
    for (const column of ['2026-12', 'T']) expect(cellAt('auto:deposits', column).className).not.toContain('lookAverage');
    expect(screen.queryByText('ADVERT')).toBeNull();
    fireEvent.click(screen.getByLabelText('Work out Jan 2027'));
    expect(amount('2027-01', '500-0003').placeholder).toBe('');
    expect(figures('total:auto')).toEqual(['50,000.00', '50,000.00', '']);
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
  });

  test('a typed driver or line wins; Save sends them with each month\'s switch', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    key(screen.getByLabelText('2026-12 deposit percent') as HTMLInputElement, '60');
    expect(amount('2026-12', '500-0003').placeholder).toBe('60,000.00');
    expect(months('total:auto')).toEqual(['60,000.00', '90,000.00']);
    key(screen.getByLabelText('2027-01 new orders amount') as HTMLInputElement, '200000');
    expect(months('total:auto')).toEqual(['60,000.00', '140,000.00']);
    key(amount('2026-12', '900-S001'), '12000');
    expect(amount('2026-12', '900-S001').value).toBe('12,000.00');
    fireEvent.click(screen.getByLabelText('Work out Jan 2027'));
    fireEvent.click(screen.getByText('Save'));
    expect(mutate.mock.calls[0]![0]).toEqual({
      months: { '2026-12': { '900-S001': { amtSen: 1_200_000 } }, '2027-01': {} },
      suppliers: {},
      departments: {},
      drivers: { '2026-12': { newOrdersSen: null, depositBp: 6000, undatedBp: null }, '2027-01': { newOrdersSen: 20_000_000, depositBp: null, undatedBp: null } },
      autoFill: { '2026-12': true, '2027-01': false },
    });
  });

  test('Excel carries how the sales are worked out above the lines', async () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const [sheet] = xlsx.mock.calls[xlsx.mock.calls.length - 1]! as [{ tables: Array<{ rows: Array<{ label: string; cells: unknown[] }> }> }];
    const rows = sheet.tables[0]!.rows;
    expect(rows.slice(0, 4).map((r) => r.label)).toEqual(['How sales are worked out', 'New orders', 'Deposit %', 'Deposits']);
    expect(rows.find((r) => r.label === 'Sales worked out')!.cells).toEqual([15_000_000, '', 5_000_000, '', 10_000_000, '']);
  });

  test('a month typed by hand before reads switched off and keeps only what is typed; a failed read says so', () => {
    state.data = { ...AUTO, months: { '2026-12': { '500-0003': { amtSen: 7_000_000 } } }, autoFill: { '2026-12': false } };
    const { unmount } = render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect((screen.getByLabelText('Work out Dec 2026') as HTMLInputElement).checked).toBe(false);
    expect(amount('2026-12', '500-0003').value).toBe('70,000.00');
    expect(amount('2026-12', '601-0003').placeholder).toBe('');
    expect(amount('2027-01', '601-0003').placeholder).toBe('60,000.00');
    unmount();
    state.data = { ...DATA, auto: { ok: false, reason: 'the books: timeout' } };
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(screen.getByText('The months could not be worked out (the books: timeout). Only what is typed shows.')).toBeTruthy();
    expect(screen.queryByText('How sales are worked out')).toBeNull();
  });

  /* Owner 2026-12-28: 「actual forecast应该是根据我houzs的actual forecast算法一样去填」. */
  test("a month switched off with its places' sales typed on Performance takes its sales from them, and nothing else by itself; typed here, those stand", () => {
    const inputs: AutoInputs = { ...INPUTS, newOrdersFrom: 'places', typedSales: { '2026-12': { '500-0003': 8_000_000 } } };
    state.data = { ...AUTO, sellsInShowrooms: true, months: { '2026-12': { '900-S001': { amtSen: 1_500_000 } } }, autoFill: { '2026-12': false }, auto: { ok: true, inputs } };
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect((screen.getByLabelText('Work out Dec 2026') as HTMLInputElement).checked).toBe(false);
    const orders = screen.getByLabelText('2026-12 new orders amount') as HTMLInputElement;
    expect([orders.placeholder, orders.title]).toEqual([
      '80,000.00',
      "The month's new orders: the Performance view's sales, what is typed there for a showroom or Exhibition, or its orders' average over the last 3 finished months. Type to replace.",
    ]);
    expect(months('total:auto')).toEqual(['40,000.00', '90,000.00']);
    const sales = amount('2026-12', '500-0003');
    expect([sales.value, sales.placeholder, sales.title]).toEqual(['', '40,000.00', "Its part of the sales worked out above, by the products' sales typed on Performance."]);
    expect([amount('2026-12', '601-0003').placeholder, amount('2027-01', '601-0003').placeholder]).toEqual(['', '54,000.00']);
    expect(months('net')).toEqual(['25,000.00', '26,000.00']);
    key(sales, '70000');
    expect([sales.value, sales.title]).toEqual(['70,000.00', "Typed. The system's figure is 40,000.00. Empty the month's sales lines to go back to it."]);
    expect([cellAt('total:auto', '2026-12').className.includes('lookAverage'), months('total:auto'), months('net')[0]]).toEqual([true, ['40,000.00', '90,000.00'], '55,000.00']);
  });
});

describe('a purchase line split by supplier', () => {
  const SUP_DATA: ForecastResponse = {
    ...DATA,
    accounts: DATA.accounts.map((a) => (a.code === '601-0003' ? { ...a, purchase: true } : a)),
    suppliers: { '2026-09': { '601-0003': { 'sup-a': { amtSen: 3_000_000 }, 'sup-b': { bp: 1500 } } } },
    supplierList: [
      { id: 'sup-a', code: '400-A001', name: 'Alpha Trading', active: true, recent: ['601-0003'] },
      { id: 'sup-b', code: '400-B001', name: 'Beta Supplies', active: true, recent: [] },
      { id: 'sup-c', code: '400-C001', name: 'Cedar Works', active: true, recent: ['601-0003'] },
      { id: 'sup-d', code: '400-D001', name: 'Delta Retired', active: false, recent: ['601-0003'] },
      { id: 'sup-e', code: '400-E001', name: 'Echo Imports', active: true, recent: [] },
    ],
  };
  beforeEach(() => { state.data = SUP_DATA; });
  const sup = (m: string, code: string, name: string, side: 'amount' | 'percent') => screen.getByLabelText(`${m} ${code} ${name} ${side}`) as HTMLInputElement;
  const under = () => [...document.querySelectorAll<HTMLElement>('[data-row^="sup:601-0003:"]')].map((r) => r.dataset.row!.slice('sup:601-0003:'.length));

  test('a line with a supplier typed stands open, read-only at their sum, which the totals take; closed, the line alone', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(amount('2026-09', '601-0003').value).toBe('45,000.00');
    expect(amount('2026-09', '601-0003').readOnly).toBe(true);
    expect(percent('2026-09', '601-0003').value).toBe('45.0%');
    expect(sup('2026-09', '601-0003', 'Alpha Trading', 'amount').value).toBe('30,000.00');
    expect(sup('2026-09', '601-0003', 'Alpha Trading', 'percent').placeholder).toBe('30.0%');
    expect(sup('2026-09', '601-0003', 'Beta Supplies', 'percent').value).toBe('15.0%');
    expect(sup('2026-09', '601-0003', 'Beta Supplies', 'amount').placeholder).toBe('15,000.00');
    expect(figures('gross')).toEqual(['55,000.00']);
    fireEvent.click(screen.getByLabelText('Hide the suppliers of 601-0003'));
    expect(under()).toEqual([]);
    expect([amount('2026-09', '601-0003').value, figures('gross')]).toEqual(['45,000.00', ['55,000.00']]);
    fireEvent.click(screen.getByLabelText('Show the suppliers of 601-0003'));
    expect(under()).toHaveLength(5);
  });

  test("every box that can be typed in shows its edge, whatever stands in it; the suppliers' sum, to read, has none", () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    const edged = (el: HTMLInputElement) => el.classList.contains(f.boxOpen!);
    const boxes = [...document.querySelectorAll<HTMLInputElement>('table input[data-cell]')];
    expect(boxes.filter((b) => !b.readOnly && !edged(b)).map((b) => b.dataset.cell)).toEqual([]);
    expect(boxes.filter((b) => b.readOnly).map((b) => [b.dataset.cell, edged(b)])).toEqual([['2026-09 601-0003 amount', false], ['2026-09 601-0003 percent', false]]);
    const standing = (el: HTMLInputElement) => [el.value, el.placeholder];
    expect([sup('2026-09', '601-0003', 'Alpha Trading', 'amount'), sup('2026-09', '601-0003', 'Alpha Trading', 'percent'), sup('2026-09', '601-0003', 'Cedar Works', 'amount')].map(standing))
      .toEqual([['30,000.00', '30,000.00'], ['', '30.0%'], ['', '']]);
  });

  test("open, it lists the active suppliers that billed it lately, the keyed ones and Other, and offers the company's other active suppliers", () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(under()).toEqual(['sup-a', 'sup-b', 'sup-c', 'other', 'add']);
    const pick = screen.getByLabelText('Add a supplier under 601-0003') as HTMLSelectElement;
    expect([...pick.options].map((o) => o.textContent)).toEqual(['Add supplier…', 'Echo Imports']);
    fireEvent.change(pick, { target: { value: 'sup-e' } });
    expect(sup('2026-09', '601-0003', 'Echo Imports', 'amount')).toBeTruthy();
    key(sup('2026-09', '601-0003', 'Other (new suppliers)', 'amount'), '5000');
    expect(amount('2026-09', '601-0003').value).toBe('50,000.00');
    expect(figures('gross')).toEqual(['50,000.00']);
  });

  test('clearing every supplier hands the line back its own figure; Save sends the lines and the supplier figures', () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    key(sup('2026-09', '601-0003', 'Alpha Trading', 'amount'), '');
    expect(amount('2026-09', '601-0003').value).toBe('15,000.00');
    key(sup('2026-09', '601-0003', 'Beta Supplies', 'percent'), '');
    expect(amount('2026-09', '601-0003').readOnly).toBe(false);
    expect(percent('2026-09', '601-0003').value).toBe('60.0%');
    expect(amount('2026-09', '601-0003').placeholder).toBe('60,000.00');
    fireEvent.click(screen.getByText('Save'));
    expect(mutate.mock.calls[0]![0]).toEqual({ months: DATA.months, suppliers: {}, departments: {}, drivers: {}, autoFill: { '2026-09': true } });
  });

  test('Add month carries each supplier\'s % and none of the amounts; Excel shows the suppliers with a figure under their line', async () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    addMonth('2026-10');
    expect(sup('2026-10', '601-0003', 'Beta Supplies', 'percent').value).toBe('15.0%');
    expect(sup('2026-10', '601-0003', 'Alpha Trading', 'amount').value).toBe('');
    fireEvent.click(screen.getByText('Save'));
    expect((mutate.mock.calls[0]![0] as { suppliers: unknown }).suppliers).toEqual({
      '2026-09': SUP_DATA.suppliers!['2026-09'],
      '2026-10': { '601-0003': { 'sup-b': { bp: 1500 } } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const [sheet] = xlsx.mock.calls[xlsx.mock.calls.length - 1]! as [{ tables: Array<{ rows: Array<{ label: string; depth: number; cells: number[] }> }> }];
    const rows = sheet.tables[0]!.rows;
    const at = rows.findIndex((r) => r.label === 'PURCHASE OF SOFA');
    expect(rows.slice(at, at + 3).map((r) => [r.label, r.cells])).toEqual([
      ['PURCHASE OF SOFA', [4_500_000, 45, 4_500_000, 45, 0, '']],
      ['Alpha Trading', [3_000_000, 30, 3_000_000, 30, '', '']],
      ['Beta Supplies', [1_500_000, 15, 1_500_000, 15, 0, '']],
    ]);
    expect(rows[at + 1]!.depth).toBe(rows[at]!.depth + 1);
    expect(rows.filter((r) => ['Cedar Works', 'Other (new suppliers)', ''].includes(r.label))).toEqual([]);
  });

  /* Owner 2026-12-21, asked whether the suppliers should fill in by the last 3 months' purchases: 「要，自动填」. */
  describe('shared out by what was bought from each lately', () => {
    const PURCHASES = { months: ['2026-06', '2026-07', '2026-08'], lines: { '601-0003': { 'sup-a': { '2026-06': 100_000, '2026-08': 200_000 }, 'sup-c': { '2026-07': 100_000 } } } };
    const boxOf = (name: string) => { const x = sup('2026-09', '601-0003', name, 'amount'); return [x.value, x.placeholder]; };
    beforeEach(() => { state.data = { ...SUP_DATA, suppliers: {}, purchases: PURCHASES }; });

    test('closed at first, the line typed in its own box; open, each supplier at its part, adding up to the line, and where it comes from', () => {
      render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
      expect([under(), percent('2026-09', '601-0003').value, figures('gross')]).toEqual([[], '60.0%', ['40,000.00']]);
      fireEvent.click(screen.getByLabelText('Show the suppliers of 601-0003'));
      expect(under()).toEqual(['sup-a', 'sup-c', 'other', 'add']);
      expect([boxOf('Alpha Trading'), boxOf('Cedar Works'), boxOf('Other (new suppliers)')]).toEqual([['', '45,000.00'], ['', '15,000.00'], ['', '']]);
      expect([shares('sup:601-0003:sup-a'), shares('sup:601-0003:sup-c')]).toEqual([['45.0%'], ['15.0%']]);
      expect(sup('2026-09', '601-0003', 'Alpha Trading', 'amount').title).toBe(
        'Its part of the line: 75.0% of what was bought on it over Jun 2026 – Aug 2026 (3,000.00 of 4,000.00). Type RM or % to replace it.',
      );
      expect([percent('2026-09', '601-0003').value, figures('gross')]).toEqual(['60.0%', ['40,000.00']]);
      expect(screen.queryByText('Unsaved changes')).toBeNull();
    });

    test('one typed, the others keep their part and the line is their sum; only the typed one is saved; emptied, all go back', () => {
      render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
      fireEvent.click(screen.getByLabelText('Show the suppliers of 601-0003'));
      key(sup('2026-09', '601-0003', 'Alpha Trading', 'amount'), '50000');
      expect([boxOf('Alpha Trading'), boxOf('Cedar Works')]).toEqual([['50,000.00', '50,000.00'], ['', '15,000.00']]);
      expect([amount('2026-09', '601-0003').value, amount('2026-09', '601-0003').readOnly, figures('gross')]).toEqual(['65,000.00', true, ['35,000.00']]);
      expect(sup('2026-09', '601-0003', 'Alpha Trading', 'amount').title).toBe('Typed. Its part, by what was bought over Jun 2026 – Aug 2026, is 45,000.00. Empty the box to go back to it.');
      fireEvent.click(screen.getByText('Save'));
      expect(mutate.mock.calls[0]![0]).toMatchObject({ months: DATA.months, suppliers: { '2026-09': { '601-0003': { 'sup-a': { amtSen: 5_000_000 } } } } });
      key(sup('2026-09', '601-0003', 'Alpha Trading', 'amount'), '');
      expect([under(), boxOf('Alpha Trading'), boxOf('Cedar Works')]).toEqual([['sup-a', 'sup-c', 'other', 'add'], ['', '45,000.00'], ['', '15,000.00']]);
      expect([percent('2026-09', '601-0003').value, amount('2026-09', '601-0003').readOnly, figures('gross')]).toEqual(['60.0%', false, ['40,000.00']]);
    });

    test('someone who may not write opens them too: their figures, no box, no Other and none to add', () => {
      auth.write = false;
      render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
      fireEvent.click(screen.getByLabelText('Show the suppliers of 601-0003'));
      expect(under()).toEqual(['sup-a', 'sup-c']);
      expect([figures('sup:601-0003:sup-a'), figures('sup:601-0003:sup-c'), figures('acc:601-0003')]).toEqual([['45,000.00'], ['15,000.00'], ['60,000.00']]);
      expect(row('sup:601-0003:sup-a').querySelector('input, select')).toBeNull();
    });
  });

  test("a refused supplier cell is named by the server and the page goes to it", () => {
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    key(sup('2026-09', '601-0003', 'Alpha Trading', 'amount'), '31000');
    fireEvent.click(screen.getByText('Save'));
    const opts = mutate.mock.calls[0]![1] as { onError: (e: unknown) => void };
    act(() => { opts.onError(new Error('2026-09 601-0003 sup-a amount: amount must be a whole number of sen')); });
    expect(document.activeElement).toBe(sup('2026-09', '601-0003', 'Alpha Trading', 'amount'));
  });

  test('a server older than the split (no suppliers, no supplier list) reads as before', () => {
    state.data = { ...DATA, accounts: SUP_DATA.accounts };
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    expect(percent('2026-09', '601-0003').value).toBe('60.0%');
    fireEvent.click(screen.getByLabelText('Show the suppliers of 601-0003'));
    expect([...document.querySelectorAll('[data-row^="sup:601-0003:"]')].map((r) => r.getAttribute('data-row'))).toEqual(['sup:601-0003:other', 'sup:601-0003:add']);
  });
});

/* Forecast Actual | Performance (owner 2026-12-03: 我的 forecast P&L 也可能需要分
   actual 和 performance， performance 就是根据 project 的). Performance: the fairs'
   own forecasts stand in for the sales, the cost of goods and the fair costs; the
   accounts they stand in for drop out; Finance's other lines stay, a % line of the
   month's Performance sales. */
describe('Forecast Actual | Performance', () => {
  const PERF_DATA: ForecastResponse = {
    ...DATA,
    sellsAtFairs: true,
    months: {
      '2026-12': {
        '500-0003': { amtSen: 10_000_000 }, '601-0003': { bp: 6000 }, '900-S001': { amtSen: 2_000_000 },
        '900-A001': { bp: 500 }, '900-R032': { amtSen: 999_900 },
      },
    },
    accounts: [...DATA.accounts, { code: '900-R032', name: 'RENTAL - EXHIBITION', section: 'EXPENSES', type: 'EXPENSE' }],
  };
  const FAIRS: ForecastFairsResponse = {
    from: '2026-12', to: '2027-11', sellsAtFairs: true,
    standIns: { sales: ['500-0003', '520-0000'], goods: ['601-0003'], rental: ['900-R032'] },
    months: [
      { month: '2026-12', events: 3, estimated: 2, amounts: { sales: 20_000_000, cogs_matt_sofa: 8_000_000, rental: 1_500_000, commission: 2_000_000 } },
      { month: '2027-01', events: 1, estimated: 1, amounts: { sales: 5_000_000 } },
    ],
  };
  beforeEach(() => { auth.write = false; });
  const atPerformance = () => render(<MemoryRouter initialEntries={['/scm/forecast?fbasis=performance']}><ForecastPnl /></MemoryRouter>);

  beforeEach(() => { vi.setSystemTime(new Date('2026-12-03T04:00:00Z')); });

  test('a company that does not sell at fairs keeps the one view, whatever the address says', () => {
    auth.write = true;
    state.data = { ...DATA, months: { '2026-12': DATA.months['2026-09']! } };
    render(<MemoryRouter initialEntries={['/scm/forecast?fbasis=performance']}><ForecastPnl /></MemoryRouter>);
    expect(screen.queryByRole('group', { name: 'Forecast view' })).toBeNull();
    expect(screen.getByLabelText('2026-12 500-0003 amount')).toBeTruthy();
    expect(fairs.asked).toEqual([]);
  });

  /* Owner 2026-12-28: 「我认为2990 也是有forecast actual和 performance」. */
  test('a company that sells in its showrooms has the two views, Performance by place, and no fair is read', () => {
    auth.write = true;
    state.data = { ...DATA, sellsAtFairs: false, sellsInShowrooms: true, accounts: PLACE_ACCOUNTS, months: { '2026-12': DATA.months['2026-09']! } };
    depts.data = { departments: PLACE_DEPTS };
    render(<MemoryRouter initialEntries={['/scm/forecast?fbasis=performance']}><ForecastPnl /></MemoryRouter>);
    expect(screen.getByRole('table', { name: 'Forecast P&L, Performance' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText("The sales typed for each showroom and Exhibition, with Finance's other lines; what is not typed is at its 3-month average.")).toBeTruthy();
    expect(fairs.asked).toEqual([]);
    const view = within(screen.getByRole('group', { name: 'Forecast view' }));
    expect(view.getByRole('button', { name: 'Performance' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view.getByRole('button', { name: 'Actual' }));
    expect(amount('2026-12', '500-0003').value).toBe('100,000.00');
    expect(screen.getByText(/untick Auto on a month to keep it to what is typed \(its sales still follow those typed for the places on Performance\)\./)).toBeTruthy();
  });

  test('Actual is the grid; pressing Performance opens the fairs\' view and reads the fairs from this month a year ahead', () => {
    auth.write = true;
    state.data = PERF_DATA;
    fairs.data = FAIRS;
    render(<MemoryRouter><ForecastPnl /></MemoryRouter>);
    const group = screen.getByRole('group', { name: 'Forecast view' });
    expect(within(group).getByRole('button', { name: 'Actual' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByLabelText('2026-12 500-0003 amount')).toBeTruthy();
    expect(fairs.asked).toEqual([]);
    expect(depts.asked).toEqual([]);
    fireEvent.click(within(group).getByRole('button', { name: 'Performance' }));
    expect(screen.getByRole('group', { name: 'Forecast view' }).querySelector('[aria-pressed="true"]')?.textContent).toBe('Performance');
    expect(screen.getByRole('table', { name: 'Forecast P&L, Performance' })).toBeTruthy();
    expect(screen.queryByLabelText('2026-12 500-0003 amount')).toBeNull();
    expect(fairs.asked[fairs.asked.length - 1]).toEqual(['2026-12', '2027-11', true]);
    expect(depts.asked[depts.asked.length - 1]).toEqual([true]);
  });

  test('the fairs stand in for the sales, the cost of goods and the fair costs; Finance\'s other lines stay, a % of the fairs\' sales', () => {
    state.data = PERF_DATA;
    fairs.data = FAIRS;
    atPerformance();
    expect(screen.getByText("Dec 2026 – Jan 2027 · 2 months · the fairs' forecasts and Finance's other lines")).toBeTruthy();
    expect(figures('fairs-count')).toEqual(['4', '3', '1']);
    expect(figures('fair:sales')).toEqual(['250,000.00', '200,000.00', '50,000.00']);
    expect(months('fair:cogs_matt_sofa')).toEqual(['80,000.00', '']);
    expect(months('gross')).toEqual(['120,000.00', '50,000.00']);
    expect(months('fair:rental')).toEqual(['15,000.00', '']);
    expect(cellAt('fair:rental', '2026-12').title).toBe("From the fairs' forecasts. Stands in for 900-R032.");
    expect(months('fair:commission')).toEqual(['20,000.00', '']);
    expect(months('acc:900-S001')).toEqual(['20,000.00', '']);
    expect([figures('acc:900-A001'), shares('acc:900-A001')]).toEqual([['10,000.00', '10,000.00', ''], ['4.0%', '5.0%', '']]);
    expect(months('total:expenses')).toEqual(['65,000.00', '']);
    expect(figures('net')).toEqual(['105,000.00', '55,000.00', '50,000.00']);
    expect(document.querySelector('[data-row="acc:500-0003"]')).toBeNull();
    expect(document.querySelector('[data-row="acc:601-0003"]')).toBeNull();
    expect(document.querySelector('[data-row="acc:900-R032"]')).toBeNull();
    expect(document.querySelector('input')).toBeNull();
  });

  test('Excel of the Performance view as shown', async () => {
    state.data = PERF_DATA;
    fairs.data = FAIRS;
    atPerformance();
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const [sheet, file] = xlsx.mock.calls[xlsx.mock.calls.length - 1]! as [{ title: string; tables: Array<{ columns: Array<{ label: string }>; rows: Array<{ label: string }> }> }, string];
    expect(file).toBe('forecast-pnl-performance-2026-12-to-2027-01.xlsx');
    expect(sheet.title).toBe('Forecast P&L · Performance');
    expect(sheet.tables[0]!.columns.map((c) => c.label)).toEqual(['Total', '%', 'Dec 2026', '%', 'Jan 2027', '%']);
    const labels = sheet.tables[0]!.rows.map((r) => r.label);
    expect(labels).toContain('Fairs (forecast)');
    expect(labels).toContain('Cost of goods: mattress & sofa');
    expect(labels).not.toContain('SALES OF SOFA');
  });

  /* By department (owner 2026-12-11: 「是不是可以用这数据算回forecast performance 的每个department的
     pnl？」, his A: the lines not keyed take their 3-month average, a typed line wins). Made up:
     900-S001 is 3/4 Operation's and 1/4 G&A's, 900-W001 (not keyed) Operation's and Logistics',
     900-A001 has no average and is G&A's; a supplier's rebate is Exhibition's, by the month's mattress & sofa cost; the
     charges between departments are of the fairs' sales. */
  const WITH_AVERAGES: ForecastResponse = {
    ...PERF_DATA,
    accounts: [...PERF_DATA.accounts, { code: '900-W001', name: 'WAREHOUSE RENT', section: 'EXPENSES', type: 'EXPENSE' }],
  };
  const DEPTS: ForecastDepartmentsResponse = {
    departments: {
      months: ['2026-09', '2026-10', '2026-11'],
      columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'logistics', label: 'Logistics' }, { key: 'ga', label: 'G&A' }],
      selling: 'exhibition',
      setupDismantle: null,
      lines: { '900-S001': { operation: 1_500_000, ga: 500_000 }, '900-W001': { operation: 600_000, logistics: 200_000 } },
      homes: { '900-S001': 'ga', '900-A001': 'ga', '900-W001': 'operation' },
      figures: [],
      between: [
        { id: 'charge:ga', label: 'G&A share', payer: 'exhibition', payee: 'ga', bp: 600, averageSen: 0 },
        { id: 'charge:operation', label: 'Operation charge', payer: 'exhibition', payee: 'operation', bp: 700, averageSen: 0 },
        { id: 'charge:logistics', label: 'Logistics charge', payer: 'operation', payee: 'logistics', bp: 300, averageSen: 0 },
        { id: 'charge:trips', label: 'Fair trips', payer: 'exhibition', payee: 'logistics', bp: null, averageSen: 50_000 },
      ],
      salesShares: {}, places: null,
      rebates: [{
        supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1250, salesTiers: [], sponsorOnBp: 8000, salesOnBp: 0, costBp: 1250, displayBp: 0,
        lines: [{ id: 'rebate:400-R001:sponsor', label: 'Supplier rebate (estimate)', kind: 'sponsor' }],
      }],
    },
  };
  const AVG_TITLE = 'Its monthly average over Sep 2026 – Nov 2026, not keyed on Actual.';
  const withDepartments = (path = '/scm/forecast?fbasis=performance') => {
    state.data = WITH_AVERAGES;
    fairs.data = FAIRS;
    depts.data = DEPTS;
    render(<MemoryRouter initialEntries={[path]}><ForecastPnl /></MemoryRouter>);
  };

  test("a line not keyed takes its 3-month average, in grey with its months on hover; a figure no account carries has its own row; the company is the departments added up", () => {
    withDepartments();
    expect(screen.getByRole('table', { name: 'Forecast P&L, Performance' })).toBeTruthy();
    expect(months('acc:900-W001')).toEqual(['8,000.00', '8,000.00']);
    expect(within(row('acc:900-W001')).getAllByTitle(AVG_TITLE)).toHaveLength(2);
    expect(months('acc:900-S001')).toEqual(['20,000.00', '20,000.00']);
    expect(within(row('acc:900-S001')).getAllByTitle(AVG_TITLE)).toHaveLength(1);
    expect(months('acc:900-A001')).toEqual(['10,000.00', '']);
    expect(months('fig:rebate:400-R001:sponsor')).toEqual(['1,000.00', '']);
    expect(months('total:expenses')).toEqual(['73,000.00', '28,000.00']);
    expect(months('net')).toEqual(['48,000.00', '22,000.00']);
    expect(row('between')).toBeNull();
    expect(screen.getByText(/else its monthly average over Sep 2026 – Nov 2026 in the Department P&L's Performance/)).toBeTruthy();
  });

  test('a department: its part of every line, then the charges between departments before its profit', () => {
    withDepartments();
    const g = screen.getByRole('group', { name: 'Department' });
    expect(within(g).getAllByRole('button').map((b) => b.textContent)).toEqual(['All departments', 'Exhibition', 'Operation', 'Logistics', 'G&A']);
    fireEvent.click(within(g).getByRole('button', { name: 'Operation' }));
    expect(screen.getByRole('table', { name: 'Forecast P&L, Performance, Operation' })).toBeTruthy();
    expect(screen.getByText("Dec 2026 – Jan 2027 · 2 months · the fairs' forecasts and Finance's other lines · Operation")).toBeTruthy();
    expect(document.querySelector('[data-row="fair:sales"]')).toBeNull();
    expect(months('acc:900-S001')).toEqual(['15,000.00', '15,000.00']);
    expect(shares('acc:900-S001')).toEqual(['12.0%', '7.5%', '30.0%']);
    expect(months('acc:900-W001')).toEqual(['6,000.00', '6,000.00']);
    expect(document.querySelector('[data-row="acc:900-A001"]')).toBeNull();
    expect(months('between:charge:operation')).toEqual(['14,000.00', '3,500.00']);
    expect(months('between:charge:logistics')).toEqual(['(6,000.00)', '(1,500.00)']);
    expect(months('total:between')).toEqual(['8,000.00', '2,000.00']);
    expect(months('net')).toEqual(['(13,000.00)', '(19,000.00)']);
    fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name: 'Exhibition' }));
    expect(months('fair:sales')).toEqual(['200,000.00', '50,000.00']);
    expect(months('between:charge:trips')).toEqual(['(500.00)', '(500.00)']);
    expect(screen.getByText('Fair trips (3-month average)')).toBeTruthy();
    expect(months('net')).toEqual(['59,500.00', '43,000.00']);
  });

  test('the address names the department', () => {
    withDepartments('/scm/forecast?fbasis=performance&fdept=logistics');
    expect(screen.getByRole('table', { name: 'Forecast P&L, Performance, Logistics' })).toBeTruthy();
    expect(months('acc:900-W001')).toEqual(['2,000.00', '2,000.00']);
    expect(months('total:between')).toEqual(['6,500.00', '2,000.00']);
  });

  test('one it does not know is All departments', () => {
    withDepartments('/scm/forecast?fbasis=performance&fdept=nowhere');
    expect(screen.getByRole('table', { name: 'Forecast P&L, Performance' })).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Department' }).querySelector('[aria-pressed="true"]')?.textContent).toBe('All departments');
  });

  test('Excel of a department as shown', async () => {
    withDepartments('/scm/forecast?fbasis=performance&fdept=operation');
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const [sheet, file] = xlsx.mock.calls[xlsx.mock.calls.length - 1]! as [{ title: string; meta: Array<{ label: string; value: string }>; tables: Array<{ rows: Array<{ label: string; cells: unknown[] }> }> }, string];
    expect(file).toBe('forecast-pnl-performance-2026-12-to-2027-01-operation.xlsx');
    expect(sheet.title).toBe('Forecast P&L · Performance · Operation');
    expect(sheet.meta).toContainEqual({ label: 'Department', value: 'Operation' });
    const rows = sheet.tables[0]!.rows;
    expect(rows.slice(0, 4).map((r) => r.label)).toEqual(['CHARGES BETWEEN DEPARTMENTS', 'Operation charge', 'Logistics charge', 'Total charges between departments']);
    expect(rows.find((r) => r.label === 'OPERATION PROFIT / (LOSS)')!.cells.filter((_, i) => i % 2 === 0)).toEqual([-3_200_000, -1_300_000, -1_900_000]);
  });

  test("the last 3 months' P&L not read yet: said, no table", () => {
    state.data = WITH_AVERAGES;
    fairs.data = FAIRS;
    depts.data = undefined;
    render(<MemoryRouter initialEntries={['/scm/forecast?fbasis=performance']}><ForecastPnl /></MemoryRouter>);
    expect(screen.getByText("Reading the last 3 months' P&L for the averages…")).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Forecast P&L, Performance' })).toBeNull();
  });
});
