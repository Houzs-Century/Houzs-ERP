/* The Forecast P&L's Actual by department (owner 2026-12-21: 「然后actual P&L 也要有department P&L，总之forecast
   performance P&L有的actual这里也要有哦」). Pinned, on a made-up server that keeps what is sent, for a company that
   sells at fairs and one that does not:
     • All departments, then each department: its part of every line, the charges between departments, its profit; the
       departments added up are All departments, on every line and total;
     • `fdept` in the address, kept from Actual to Performance and back; the department in the table's name, the grey
       line, the Excel's title, name and Department, the title and name of the PDF and of the Print (made for real);
     • typed on a department, RM or %: that department's alone, counted in the company's figures; typed on All
       departments: the company's, in place of the departments' own; emptied, back to the system's; Save sends both;
     • on All departments it asks before the departments' own go (owner 2026-12-23, asked 「在 All 填的数会盖掉部门自己
       填的数，要先跳提醒吗？」: 「加提醒」), a figure typed, emptied, or typed for a supplier of the line; kept, nothing changes;
     • suppliers, Auto, months and how the sales are worked out: shown on a department, changed on All departments only;
     • a purchase line shared out to its suppliers by what was bought from each lately (owner 2026-12-21, 「要，自动填」): on
       every department's page too, together the company's, a figure of theirs opening where it comes from;
     • months typed by hand with Auto off keep the totals they had;
     • what is no number stays in red, holds Save back and is never sent;
     • everything the Department P&L's Actual has, on both views (owner 2026-12-21: 「总之就是actual PNL 有的function
       forecast actual ， forecast performance 都要有」, 「G&A income不是应该在上面吗」): what the others pay a department on
       top of its page, levels, the dates, whole or by month, the % and the codes, its totals and rates, what a figure
       comes from, the HQ teams, the chart, Layout; the files as the screen stands;
     • nothing typed is lost to any of them: folded away, out of the dates or on another department, it is kept, sent by
       Save, and gone back to when it is no number;
     • how the lines are split still being read, or not read: All departments shows where nothing is typed for a
       department, else it is said and no figure shows; someone who may not write sees the figures and no box.
   Half of a month's 100,000.00 of orders is paid when taken and the rest a month later, so the made-up sales are
   50,000.00, then 100,000.00. The arithmetic is backend/tests/forecastActualDepartments.test.ts, with the reports that
   read these totals. */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { DialogProvider } from '../../hooks/useDialog';
import { leaveGuardActive } from '../../lib/leaveGuard';
import type { ForecastActualDepartmentsResponse, ForecastDepartmentsResponse, ForecastFairsResponse, ForecastResponse, ForecastSave } from '../../vendor/scm/lib/forecast-queries';
import type { ForecastTeam } from '../../vendor/shared/forecast-pnl';
import type { AutoInputs } from '../../vendor/shared/forecast-auto';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
vi.mock('./useForecastCompare', () => ({
  useForecastCompare: () => ({
    on: false, setOn: () => {}, offered: false, shows: false, past: [], forecasts: new Map(), apart: new Set(), views: {}, says: () => null, revenue: new Map(), current: null,
    others: () => ({}), teams: () => null, newOrders: () => null, waiting: false, problem: null,
  }),
}));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 1 }));
const auth = { write: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.write' || auth.write, pageAccess: () => 'full' }) }));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));
const paper = vi.fn();
vi.mock('../../vendor/scm/lib/pdf-common', async (importOriginal) => ({ ...(await importOriginal<object>()), deliverPdf: (...a: unknown[]) => { paper(...a); } }));

import { ForecastPnl } from './ForecastPnl';
import { cellAt, figures, months, row, rowIds, senOf, shares } from './forecastTable.testutil';
import f from './reports/Forecast.module.css';
import s from './reports/FinanceGrid.module.css';

const ACCOUNTS: ForecastResponse['accounts'] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '503-0000', name: 'SERVICE INCOME', section: 'SALES', type: 'INCOME' },
  { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0003'] },
  { code: '900-A001', name: 'ADVERT', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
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
  { id: 'sup-b', code: '400-B001', name: 'Beta Supplies', active: true, recent: [] },
];
const placed = (...codes: string[]) => codes.map((code) => ({ kind: 'account' as const, code }));
const LAYOUT: ForecastResponse['layout'] = {
  stored: true,
  blocks: {
    tradingIncome: placed('500-0003', '503-0000'), costOfSales: placed('601-0003'), taxation: placed('950-0000'),
    expenses: [{ kind: 'category', id: 'pl:general', label: 'Administrative expense', children: placed('900-A001', '900-S001') }],
  },
};
const FAIRS_COMPANY: ForecastResponse = { months: {}, accounts: ACCOUNTS, layout: LAYOUT, supplierList: SUPPLIERS, sellsAtFairs: true, auto: { ok: true, inputs: INPUTS } };
const SPLIT: ForecastActualDepartmentsResponse = {
  departments: {
    months: ['2026-09', '2026-10', '2026-11'], selling: 'exhibition', service: ['503-0000'], places: null,
    columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }],
    lines: { '500-0003': { exhibition: 4_000_000 }, '601-0003': { exhibition: 2_400_000 }, '900-S001': { operation: 600_000, ga: 400_000 } },
    homes: { '500-0003': 'exhibition', '503-0000': 'exhibition', '601-0003': 'exhibition', '900-A001': 'ga', '900-S001': 'ga', '950-0000': 'ga' },
    between: [
      { id: 'charge:ga', label: 'G&A share', payer: 'exhibition', payee: 'ga', bp: 600, averageSen: 0 },
      { id: 'charge:trips', label: 'Fair trips', payer: 'exhibition', payee: 'operation', bp: null, averageSen: 50_000 },
    ],
  },
};
const PERFORMANCE: ForecastDepartmentsResponse = {
  departments: {
    months: SPLIT.departments.months, columns: SPLIT.departments.columns, selling: 'exhibition', setupDismantle: null, homes: SPLIT.departments.homes, figures: [], salesShares: {}, rebates: [], places: null,
    lines: { '900-S001': { operation: 600_000, ga: 400_000 } }, between: SPLIT.departments.between,
  },
};

let stored: ForecastResponse;
let sent: ForecastSave[];
let asked: string[];
let split: () => Promise<ForecastActualDepartmentsResponse>;
let teams: ForecastTeam[];
let fairMonths: ForecastFairsResponse['months'];
let fairList: ForecastFairsResponse['fairs'];
let refuse: Error | null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-21T04:00:00Z'));
  auth.write = true;
  stored = FAIRS_COMPANY;
  sent = [];
  asked = [];
  split = () => Promise.resolve({ ...SPLIT, teams });
  teams = [];
  fairMonths = [{ month: '2026-12', events: 1, estimated: 0, amounts: { sales: 5_000_000 } }];
  fairList = [];
  refuse = null;
  window.localStorage.clear();
  xlsx.mockClear();
  fetched.mockReset();
  fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    asked.push(path);
    if (path === '/accounting/forecast' && init?.method === 'PUT') {
      if (refuse) return Promise.reject(refuse);
      const body = JSON.parse(init.body ?? '{}') as ForecastSave;
      sent.push(body);
      stored = { ...stored, ...body };
      return Promise.resolve({ ok: true, removed: [], ...body });
    }
    if (path === '/accounting/forecast') return Promise.resolve(stored);
    if (path === '/accounting/forecast/actual-departments') return split();
    if (path === '/accounting/forecast/departments') return Promise.resolve({ ...PERFORMANCE, teams });
    if (path === '/accounting/forecast/performance') return Promise.resolve({ months: {} });
    if (path.startsWith('/accounting/forecast/fairs?')) {
      return Promise.resolve({ from: '2026-12', to: '2027-11', sellsAtFairs: true, standIns: {}, months: fairMonths, fairs: fairList });
    }
    if (path.startsWith('/acc-events/departments/lines?')) {
      return Promise.resolve({ lines: [{ id: 'e1', day: '2026-10-31', month: '2026-10', doc: null, document: null, ref: 'JE-1', accountCode: '900-S001', accountName: 'SALARY', text: 'October pay', source: 'ledger', sen: 1_200_000 }], totalSen: 1_200_000, releaseEstimate: null });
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
const open = async (search = '', name: RegExp | string = /^Forecast P&L, Actual/) => { draw(search); await screen.findByRole('table', { name }); await eachShown(); };
const box = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const pair = (label: string) => ['amount', 'percent'].map((kind) => box(`${label} ${kind}`)).map((x) => [x.value, x.placeholder]);
const type = (label: string, value: string) => {
  const el = box(label);
  act(() => el.focus());
  fireEvent.change(el, { target: { value } });
  fireEvent.keyDown(el, { key: 'Enter' });
};
const departments = () => screen.getByRole('group', { name: 'Department' });
const eachShown = () => waitFor(() => expect(within(departments()).getAllByRole('button').length).toBeGreaterThan(1));
const department = (name: string) => fireEvent.click(within(departments()).getByRole('button', { name }));
const view = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Forecast view' })).getByRole('button', { name }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const toggle = (name: string) => fireEvent.click(screen.getByRole('switch', { name }));
const about = () => press('About these figures');
const REPLACE = "Replace the departments' own figures?";
const CLEAR = "Clear the departments' own figures?";
const asks = () => (screen.queryByText(REPLACE) ?? screen.queryByText(CLEAR))?.nextElementSibling?.textContent ?? null;
const answer = async (name: string) => { await act(async () => press(name)); expect(asks()).toBeNull(); };
const panels = () => screen.queryAllByRole('region', { name: /^Lines of/ }).map((p) => p.textContent);
const printed = (): string => {
  const { internal } = paper.mock.lastCall![0] as { internal: { pages: string[][] } };
  return [...internal.pages.flat().join('\n').matchAll(/\(([^)]*)\) Tj/g)].map((m) => m[1]).join(' ');
};
const lastSheet = () => xlsx.mock.calls[xlsx.mock.calls.length - 1]! as [{ title: string; meta: Array<{ label: string; value: string }>; notes: string[]; tables: Array<{ rows: Array<{ label: string; cells: number[] }> }> }, string];

describe('Actual by department', () => {
  test('All departments, then each: its part of every line, the charges between departments and its profit; together they are All departments', async () => {
    await open();
    expect(within(departments()).getAllByRole('button').map((b) => b.textContent)).toEqual(['All departments', 'Exhibition', 'Operation', 'G&A']);
    expect(screen.getByRole('table', { name: 'Forecast P&L, Actual' })).toBeTruthy();
    expect(row('between')).toBeNull();
    const ids = rowIds().filter((id) => !/^(total:)?auto/.test(id));
    const whole = new Map(ids.map((id) => [id, figures(id).map(senOf)]));
    expect(whole.get('net')).toEqual([4_000_000, 1_000_000, 3_000_000]);
    const added = new Map(ids.map((id) => [id, [0, 0, 0]]));
    const between = [0, 0, 0];
    for (const name of ['Exhibition', 'Operation', 'G&A']) {
      department(name);
      for (const id of ids.filter((x) => rowIds().includes(x))) figures(id).forEach((x, i) => { added.get(id)![i]! += senOf(x); });
      figures('total:between').forEach((x, i) => { between[i]! += senOf(x); });
    }
    expect(added).toEqual(whole);
    expect(between).toEqual([0, 0, 0]);
    department('Exhibition');
    expect(months('acc:500-0003')).toEqual(['50,000.00', '100,000.00']);
    expect(months('acc:601-0003')).toEqual(['30,000.00', '60,000.00']);
    expect(row('acc:900-S001')).toBeNull();
    expect(months('between:charge:ga')).toEqual(['(3,000.00)', '(6,000.00)']);
    expect(months('between:charge:trips')).toEqual(['(500.00)', '(500.00)']);
    expect(screen.getByText('Fair trips (3-month average)')).toBeTruthy();
    expect(months('net')).toEqual(['16,500.00', '33,500.00']);
    department('Operation');
    expect(months('acc:900-S001')).toEqual(['6,000.00', '6,000.00']);
    expect(box('2026-12 900-S001 amount').title).toBe("Its part of the company's 10,000.00, as the Department P&L's Actual split the line over Sep 2026 – Nov 2026.");
    expect(months('net')).toEqual(['(5,500.00)', '(5,500.00)']);
  });

  test('the address names the department: the table, the grey line, the Excel; one it does not know is All departments', async () => {
    await open('?fdept=ga', 'Forecast P&L, Actual, G&A');
    expect(await screen.findByText('Dec 2026 – Jan 2027 · 2 months · targets per account on the P&L’s layout · G&A')).toBeTruthy();
    press('Excel');
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const [sheet, file] = lastSheet();
    expect([sheet.title, file]).toEqual(['Forecast P&L · G&A', 'forecast-pnl-2026-12-to-2027-01-ga.xlsx']);
    expect(sheet.meta).toEqual(expect.arrayContaining([{ label: 'Department', value: 'G&A' }, { label: 'View', value: 'Actual' }]));
    const { rows } = sheet.tables[0]!;
    expect(rows.slice(0, rows.findIndex((r) => r.label.startsWith('How sales'))).map((r) => [r.label, ...r.cells.filter((_, i) => i % 2 === 0)])).toEqual([
      ['CHARGES BETWEEN DEPARTMENTS'], ['G&A share', 900_000, 300_000, 600_000], ['Total charges between departments', 900_000, 300_000, 600_000],
      ['G&A EXPENSES'], ['Administrative expense'], ['SALARY', 800_000, 400_000, 400_000], ['Total G&A expenses', 800_000, 400_000, 400_000],
      ['G&A PROFIT / (LOSS)', 100_000, -100_000, 200_000],
    ]);
    expect(rows.at(-1)!.label).toBe('Sales worked out');
    expect(sheet.notes[0]).toContain('By department: every line is split as the Department P&L’s Actual split it over Sep 2026 – Nov 2026');
  });

  test.each([
    ['Actual', 'ga', 'G&A', ['FORECAST P&L · G&A', 'New orders 200,000.00 100,000.00 100,000.00'], 'forecast-pnl-2026-12-to-2027-01-ga.pdf'],
    ['Performance', 'exhibition', 'Exhibition', ['FORECAST P&L · PERFORMANCE · EXHIBITION', 'Fairs starting in the month 1'], 'forecast-pnl-performance-2026-12-to-2026-12-exhibition.pdf'],
  ])('%s: PDF and Print come out, the department in the title on the paper and in the file name', async (look, dept, label, texts, file) => {
    await open(`?fdept=${dept}`, `Forecast P&L, Actual, ${label}`);
    view(look);
    await screen.findByRole('table', { name: `Forecast P&L, ${look}, ${label}` });
    for (const [button, action] of [['PDF', 'preview'], ['Print', 'print']] as const) {
      press(button);
      await waitFor(() => expect(paper).toHaveBeenLastCalledWith(expect.anything(), file, action));
      for (const text of texts) expect(printed()).toContain(text);
    }
  });

  test('one it does not know is All departments, whose Excel has no charges between departments', async () => {
    await open('?fdept=nowhere', 'Forecast P&L, Actual');
    expect(departments().querySelector('[aria-pressed="true"]')?.textContent).toBe('All departments');
    press('Excel');
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const [sheet, file] = lastSheet();
    expect([sheet.title, file]).toEqual(['Forecast P&L', 'forecast-pnl-2026-12-to-2027-01.xlsx']);
    expect(sheet.meta).toContainEqual({ label: 'Department', value: 'All departments' });
    expect(sheet.tables[0]!.rows.map((r) => r.label)).not.toContain('CHARGES BETWEEN DEPARTMENTS');
  });

  test('the department stays from Actual to Performance and back; Actual alone reads how its lines are split', async () => {
    await open('?fdept=exhibition', 'Forecast P&L, Actual, Exhibition');
    view('Performance');
    expect(await screen.findByRole('table', { name: 'Forecast P&L, Performance, Exhibition' })).toBeTruthy();
    view('Actual');
    expect(await screen.findByRole('table', { name: 'Forecast P&L, Actual, Exhibition' })).toBeTruthy();
    expect(asked.filter((p) => p === '/accounting/forecast/actual-departments')).toHaveLength(1);
  });

  test('opened at Performance, how Actual is split is not read', async () => {
    draw('?fbasis=performance');
    await screen.findByRole('table', { name: 'Forecast P&L, Performance' });
    expect(asked).not.toContain('/accounting/forecast/actual-departments');
  });
});

describe('typing on Actual by department', () => {
  test('RM on a department: that department alone, counted in the company; Save sends it apart from the company’s lines, and it is there again', async () => {
    await open('?fdept=operation');
    about();
    expect(screen.getByText('Typed for this department only. It counts in All departments and in every report that reads this forecast.')).toBeTruthy();
    type('2026-12 900-S001 amount', '8,000');
    expect(pair('2026-12 900-S001')).toEqual([['8,000.00', '8,000.00'], ['', '16.0%']]);
    expect(box('2026-12 900-S001 amount').title).toBe("Typed. Its part of the company's figure is 6,000.00. Empty the box to go back to it.");
    expect(months('net')).toEqual(['(7,500.00)', '(5,500.00)']);
    department('G&A');
    expect(months('acc:900-S001')).toEqual(['4,000.00', '4,000.00']);
    department('All departments');
    expect(pair('2026-12 900-S001')).toEqual([['12,000.00', '12,000.00'], ['', '24.0%']]);
    expect(box('2026-12 900-S001 amount').classList.contains(f.boxTyped!)).toBe(true);
    expect(box('2026-12 900-S001 amount').title).toBe("Typed for Operation. The system's figure is 10,000.00. Empty the box to go back to it.");
    expect(months('net')).toEqual(['8,000.00', '30,000.00']);
    press('Save');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ months: { '2026-12': {} }, suppliers: {}, departments: { '2026-12': { '900-S001': { operation: { amtSen: 800_000 } } } }, drivers: {}, autoFill: { '2026-12': true } });
    await waitFor(() => expect(screen.queryByText('Unsaved changes')).toBeNull());
    expect(months('net')).toEqual(['8,000.00', '30,000.00']);
    department('Operation');
    expect(box('2026-12 900-S001 amount').value).toBe('8,000.00');
  });

  test('% on a department is of the company’s sales, a purchase line’s of its own; emptied, back to its part', async () => {
    await open('?fdept=ga');
    type('2027-01 900-S001 percent', '12.5');
    expect(pair('2027-01 900-S001')).toEqual([['', '12,500.00'], ['12.5%', '12.5%']]);
    press('Display');
    toggle('Empty lines');
    type('2027-01 601-0003 percent', '1%');
    expect(months('acc:601-0003')).toEqual(['', '1,000.00']);
    department('All departments');
    expect(months('acc:601-0003')).toEqual(['30,000.00', '61,000.00']);
    expect(months('acc:900-S001')).toEqual(['10,000.00', '18,500.00']);
    expect(pair('2027-01 900-S001')).toEqual([['', '18,500.00'], ['18.5%', '18.5%']]);
    department('G&A');
    type('2027-01 900-S001 percent', '');
    expect(pair('2027-01 900-S001')).toEqual([['', '4,000.00'], ['', '4.0%']]);
    type('2027-01 601-0003 percent', '');
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  test('sales typed on a department are its sales; the cost of goods and the charges follow, the company’s worked-out sales no longer stand', async () => {
    await open('?fdept=exhibition');
    expect(row('total:auto').querySelector(`.${s.lookAverage}`)).toBeNull();
    type('2026-12 500-0003 amount', '80000');
    expect(months('acc:601-0003')).toEqual(['48,000.00', '60,000.00']);
    expect(months('between:charge:ga')).toEqual(['(4,800.00)', '(6,000.00)']);
    expect(row('total:auto').querySelectorAll(`.${s.lookAverage}`)).toHaveLength(1);
    expect(box('2026-12 500-0003 amount').title).toBe("Typed. Its part of the company's figure is 50,000.00. Empty the month's sales lines to go back to it.");
    expect(screen.queryByLabelText('2026-12 500-0003 percent')).toBeNull();
    department('All departments');
    expect(months('acc:500-0003')).toEqual(['80,000.00', '100,000.00']);
  });

  test('typed on All departments: the company’s figure, shared out as usual, in place of what single departments have; emptied, both go', async () => {
    stored = { ...FAIRS_COMPANY, months: { '2026-12': { '900-S001': { amtSen: 2_000_000 } } }, departments: { '2026-12': { '900-S001': { ga: { bp: 1000 } } } } };
    await open();
    expect(box('2026-12 900-S001 amount').title).toBe('Typed for G&A, over the 20,000.00 typed for the company. Empty the box to take both off.');
    expect(months('acc:900-S001')).toEqual(['17,000.00', '10,000.00']);
    type('2026-12 900-S001 amount', '30000');
    await answer('Replace them');
    expect(box('2026-12 900-S001 amount').title).toBe("Typed. The system's figure is 10,000.00. Empty the box to go back to it.");
    department('Operation');
    expect(months('acc:900-S001')).toEqual(['18,000.00', '6,000.00']);
    department('G&A');
    expect(months('acc:900-S001')).toEqual(['12,000.00', '4,000.00']);
    expect(box('2026-12 900-S001 percent').value).toBe('');
    department('All departments');
    type('2026-12 900-S001 amount', '');
    expect(pair('2026-12 900-S001')).toEqual([['', '10,000.00'], ['', '20.0%']]);
    press('Save');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ months: { '2026-12': {} }, departments: {} });
  });

  test('over what departments typed, All departments asks first: kept, all is as it was; replaced, it is the company’s and no more is asked', async () => {
    stored = { ...FAIRS_COMPANY, departments: { '2026-12': { '900-S001': { ga: { bp: 1000 }, operation: { amtSen: 800_000 } } } } };
    await open();
    const before = ['acc:900-S001', 'net'].map(months);
    type('2026-12 900-S001 amount', '30000');
    expect(screen.getByText(REPLACE)).toBeTruthy();
    expect(asks()).toBe('900-S001 · SALARY, Dec 2026\n\nOperation: 8,000.00\nG&A: 10.0%\n\n30,000.00 typed on All departments takes their place, shared out to the departments by their usual share.');
    expect([['acc:900-S001', 'net'].map(months), leaveGuardActive()]).toEqual([before, true]);
    await answer('Keep theirs');
    expect([['acc:900-S001', 'net'].map(months), leaveGuardActive(), screen.queryByText('Unsaved changes')]).toEqual([before, false, null]);
    type('2026-12 900-S001 percent', '45');
    expect(asks()).toContain('45.0% typed on All departments takes their place');
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    expect([asks(), ['acc:900-S001', 'net'].map(months)]).toEqual([null, before]);

    type('2026-12 900-S001 amount', '30000');
    await answer('Replace them');
    expect(pair('2026-12 900-S001')).toEqual([['30,000.00', '30,000.00'], ['', '60.0%']]);
    type('2026-12 900-S001 amount', '31000');
    expect([asks(), months('acc:900-S001')]).toEqual([null, ['31,000.00', '10,000.00']]);
    press('Save');
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ months: { '2026-12': { '900-S001': { amtSen: 3_100_000 } } }, departments: {} });
  });

  test('emptied over a department’s figure it asks too; another line, another month and a department’s own page do not', async () => {
    stored = { ...FAIRS_COMPANY, months: { '2026-12': {} }, departments: { '2026-12': { '900-S001': { ga: { amtSen: 500_000 } } } } };
    await open();
    type('2026-12 900-S001 amount', '');
    expect(screen.getByText(CLEAR)).toBeTruthy();
    expect(asks()).toBe('900-S001 · SALARY, Dec 2026\n\nG&A: 5,000.00\n\nEmptying the box on All departments takes these off too.');
    await answer('Keep theirs');
    expect(months('acc:900-S001')).toEqual(['11,000.00', '10,000.00']);
    type('2027-01 900-S001 amount', '7000');
    type('2026-12 601-0003 amount', '100');
    expect([asks(), months('acc:900-S001'), months('acc:601-0003')]).toEqual([null, ['11,000.00', '7,000.00'], ['100.00', '60,000.00']]);
    department('G&A');
    type('2026-12 900-S001 amount', '6000');
    expect([asks(), months('acc:900-S001')[0]]).toEqual([null, '6,000.00']);
    department('All departments');
    type('2026-12 900-S001 amount', '');
    await answer('Clear them');
    expect(months('acc:900-S001')).toEqual(['10,000.00', '7,000.00']);
  });

  test('a supplier typed on a purchase line a department typed on: asked with the first, not once the line is its suppliers’ sum', async () => {
    stored = { ...FAIRS_COMPANY, departments: { '2026-12': { '601-0003': { exhibition: { amtSen: 2_000_000 } } } } };
    await open();
    press('Show the suppliers of 601-0003');
    type('2026-12 601-0003 Alpha Trading amount', '9000');
    expect(asks()).toBe('601-0003 · PURCHASE OF SOFA, Dec 2026\n\nExhibition: 20,000.00\n\nWith a supplier typed, the line is its suppliers added up and these no longer count.');
    await answer('Keep theirs');
    expect([months('acc:601-0003')[0], box('2026-12 601-0003 Alpha Trading amount').value]).toEqual(['20,000.00', '']);
    type('2026-12 601-0003 Alpha Trading amount', '9000');
    await answer('Replace them');
    expect([box('2026-12 601-0003 Alpha Trading amount').value, box('2026-12 601-0003 amount').readOnly]).toEqual(['9,000.00', true]);
    type('2026-12 601-0003 Alpha Trading amount', '8000');
    expect([asks(), box('2026-12 601-0003 Alpha Trading amount').value]).toEqual([null, '8,000.00']);
    type('2026-12 601-0003 Alpha Trading amount', '');
    expect([asks(), months('acc:601-0003')[0]]).toEqual([null, '20,000.00']);
  });

  test('× on All departments clears a month’s department figures too', async () => {
    stored = { ...FAIRS_COMPANY, months: { '2027-01': {} }, departments: { '2027-01': { '900-S001': { ga: { amtSen: 1 } } } } };
    await open();
    expect(months('acc:900-S001')).toEqual(['10,000.00', '6,000.01']);
    press('Clear Jan 2027');
    expect(months('acc:900-S001')).toEqual(['10,000.00', '10,000.00']);
  });

  test('what is no number stays in red, holds Save back and goes nowhere; Esc puts the figure back', async () => {
    await open('?fdept=operation');
    type('2026-12 900-S001 amount', 'eight');
    const el = box('2026-12 900-S001 amount');
    expect([el.value, el.getAttribute('aria-invalid'), el.classList.contains(f.typeBad!)]).toEqual(['eight', 'true', true]);
    expect(screen.getByText('Enter a number, like 1980 or 45.')).toBeTruthy();
    type('2027-01 900-S001 amount', '7000');
    press('Save');
    expect(document.activeElement).toBe(el);
    expect(sent).toEqual([]);
    fireEvent.keyDown(el, { key: 'Escape' });
    expect([el.value, el.placeholder, el.getAttribute('aria-invalid')]).toEqual(['', '6,000.00', 'false']);
    press('Save');
    await waitFor(() => expect(sent.map((s) => s.departments)).toEqual([{ '2027-01': { '900-S001': { operation: { amtSen: 700_000 } } } }]));
  });
});

describe('what is the whole company’s on a department', () => {
  test('Auto, the sales’ drivers, months and suppliers are shown and not changed', async () => {
    stored = {
      ...FAIRS_COMPANY, months: { '2026-12': {} }, suppliers: { '2026-12': { '601-0003': { 'sup-a': { amtSen: 1_000_000 }, 'sup-b': { bp: 1000 } } } },
      drivers: { '2026-12': { newOrdersSen: null, depositBp: 6000, undatedBp: null } },
    };
    await open();
    expect(screen.getByLabelText<HTMLInputElement>('Work out Dec 2026').disabled).toBe(false);
    expect(screen.getByLabelText('2026-12 deposit percent')).toBeTruthy();
    expect(box('2026-12 601-0003 Alpha Trading amount').value).toBe('10,000.00');
    department('Exhibition');
    const tick = screen.getByLabelText<HTMLInputElement>('Work out Dec 2026');
    expect([tick.checked, tick.disabled]).toEqual([true, true]);
    for (const id of ['auto:new-orders', 'auto:deposit-rate', 'auto:deposits', 'auto:undated-rate']) expect(row(id).querySelector('input'), id).toBeNull();
    expect(months('auto:deposit-rate')).toEqual(['60.0%', '50.0%']);
    expect(months('auto:new-orders')).toEqual(['100,000.00', '100,000.00']);
    expect(months('acc:601-0003')).toEqual(['16,000.00', '54,000.00']);
    expect(box('2026-12 601-0003 amount').readOnly).toBe(true);
    expect(months('sup:601-0003:sup-a')).toEqual(['10,000.00', '']);
    expect(months('sup:601-0003:sup-b')).toEqual(['6,000.00', '']);
    expect(row('sup:601-0003:sup-a').querySelector('input')).toBeNull();
    for (const name of ['Add month', 'Clear Dec 2026']) expect(screen.queryByRole('button', { name }), name).toBeNull();
    expect(rowIds().filter((id) => id.startsWith('sup:'))).toEqual(['sup:601-0003:sup-a', 'sup:601-0003:sup-b']);
    press('Hide the suppliers of 601-0003');
    expect(row('sup:601-0003:sup-a')).toBeNull();
    about();
    expect(screen.getByText('Months, suppliers and how the sales are worked out are the whole company’s: change them on All departments.')).toBeTruthy();
  });

  test('the suppliers of a purchase line: each its part of the line on every department, together the company’s; a figure opens what it is of', async () => {
    stored = { ...FAIRS_COMPANY, purchases: { months: ['2026-09', '2026-10', '2026-11'], lines: { '601-0003': { 'sup-a': { '2026-09': 200_000, '2026-11': 400_000 }, 'sup-b': { '2026-10': 300_000 } } } } };
    split = () => Promise.resolve({ departments: { ...SPLIT.departments, lines: { ...SPLIT.departments.lines, '601-0003': { exhibition: 5_000, operation: 1_000 } } }, teams });
    await open();
    expect(rowIds().filter((id) => id.startsWith('sup:'))).toEqual([]);
    press('Show the suppliers of 601-0003');
    const ids = ['acc:601-0003', 'sup:601-0003:sup-a', 'sup:601-0003:sup-b'];
    const whole = ids.map((id) => figures(id).map(senOf));
    expect(whole).toEqual([[9_000_000, 3_000_000, 6_000_000], [6_000_000, 2_000_000, 4_000_000], [3_000_000, 1_000_000, 2_000_000]]);
    type('2026-12 601-0003 Alpha Trading amount', '35,000');
    expect([months('acc:601-0003'), months('sup:601-0003:sup-b')]).toEqual([['45,000.00', '60,000.00'], ['10,000.00', '20,000.00']]);
    const typedWhole = ids.map((id) => figures(id).map(senOf));
    const added = ids.map(() => [0, 0, 0]);
    for (const name of ['Exhibition', 'Operation']) {
      department(name);
      const here = ids.map((id) => figures(id).map(senOf));
      expect(here[0], name).toEqual(here[1]!.map((v, i) => v + here[2]![i]!));
      here.forEach((r, at) => { r.forEach((v, i) => { added[at]![i]! += v; }); });
      expect(row('sup:601-0003:sup-a').querySelector('input')).toBeNull();
    }
    expect(added).toEqual(typedWhole);
    expect(cellAt('sup:601-0003:sup-a', '2026-12').title).toContain('Its part of what is typed for the supplier on All departments.');
    expect(cellAt('sup:601-0003:sup-b', '2026-12').title).toContain('Its part of the line: 33.3% of what was bought on it over Sep 2026 – Nov 2026 (3,000.00 of 9,000.00).');
    department('All departments');
    press('Where Beta Supplies, Dec 2026 comes from');
    expect(panels()[0]).toContain('Beta Supplies · 601-0003');
    expect(panels()[0]).toContain('Its part of the line: 33.3% of what was bought on it over Sep 2026 – Nov 2026 (3,000.00 of 9,000.00). Sep 2026 0.00, Oct 2026 3,000.00, Nov 2026 0.00.10,000.00');
    press('Where PURCHASE OF SOFA, Dec 2026 comes from');
    expect(panels()[0]).toContain('Typed.35,000.00');
    press('Save');
    await waitFor(() => expect(sent.map((x) => x.suppliers)).toEqual([{ '2026-12': { '601-0003': { 'sup-a': { amtSen: 3_500_000 } } } }]));
  });

  test('someone who may not write: the figures of every department, the typed ones marked, and no box to type or press', async () => {
    auth.write = false;
    stored = { ...FAIRS_COMPANY, months: { '2026-12': {} }, departments: { '2026-12': { '900-S001': { ga: { bp: 1000 } } } } };
    await open('?fdept=ga');
    expect(document.querySelector('table input:not([type="checkbox"])')).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('Work out Dec 2026').disabled).toBe(true);
    const typedOne = cellAt('acc:900-S001', '2026-12');
    expect([figures('acc:900-S001')[1], shares('acc:900-S001')[1], typedOne.title]).toEqual(['5,000.00', '10.0%', "Typed. Its part of the company's figure is 4,000.00."]);
    expect(typedOne.classList.contains(s.lookTyped!)).toBe(true);
    for (const name of ['Save', 'Add month']) expect(screen.queryByRole('button', { name }), name).toBeNull();
    department('All departments');
    expect(document.querySelector('table input:not([type="checkbox"])')).toBeNull();
    expect(months('acc:900-S001')).toEqual(['11,000.00', '10,000.00']);
  });
});

describe('what the Department P&L’s Actual has, on both views', () => {
  const BOTH = ['Actual', 'Performance'] as const;
  const openAt = async (look: (typeof BOTH)[number], search = '') => {
    draw(`?${look === 'Performance' ? 'fbasis=performance' : 'fbasis=actual'}${search}`);
    await screen.findByRole('table', { name: new RegExp(`^Forecast P&L, ${look}`) });
    await eachShown();
  };
  const heads = () => screen.getAllByRole('columnheader').map((h) => h.textContent);
  const excel = async () => { xlsx.mockClear(); press('Excel'); await waitFor(() => expect(xlsx).toHaveBeenCalled()); return lastSheet()[0] as ReturnType<typeof lastSheet>[0] & { subtitle: string }; };

  test.each(BOTH)('%s: what the others pay G&A stands on top of its page; who sells pays it under its expenses', async (look) => {
    await openAt(look, '&fdept=ga');
    const source = look === 'Actual' ? 'auto' : 'fairs-count';
    const order = () => rowIds().filter((id) => ['tradingIncome', 'gross', 'expenses', 'between', 'net', source].includes(id));
    expect(order()).toEqual(['between', 'expenses', 'net', source]);
    expect(months('total:between')[0]).toBe('3,000.00');
    department('Exhibition');
    expect(order()).toEqual([source, 'tradingIncome', 'gross', 'between', 'net']);
    expect(months('total:between')[0]).toBe('(3,500.00)');
  });

  test.each(BOTH)('%s: L1 folds the groups on All and on a department, the Excel with them; one opened by hand opens', async (look) => {
    await openAt(look);
    press('Display');
    expect(within(screen.getByRole('group', { name: 'Levels' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['L1', 'L2', 'All']);
    press('L1');
    expect(row('acc:900-S001')).toBeNull();
    expect(months('expenses:pl:general')[0]).toBe('10,000.00');
    department('G&A');
    expect(row('acc:900-S001')).toBeNull();
    expect(months('expenses:pl:general')[0]).toBe('4,000.00');
    const sheet = await excel();
    expect(sheet.subtitle).toContain(' · level 1');
    expect(sheet.tables[0]!.rows.map((r) => r.label)).toEqual(expect.arrayContaining(['Administrative expense', 'Total G&A expenses']));
    expect(sheet.tables[0]!.rows.map((r) => r.label)).not.toContain('SALARY');
    press('Open Administrative expense');
    expect(months('acc:900-S001')[0]).toBe('4,000.00');
    expect((await excel()).tables[0]!.rows.map((r) => r.label)).toContain('SALARY');
  });

  test.each(BOTH)('%s: the % and the codes on or off, on the screen and in the Excel', async (look) => {
    await openAt(look, '&fdept=ga');
    press('Display');
    expect([screen.getByRole('switch', { name: '% of sales' }), screen.getByRole('switch', { name: 'Codes' })].map((x) => x.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(row('acc:900-S001').textContent).toMatch(/^SALARY/);
    const amount = months('acc:900-S001');
    toggle('% of sales');
    toggle('Codes');
    expect(row('acc:900-S001').textContent).toMatch(/^900-S001 · SALARY/);
    expect([months('acc:900-S001'), shares('acc:900-S001').join('')]).toEqual([amount, '']);
    expect(screen.queryAllByLabelText(/ percent$/)).toEqual([]);
    const { columns, rows } = (await excel()).tables[0] as unknown as { columns: Array<{ label: string }>; rows: Array<{ label: string }> };
    expect(columns.map((c) => c.label)).not.toContain('%');
    expect(rows.map((r) => r.label)).toContain('900-S001 · SALARY');
    toggle('Codes');
    expect(row('acc:900-S001').textContent).toMatch(/^SALARY/);
  });

  test('the dates keep whole months, a month alone has no Total; dates with none of the forecast say so', async () => {
    await openAt('Actual', '&ffrom=2027-01-01&fto=2027-01-31');
    expect(heads()).toEqual(['Account', 'Jan 2027Auto']);
    expect(await screen.findByText('Jan 2027 · 1 month · targets per account on the P&L’s layout')).toBeTruthy();
    expect(figures('net')).toEqual(['30,000.00']);
    const [sheet, file] = await excel().then(() => lastSheet());
    expect([sheet.meta[0], file]).toEqual([{ label: 'Months', value: 'Jan 2027' }, 'forecast-pnl-2027-01-to-2027-01.xlsx']);
    press('Open December 2026');
    expect(heads()).toEqual(['Account', 'Dec 2026Auto']);
    cleanup();
    draw('?ffrom=2030-01-01&fto=2030-01-31');
    expect(await screen.findByText('The forecast has no month in these dates: pick others, or All dates.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test.each(BOTH)('%s: the whole range is its Total alone, read and not typed', async (look) => {
    const only = look === 'Actual' ? '' : '&fdept=ga';
    if (look === 'Performance') fairMonths = [...fairMonths, { month: '2027-01', events: 1, estimated: 0, amounts: { sales: 5_000_000 } }];
    await openAt(look, only);
    press('Whole range');
    expect(heads()).toEqual(['Account', 'TotalDec 2026 – Jan 2027']);
    expect(document.querySelector('table input')).toBeNull();
    expect(figures('acc:900-S001')).toEqual([look === 'Actual' ? '20,000.00' : '8,000.00']);
    expect(screen.getByText('Whole range only shows: pick By month to type.')).toBeTruthy();
    press('By month');
    expect(heads()).toHaveLength(4);
  });

  test('a department’s totals over the months shown, and the rates it is paid or pays, to read', async () => {
    await openAt('Actual', '&fdept=ga');
    const totals = () => within(screen.getByRole('group', { name: /totals$/ }));
    expect(totals().getByText('Charges between departments').parentElement!.textContent).toContain('9,000');
    expect(totals().getByText('G&A profit').parentElement!.textContent).toContain('1,000');
    about();
    expect(screen.getByText('Paid 6% of the sales excluding service by Exhibition.')).toBeTruthy();
    expect(screen.getByText(/^The rates are Actual’s too: change them on the Department P&L/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /rate|share %/i })).toBeNull();
    department('Exhibition');
    expect(totals().getByText('Sales').parentElement!.textContent).toContain('150,000');
    expect(screen.getByText('Pays G&A 6% of the sales excluding service.')).toBeTruthy();
    department('All departments');
    expect(screen.queryByRole('group', { name: /totals$/ })).toBeNull();
    expect(screen.queryByText(/of the sales excluding service/)).toBeNull();
  });

  test('a figure opens what it comes from, and the booked lines of the months averaged; a group the lines it adds up', async () => {
    await openAt('Actual', '&fdept=ga');
    press('Where SALARY, Dec 2026 comes from');
    expect(panels()[0]).toContain('900-S001 · SALARY · Dec 2026 · G&A · forecast · 1 line');
    expect(panels()[0]).toContain("Its part of the company's 10,000.00, as the Department P&L's Actual split the line over Sep 2026 – Nov 2026.4,000.00");
    press('Show the lines booked over Sep 2026 – Nov 2026');
    expect(await screen.findByText('October pay')).toBeTruthy();
    expect(asked.at(-1)).toBe('/acc-events/departments/lines?view=dept&dbasis=actual&from=2026-09-01&to=2026-11-30&block=expenses&d=ga&keys=900-S001');
    fireEvent.click(within(cellAt('between:charge:ga', '2027-01')).getByRole('button'));
    expect(panels()).toHaveLength(1);
    expect(panels()[0]).toContain("6% of the month's sales excluding service, 100,000.00");
    fireEvent.click(within(cellAt('total:expenses', 'T')).getByRole('button'));
    expect(panels()[0]).toContain('Total G&A expenses · Dec 2026 – Jan 2027 · G&A · forecast · 2 lines');
  });

  test('on orders a figure opens its fairs, else the average or what is typed', async () => {
    fairList = [
      { id: 7, name: 'Made-up fair', start: '2026-12-05', month: '2026-12', lines: { sales: { sen: 3_000_000, source: 'forecast' } } },
      { id: 8, name: 'Second fair', start: '2026-12-19', month: '2026-12', lines: { sales: { sen: 2_000_000, source: 'last_event' } } },
    ];
    await openAt('Performance');
    press('Where Sales, Dec 2026 comes from');
    expect(panels()[0]).toContain("Made-up fairThe fair's typed forecast.30,000.00");
    expect(panels()[0]).toContain('Second fairThe actual of the last fair with the same organiser, venue and brand.20,000.00');
    type('2026-12 900-S001 · SALARY amount', '12,000');
    press('Where SALARY, Dec 2026 comes from');
    expect(panels()[0]).toContain("Operation900-S001 · SALARYTyped. The system's figure is 6,000.00.7,200.00");
  });

  test.each(BOTH)('%s: G&A’s payroll by HQ team, under it and not added to it', async (look) => {
    teams = [
      { key: 'team:Finance', label: 'Finance team · salary', code: '900-S001', averageSen: 300_000 },
      { key: 'team:HR', label: 'HR team · salary', code: '900-S001', averageSen: 100_000 },
    ];
    await openAt(look, '&fdept=ga');
    expect(await screen.findByText('of which Finance team')).toBeTruthy();
    expect([months('team:Finance')[0], months('team:HR')[0], months('acc:900-S001')[0], months('total:expenses')[0]]).toEqual(['3,000.00', '1,000.00', '4,000.00', '4,000.00']);
    department('Operation');
    expect(row('team:Finance')).toBeNull();
  });

  test('the columns are dragged, a department’s with them, each view keeping its own', async () => {
    const widths = () => [...document.querySelectorAll('table[aria-label^="Forecast P&L"] col')].map((c) => parseInt((c as HTMLElement).style.width, 10));
    await openAt('Actual');
    const laid = widths();
    fireEvent(screen.getByRole('columnheader', { name: /^Dec 2026/ }).querySelector('span[aria-hidden]')!, new MouseEvent('pointerdown', { bubbles: true, clientX: 100 }));
    fireEvent(window, new MouseEvent('pointermove', { clientX: 140 }));
    fireEvent(window, new MouseEvent('pointerup'));
    const dragged = laid.map((w, i) => (i < 2 ? w : w + 40));
    expect(widths()).toEqual(dragged);
    department('G&A');
    expect(widths()).toEqual(dragged);
    view('Performance');
    await screen.findByRole('table', { name: 'Forecast P&L, Performance, G&A' });
    expect(widths()).toEqual([laid[0], laid[2]]);
    view('Actual');
    await screen.findByRole('table', { name: 'Forecast P&L, Actual, G&A' });
    expect(widths()).toEqual(dragged);
  });

  test('the chart and Layout are All departments’, on both views', async () => {
    await openAt('Actual');
    expect(screen.getByRole('region', { name: 'Revenue, cost and expenses · Dec 2026 – Jan 2027' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Layout' })).toBeTruthy();
    department('G&A');
    expect(screen.queryByRole('region', { name: /^Revenue/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Layout' })).toBeNull();
    view('Performance');
    await screen.findByRole('table', { name: 'Forecast P&L, Performance, G&A' });
    expect(screen.queryByRole('button', { name: 'Layout' })).toBeNull();
    department('All departments');
    expect(screen.getByRole('button', { name: 'Layout' })).toBeTruthy();
  });
});

describe('nothing typed is lost to the tools', () => {
  test('folded away, out of the dates, added up whole: it counts, and Save sends every month of it', async () => {
    await open('?fdept=ga');
    type('2026-12 900-S001 amount', '8,000');
    press('Display');
    press('L1');
    expect(months('expenses:pl:general')).toEqual(['8,000.00', '4,000.00']);
    department('All departments');
    press('Open December 2026');
    press('Whole range');
    expect(screen.queryByLabelText('2026-12 900-S001 amount')).toBeNull();
    press('Save');
    await waitFor(() => expect(sent.map((x) => x.departments)).toEqual([{ '2026-12': { '900-S001': { ga: { amtSen: 800_000 } } } }]));
  });

  test('what is no number, folded and on another department since: still there, and Save opens the way to it', async () => {
    await open('?fdept=ga');
    type('2027-01 900-S001 amount', 'eight');
    press('Display');
    press('L1');
    department('Exhibition');
    press('Whole range');
    press('Save');
    expect(sent).toEqual([]);
    expect(await screen.findByRole('table', { name: 'Forecast P&L, Actual, G&A' })).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('January 2027, 900-S001 · SALARY, G&A: Enter a number, like 1980 or 45.');
    const el = box('2027-01 900-S001 amount');
    expect([el.value, el.getAttribute('aria-invalid'), document.activeElement === el]).toEqual(['eight', 'true', true]);
    type('2027-01 900-S001 amount', '900');
    expect(screen.queryByRole('alert')).toBeNull();
    press('Save');
    await waitFor(() => expect(sent.map((x) => x.departments)).toEqual([{ '2027-01': { '900-S001': { ga: { amtSen: 90_000 } } } }]));
  });

  test('a month out of the dates that the server refuses is brought back, its box in hand', async () => {
    refuse = Object.assign(new Error('2027-01 900-S001 ga amount: amount must be a whole number of sen'), { status: 400 });
    await open('?fdept=ga');
    type('2027-01 900-S001 amount', '900');
    department('All departments');
    press('Open December 2026');
    press('Save');
    expect((await screen.findByRole('alert')).textContent).toContain('amount must be a whole number of sen');
    expect(await screen.findByRole('table', { name: 'Forecast P&L, Actual, G&A' })).toBeTruthy();
    expect(document.activeElement).toBe(box('2027-01 900-S001 amount'));
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
  });
});

describe('how the lines are split, not read yet or not at all', () => {
  const never = () => new Promise<ForecastActualDepartmentsResponse>(() => {});
  const refused = () => Promise.reject(Object.assign(new Error('The Department P&L is busy.'), { status: 400 }));
  const TYPED: ForecastResponse = { ...FAIRS_COMPANY, months: { '2026-12': {} }, departments: { '2026-12': { '900-S001': { ga: { amtSen: 1 } } } } };

  test('nothing typed for a department: All departments shows at once, and says it is reading or why it could not', async () => {
    split = never;
    const { unmount } = draw();
    await screen.findByRole('table', { name: 'Forecast P&L, Actual' });
    expect(months('net')).toEqual(['10,000.00', '30,000.00']);
    expect(within(departments()).getAllByRole('button')).toHaveLength(1);
    expect(screen.getByText('Reading the last 3 months’ P&L for the departments…')).toBeTruthy();
    unmount();
    split = refused;
    draw();
    expect(await screen.findByText('The departments could not be read: The Department P&L is busy.')).toBeTruthy();
    expect(months('net')).toEqual(['10,000.00', '30,000.00']);
  });

  test('a department asked for, or one with something typed: no figure until it is read, and why if it cannot be', async () => {
    split = never;
    const waiting = draw('?fdept=ga');
    await screen.findByRole('group', { name: 'Department' });
    expect(screen.queryByRole('table')).toBeNull();
    waiting.unmount();
    stored = TYPED;
    split = refused;
    const failed = draw();
    expect((await screen.findByRole('alert')).textContent).toBe('The departments could not be read: The Department P&L is busy.');
    expect(screen.queryByRole('table')).toBeNull();
    failed.unmount();
    stored = FAIRS_COMPANY;
    draw('?fdept=ga');
    await screen.findByRole('alert');
    department('All departments');
    expect(await screen.findByRole('table', { name: 'Forecast P&L, Actual' })).toBeTruthy();
  });
});

describe('a company that does not sell at fairs, a month of it typed by hand with Auto off', () => {
  const SHOWROOM: ForecastActualDepartmentsResponse = {
    departments: {
      months: SPLIT.departments.months, selling: 'showroom', service: ['503-0000'], places: null,
      columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }],
      lines: { '500-0003': { showroom: 4_000_000 }, '900-S001': { showroom: 100_000, ga: 300_000 } },
      homes: { '500-0003': 'showroom', '601-0003': 'showroom', '900-A001': 'none', '900-S001': 'ga', '950-0000': 'ga' },
      between: [{ id: 'charge:ga', label: 'G&A share', payer: 'showroom', payee: 'ga', bp: 500, averageSen: 0 }],
    },
  };
  beforeEach(() => {
    split = () => Promise.resolve(SHOWROOM);
    stored = { ...FAIRS_COMPANY, sellsAtFairs: false, months: { '2026-12': { '500-0003': { amtSen: 9_000_000 }, '601-0003': { bp: 5000 }, '900-S001': { amtSen: 800_000 }, '900-A001': { bp: 100 } } }, autoFill: { '2026-12': false } };
  });

  test('its own departments; the month typed by hand keeps its totals, split down to each one’s profit', async () => {
    await open();
    expect(screen.queryByRole('group', { name: 'Forecast view' })).toBeNull();
    expect(within(departments()).getAllByRole('button').map((b) => b.textContent)).toEqual(['All departments', 'Showroom', 'G&A', 'No department yet']);
    expect(screen.getByLabelText<HTMLInputElement>('Work out Dec 2026').checked).toBe(false);
    expect(months('net')[0]).toBe('36,100.00');
    expect(box('2026-12 900-S001 amount').value).toBe('8,000.00');
    department('Showroom');
    expect(['acc:500-0003', 'acc:601-0003', 'acc:900-S001', 'total:between', 'net'].map((id) => months(id)[0])).toEqual(['90,000.00', '45,000.00', '2,000.00', '(4,500.00)', '38,500.00']);
    department('G&A');
    expect(['acc:900-S001', 'total:between', 'net'].map((id) => months(id)[0])).toEqual(['6,000.00', '4,500.00', '(1,500.00)']);
    department('No department yet');
    expect(['acc:900-A001', 'net'].map((id) => months(id)[0])).toEqual(['900.00', '(900.00)']);
    expect(box('2026-12 900-A001 amount').title).toBe("All of the company's: nothing was booked on the line over Sep 2026 – Nov 2026, so it goes to its own department.");
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  test('Excel of its department names no view', async () => {
    await open('?fdept=showroom');
    press('Excel');
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const [sheet, file] = lastSheet();
    expect([sheet.title, file]).toEqual(['Forecast P&L · Showroom', 'forecast-pnl-2026-12-to-2027-01-showroom.xlsx']);
    expect(sheet.meta.map((x) => x.label)).toEqual(['Months', 'Department']);
  });
});
