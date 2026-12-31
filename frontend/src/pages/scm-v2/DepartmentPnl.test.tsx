/* The Department P&L tab (owner 2026-11-19: an Operation report = his "Operation
   PNL - Auto" sheet, a G&A report, and 「我要可以看全部的，也要可以看单独部门的」;
   2026-11-25: Actual or Performance, the selling department paying the others;
   owner 2026-12-03: 「我希望overall actual 和department （all department）actual 应该一样」,
   「就是每个account的 detail」, nothing spread; 2026-12-04: the Overall P&L moved here,
   「all department 我只想看total」). The replies are made up in the handlers' own shapes
   over a two-month world (DepartmentPnl.fixture.json; the server half is
   backend/tests/departmentPnl.test.ts). Pinned:
     • Actual, the default: All departments is the company's P&L page itself (Reports.tsx,
       its own test), the department switch in its toolbar;
     • Performance: All departments the company's accounts on its tree, the Total only —
       the departments added up, no department's column, no charges between them; the
       levels and the Codes switch; the % of the company's sales beside; by month (owner
       2026-12-08: 「为什么all department 没有by month?」) the Total, then each month's own
       read, the newest leftmost;
     • a figure opens the lines behind it under its line (owner 2026-11-20: 「我希望这里点开
       也能看」), on orders too, All's Total as well (owner 2026-12-30: 「我说的点不开是点不开看
       detail ledger」), sales and cost of sales their sales orders, each number the order's
       page; a charge its months at the rate;
     • a department's own P&L: its part of the books (Performance: its orders' sales and
       cost by product group), the charges between departments, its profit — the profit
       of its column on All; the rates Finance sets here; G&A's HQ teams; Operation's
       sheet by DO and region beside, nothing spread;
     • a supplier's rebate estimated on orders stands in the group the P&L's layout puts it in
       (owner 2026-12-28), and the note says where it is from there as well; a group opened
       asks for the lines of all it holds;
     • the department switch lives in the URL; a department's page folds to a level (owner
       2026-12-21: 「也要可以有level」), its file with it;
     • a figure holding an estimate (owner 2026-12-02: 像hookka这样) is shaded and says so on
       hover, on every view, and its lines say what the estimate is; on orders a month with no
       commission bill keyed yet stands in at its orders' Event Commission (2026-12-08);
     • on orders the booth setup of a company selling at fairs is each fair's, in the month it
       starts (owner 2026-12-16): said in the note, on hover where a fair has no cost yet, and
       line by line behind the figure. */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import fixture from './DepartmentPnl.fixture.json';

const { fetchMock, xlsx } = vi.hoisted(() => ({
  fetchMock: vi.fn(async (_path: string, _init?: RequestInit): Promise<unknown> => ({ ok: true })),
  xlsx: vi.fn(async (_sheet: unknown, _name: string): Promise<void> => undefined),
}));
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: xlsx }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true }) }));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({
  authedFetch: (path: string, init?: RequestInit) => fetchMock(path, init),
}));
vi.mock('./Reports', () => ({
  PnLTab: ({ departmentPicker }: { departmentPicker: ReactNode }) => <section aria-label="The company's P&L">{departmentPicker}</section>,
}));

import { DepartmentPnlTab, departmentChoices } from './DepartmentPnl';
import type { DepartmentPlan } from '../../vendor/scm/lib/department-queries';
import type { JournalDocument } from '../../vendor/scm/lib/journal-refs';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { estimateCells, releaseText, standInCells } from './reports/pnlEstimates';

type Entry = { id: string; month: string; day: string | null; accountCode: string; accountName: string | null; doc: string | null; document: JournalDocument | null; ref: string | null; text: string | null; dept: string; team: string | null; sen: number; source: string };
const reply = (lines: Entry[]) => ({ lines, totalSen: lines.reduce((t, l) => t + l.sen, 0) });
const ledger = (id: string, day: string, accountCode: string, accountName: string, text: string, dept: string, sen: number, team: string | null = null): Entry =>
  ({ id, month: day.slice(0, 7), day, accountCode, accountName, doc: `API-${id}`, document: { kind: 'API', id: `bill-${id}`, number: `API-${id}` }, ref: `JE-${id}`, text, dept, team, sen, source: 'ledger' });
const LINES: Record<string, ReturnType<typeof reply>> = {
  '900-S100': reply([
    ledger('g7', '2026-09-30', '900-S100', 'STAFF SALARIES & OVERTIME', "WAREHOUSE OPERATIONS SALARY - SEPT'26", 'operation', 90_000),
    ledger('g8', '2026-09-30', '900-S100', 'STAFF SALARIES & OVERTIME', "OPERATION STOREKEEPER PG SALARY - SEPT'26", 'operation', 30_000),
    ledger('g28', '2026-10-31', '900-S100', 'STAFF SALARIES & OVERTIME', "WAREHOUSE OPERATIONS SALARY - OCT'26", 'operation', 93_000),
  ]),
  'team:FINANCE': reply([
    ledger('g5', '2026-09-30', '900-S100', 'STAFF SALARIES & OVERTIME', "FINANCE - SALARY - SEP'26", 'ga', 80_000, 'FINANCE'),
    ledger('g26', '2026-10-31', '900-S100', 'STAFF SALARIES & OVERTIME', "FINANCE - SALARY - OCT'26", 'ga', 82_000, 'FINANCE'),
  ]),
  '900-T009': reply(['2026-09', '2026-10'].map((month, i) => ({
    id: `rate:${month}:900-T009`, month, day: null, accountCode: '900-T009', accountName: 'TERMINAL INTEREST CHARGES', doc: null, document: null, ref: null, text: null,
    dept: 'exhibition', team: null, sen: [50_000, 36_000][i]!, source: 'rate',
  }))),
  'order:bedframe': reply([['SO-1', '2026-09-05', 'BUYER ONE', 1_800_000] as const, ['SO-2', '2026-10-12', 'BUYER TWO', 700_000] as const].map(([no, day, buyer, sen]) => ({
    id: `order:${no}`, month: day.slice(0, 7), day, accountCode: '', accountName: null, doc: no, document: { kind: 'SO', id: no, number: no }, ref: null, text: buyer,
    dept: 'exhibition', team: null, sen, source: 'order',
  }))),
};
fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
  if (init?.method === 'PUT') return { ok: true };
  if (path.startsWith('/acc-events/departments/plan?dbasis=')) return { ...fixture.plan, showrooms: null };
  if (path.startsWith('/acc-events/departments/lines?')) return LINES[new URLSearchParams(path.split('?')[1]).get('keys') ?? ''] ?? reply([]);
  if (path.startsWith('/acc-events/departments/all?dbasis=actual&')) return fixture.allActual;
  if (path.startsWith('/acc-events/departments/all?dbasis=performance&')) return fixture.all;
  if (path.startsWith('/acc-events/departments/operation?')) return fixture.sheet;
  if (path.startsWith('/accounting/gl/refs?')) {
    const named = (list: string | null) => (list ?? '').split(',').filter(Boolean);
    const asked = new URLSearchParams(path.split('?')[1]);
    return {
      entries: Object.fromEntries(named(asked.get('je')).map((no) => [no, { doc: no.replace('JE', 'PV'), document: { kind: 'PV', id: `id-${no}`, number: no.replace('JE', 'PV') } }])),
      bills: Object.fromEntries(named(asked.get('bill')).map((no) => [no, { kind: 'ODB', id: '6', number: no }])),
    };
  }
  const dept = /^\/acc-events\/departments\/dept\?d=(\w+)&/.exec(path)?.[1];
  if (dept) return (fixture as Record<string, unknown>)[dept];
  throw new Error(`unexpected ${path}`);
});
beforeEach(() => {
  fetchMock.mockClear();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

const draw = (search = '') => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter initialEntries={[`/scm/accounting?tab=departments&from=2026-09-01&to=2026-10-31${search}`]}>
      <QueryClientProvider client={qc}><DepartmentPnlTab /></QueryClientProvider>
    </MemoryRouter>,
  );
};
const ALL = 'Department P&L, all departments';
const putOf = (path: string) => fetchMock.mock.calls.filter(([p, i]) => p === path && i?.method === 'PUT').map(([, i]) => JSON.parse(String(i!.body)));
const rowOf = (table: HTMLElement, label: string) => within(table).getAllByText(label)[0]!.closest('tr')!;
const rowText = (table: HTMLElement, label: string) => rowOf(table, label).textContent;
const figures = (table: HTMLElement, label: string) => within(rowOf(table, label)).getAllByRole('cell').map((td) => td.textContent);
const heads = (table: HTMLElement) => within(table).getAllByRole('columnheader').map((h) => h.textContent);
const linesAsked = () => fetchMock.mock.calls.map(([p]) => String(p)).filter((p) => p.startsWith('/acc-events/departments/lines?')).map((p) => Object.fromEntries(new URLSearchParams(p.split('?')[1])));
const read = (path: string) => fetchMock.mock.calls.some(([p]) => String(p) === path);
const MONTHS = { from: '2026-09-01', to: '2026-10-31' };

describe('All departments', () => {
  test("Actual, the default: All departments is the company's P&L page itself, the department switch in its toolbar; no department's figures are read", async () => {
    draw('');
    const page = await screen.findByRole('region', { name: "The company's P&L" });
    const group = within(page).getByRole('group', { name: 'Department' });
    await waitFor(() => expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['All departments', 'Exhibition', 'Operation', 'Logistics', 'Setup & dismantle', 'G&A']));
    expect(fetchMock.mock.calls.some(([p]) => String(p).startsWith('/acc-events/departments/all'))).toBe(false);
    fireEvent.click(within(group).getByRole('button', { name: 'Operation' }));
    expect(await screen.findByRole('table', { name: 'Department P&L, Operation' })).toBeTruthy();
    expect(read('/acc-events/departments/dept?d=operation&dbasis=actual&from=2026-09-01&to=2026-10-31')).toBe(true);
    expect(screen.queryByRole('region', { name: "The company's P&L" })).toBeNull();
    expect(document.body.textContent).toContain('as the company P&L takes it');
    expect(document.body.textContent).not.toContain('Overall P&L');
    fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name: 'All departments' }));
    expect(await screen.findByRole('region', { name: "The company's P&L" })).toBeTruthy();
  });

  test("Performance: the company's accounts on its tree, the Total only — the departments added up; no department's column, no charges between them", async () => {
    draw('&dbasis=performance&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    expect(heads(table)).toEqual(['Account', 'Totaldepartments added up']);
    const bedframe = within(table).getAllByText('Bedframe').map((el) => el.closest('tr')!);
    expect(bedframe.map((tr) => within(tr).getAllByRole('cell').map((td) => td.textContent))).toEqual([['25,000.00'], ['10,000.00']]);
    expect(figures(table, 'Merchandise — 2% of sales excluding service, in place of 900-T009 TERMINAL INTEREST CHARGES (RM 135.00 booked)')).toEqual(['860.00']);
    expect(figures(table, 'NET PROFIT')).toEqual(['(3,375.00)']);
    expect(within(table).queryByText('G&A — 5% of sales excluding service')).toBeNull();
    expect(within(table).queryByText('Total charges between departments')).toBeNull();
    expect(screen.queryByText(/Stock is not closed for this period yet/)).toBeNull();
    expect(screen.getByText(/No department yet: 900-U014 · UPKEEP OF LORI - VRH 9058 \(200\.00\) — .* until then it is in the Total but in no department\./)).toBeTruthy();
    const tiles = screen.getByRole('group', { name: 'All departments totals' });
    expect(within(tiles).getByText('43,000')).toBeTruthy();
    expect(within(tiles).getByText('60.5% of sales')).toBeTruthy();
    expect(within(tiles).getByText('(3,375)')).toBeTruthy();
    expect(within(tiles).queryByText(/Exhibition profit/)).toBeNull();
    expect(read('/acc-events/departments/all?dbasis=performance&from=2026-09-01&to=2026-10-31')).toBe(true);
  });

  test("each % beside is of the company's sales", async () => {
    draw('&dbasis=performance');
    const table = await screen.findByRole('table', { name: ALL });
    expect(heads(table)).toEqual(['Account', 'Totaldepartments added up%']);
    expect(figures(table, 'BOOTH SET UP')).toEqual(['8,500.0019.8%']);
  });

  test("Performance: every figure but the profits opens, the Total's lines whichever department has them, sales and cost of sales their orders", async () => {
    draw('&dbasis=performance&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    const printed = within(table).getAllByRole('row').filter((tr) => within(tr).queryAllByRole('cell').some((td) => /\d/.test(td.textContent)));
    const shut = printed.filter((tr) => within(tr).getAllByRole('cell').every((td) => within(td).queryByRole('button') === null));
    expect(shut.map((tr) => within(tr).getByRole('rowheader').textContent)).toEqual(['GROSS PROFIT', 'NET PROFIT']);
    const whole = { view: 'all', d: 'all', dbasis: 'performance', ...MONTHS };
    fireEvent.click(within(rowOf(table, 'SHOW ROOM (KELANA JAYA)')).getByRole('button', { name: '900-R009 · SHOW ROOM (KELANA JAYA) · Total' }));
    await screen.findByRole('region', { name: 'Lines of 900-R009 · SHOW ROOM (KELANA JAYA)' });
    expect(linesAsked().at(-1)).toEqual({ ...whole, block: 'expenses', keys: '900-R009' });
    fireEvent.click(within(rowOf(table, 'Bedframe')).getByRole('button', { name: 'Bedframe · Total' }));
    const orders = await screen.findByRole('region', { name: 'Lines of Bedframe' });
    expect((await within(orders).findByRole('link', { name: 'SO-2' })).getAttribute('href')).toBe('/scm/sales-orders/SO-2');
    expect(linesAsked().at(-1)).toEqual({ ...whole, block: 'tradingIncome', keys: 'order:bedframe' });
    expect(screen.getByText(/Click a figure for the lines behind it\.$/)).toBeTruthy();
  });

  test('by month: the Total, then each month from its own read, the newest leftmost; each estimate in its own month', async () => {
    const base = fetchMock.getMockImplementation()!;
    const OCT_BOOTH = { '900-B003': { '2026-10': 450_000 } };
    const monthOf = (ym: string, f: number, estimated: Record<string, unknown>) => {
      const scale = (n: { amountSen: number; cells: Record<string, number>; children: unknown[] }): unknown => ({
        ...n, amountSen: Math.round(n.amountSen * f), cells: Object.fromEntries(Object.entries(n.cells).map(([k, v]) => [k, Math.round(v * f)])),
        children: n.children.map((c) => scale(c as typeof n)),
      });
      const blocks = Object.fromEntries(Object.entries(fixture.all.blocks).map(([k, nodes]) => [k, (nodes as Parameters<typeof scale>[0][]).map(scale)]));
      const totals = Object.fromEntries(Object.entries(fixture.all.totals).map(([k, t]) => [k, Object.fromEntries(Object.entries(t).map(([f2, v]) => [f2, Math.round(v * f)]))]));
      return { ...fixture.all, from: `${ym}-01`, to: ym === '2026-09' ? '2026-09-30' : '2026-10-31', months: [ym], blocks, totals, estimated };
    };
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/acc-events/departments/all?dbasis=performance&from=2026-10-01&to=2026-10-31') return monthOf('2026-10', 0.6, { exhibition: OCT_BOOTH, total: OCT_BOOTH });
      if (path === '/acc-events/departments/all?dbasis=performance&from=2026-09-01&to=2026-09-30') return monthOf('2026-09', 0.4, {});
      if (path.startsWith('/acc-events/departments/all?dbasis=performance&')) return { ...fixture.all, estimated: { exhibition: OCT_BOOTH, total: OCT_BOOTH } };
      return base(path, init);
    });
    try {
      draw('&dbasis=performance&dpct=0&dm=months');
      const table = await screen.findByRole('table', { name: ALL });
      await waitFor(() => expect(heads(table)).toEqual(['Account', 'Totaldepartments added up', 'Oct 2026', 'Sep 2026']));
      expect(figures(table, 'BOOTH SET UP')).toEqual(['8,500.00', '5,100.00', '3,400.00']);
      expect(figures(table, 'NET PROFIT')).toEqual(['(3,375.00)', '(2,025.00)', '(1,350.00)']);
      const shadedAt = within(rowOf(table, 'BOOTH SET UP')).getAllByRole('cell').flatMap((td, i) => (td.hasAttribute('data-estimate') ? [i] : []));
      expect(shadedAt).toEqual([0, 1]);
      expect(within(screen.getByRole('group', { name: 'Whole range or by month' })).getByRole('button', { name: 'By month' }).getAttribute('aria-pressed')).toBe('true');
      expect(read('/acc-events/departments/all?dbasis=performance&from=2026-09-01&to=2026-10-31')).toBe(true);
      fireEvent.click(within(screen.getByRole('group', { name: 'Whole range or by month' })).getByRole('button', { name: 'Whole range' }));
      await waitFor(() => expect(heads(table)).toEqual(['Account', 'Totaldepartments added up']));
    } finally {
      fetchMock.mockImplementation(base);
    }
  });

  test("the levels fold the categories; Codes puts each account's code before its name", async () => {
    draw('&dbasis=performance&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    expect(within(table).queryByText('900-B003')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Codes' }));
    expect(within(table).getByText('900-B003')).toBeTruthy();
    const levels = screen.getByRole('group', { name: 'Levels' });
    expect(within(levels).getAllByRole('button').map((b) => b.textContent)).toEqual(['L1', 'L2', 'All']);
    fireEvent.click(within(levels).getByRole('button', { name: 'L1' }));
    await waitFor(() => expect(within(table).queryByText('WAREHOUSE - (PENANG)')).toBeNull());
    expect(within(table).queryByText('Total RENTAL')).toBeNull();
    expect(figures(table, 'RENTAL')).toEqual(['9,400.00']);
  });
});

describe("a department's own P&L", () => {
  test("Exhibition on its orders: the product groups' sales and cost, what it booked, the charges it pays; the profit of its column on All", async () => {
    draw('&dbasis=performance&dv=exhibition');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    expect(within(table).getByText('SALES (SALES ORDERS BY SO DATE)')).toBeTruthy();
    expect(rowText(table, 'Bedframe')).toContain('25,000.00');
    expect(rowText(table, 'Total sales')).toContain('43,000.00');
    expect(rowText(table, 'Total cost of sales')).toContain('17,000.00');
    expect(rowText(table, 'GROSS PROFIT')).toContain('26,000.00');
    expect(rowText(table, 'BOOTH SET UP')).toContain('8,500.00');
    expect(rowText(table, 'G&A — 5% of sales excluding service')).toContain('(2,150.00)');
    expect(rowText(table, 'Total charges between departments')).toContain('(5,590.00)');
    expect(rowText(table, 'EXHIBITION PROFIT / (LOSS)')).toContain('10,640.00');
    expect(screen.getByText('2 orders by SO date')).toBeTruthy();
  });

  test('its sales and cost of sales open the orders behind them, each under its customer, the number opening the order', async () => {
    draw('&dbasis=performance&dv=exhibition');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    const asked = { view: 'dept', d: 'exhibition', dbasis: 'performance', ...MONTHS };
    fireEvent.click(within(rowOf(table, 'Bedframe')).getByRole('button', { name: '25,000.00' }));
    const panel = await screen.findByRole('region', { name: 'Lines of Bedframe' });
    expect((await within(panel).findByRole('link', { name: 'SO-1' })).getAttribute('href')).toBe('/scm/sales-orders/SO-1');
    expect(heads(panel)).toEqual(['Date', 'Document', 'Description', 'Amount']);
    expect(rowText(panel, 'BUYER ONE')).toMatch(/SO-1BUYER ONE18,000\.00$/);
    expect(within(panel).getByText('25,000.00')).toBeTruthy();
    expect(within(panel).queryByRole('link', { name: /General ledger/ })).toBeNull();
    expect(linesAsked().at(-1)).toEqual({ ...asked, block: 'tradingIncome', keys: 'order:bedframe' });
    fireEvent.click(within(rowOf(table, 'Total cost of sales')).getByRole('button', { name: '17,000.00' }));
    await screen.findByRole('region', { name: 'Lines of Total cost of sales' });
    expect(linesAsked().at(-1)).toEqual({ ...asked, block: 'costOfSales', keys: 'order:bedframe,order:mattress' });
  });

  test("Exhibition: a charge opens its months at the rate; merchandise's rate is Finance's to set", async () => {
    draw('&dbasis=performance&dv=exhibition');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    fireEvent.click(within(rowOf(table, 'G&A — 5% of sales excluding service')).getByRole('button', { name: '(2,150.00)' }));
    const panel = await screen.findByRole('region', { name: 'Lines of G&A — 5% of sales excluding service' });
    expect(within(panel).getByText("5% of the month's sales excluding service, 25,000.00")).toBeTruthy();
    expect(within(panel).getByText("5% of the month's sales excluding service, 18,000.00")).toBeTruthy();
    expect(screen.queryByLabelText('Merchandise percent')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByLabelText('Merchandise percent'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putOf('/acc-events/departments/rate')).toContainEqual({ dept: 'merchandise', pct: 2.5 }));
  });

  test("Exhibition: a figure reads the department's lines on the page's basis; merchandise's are at its rate", async () => {
    draw('&dbasis=performance&dv=exhibition');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    fireEvent.click(within(rowOf(table, 'BOOTH SET UP')).getByRole('button', { name: '8,500.00' }));
    await screen.findByRole('region', { name: 'Lines of 900-B003 · BOOTH SET UP' });
    expect(linesAsked().at(-1)).toEqual({ view: 'dept', dbasis: 'performance', ...MONTHS, block: 'expenses', d: 'exhibition', keys: '900-B003' });
    const merchandise = 'Merchandise — 2% of sales excluding service, in place of 900-T009 TERMINAL INTEREST CHARGES (RM 135.00 booked)';
    fireEvent.click(within(rowOf(table, merchandise)).getByRole('button', { name: '860.00' }));
    const panel = await screen.findByRole('region', { name: `Lines of ${merchandise}` });
    expect(await within(panel).findByText('Sep 2026: at its rate, in place of what was booked')).toBeTruthy();
    expect(within(panel).getByText('Oct 2026: at its rate, in place of what was booked')).toBeTruthy();
  });

  test('Operation: what it is paid less its own costs and what it passes on to Logistics; a figure reads its lines', async () => {
    draw('&dbasis=performance&dv=operation');
    const table = await screen.findByRole('table', { name: 'Department P&L, Operation' });
    expect(within(table).queryByText('GROSS PROFIT')).toBeNull();
    expect(rowText(table, 'ADDITIONAL INCOME')).toContain('700.00');
    expect(rowText(table, 'Total Operation expenses')).toContain('9,390.00');
    expect(rowText(table, 'Operation — 7% of sales excluding service')).toContain('3,010.00');
    expect(rowText(table, 'Logistics — 3% of sales excluding service, from Operation')).toContain('(1,290.00)');
    expect(rowText(table, 'Total charges between departments')).toContain('1,720.00');
    expect(rowText(table, 'OPERATION PROFIT / (LOSS)')).toContain('(6,970.00)');
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText(/Operation passes 3% of the sales excluding service on to Logistics/)).toBeTruthy();
    fireEvent.click(within(rowOf(table, 'WAREHOUSE - (BELAKONG)')).getByRole('button', { name: '5,400.00' }));
    await screen.findByRole('region', { name: 'Lines of 900-R005 · WAREHOUSE - (BELAKONG)' });
    expect(linesAsked().at(-1)).toEqual({ view: 'dept', dbasis: 'performance', ...MONTHS, block: 'expenses', d: 'operation', keys: '900-R005' });
  });

  test("Operation: its P&L, or the owner's sheet by DO and region beside", async () => {
    draw('&dbasis=performance&dv=operation');
    await screen.findByRole('table', { name: 'Department P&L, Operation' });
    fireEvent.click(within(screen.getByRole('group', { name: 'Operation P&L or its sheet' })).getByRole('button', { name: 'Sheet by DO & region' }));
    expect(await screen.findByRole('table', { name: 'Operation sheet, by DO and region' })).toBeTruthy();
    expect(read('/acc-events/departments/operation?from=2026-09-01&to=2026-10-31')).toBe(true);
  });

  test('Logistics: its 3% from Operation less the delivery cost; the fairs said when unread', async () => {
    draw('&dbasis=performance&dv=logistics');
    const table = await screen.findByRole('table', { name: 'Department P&L, Logistics' });
    expect(rowText(table, 'Logistics — 3% of sales excluding service, from Operation')).toContain('1,290.00');
    expect(rowText(table, 'LOGISTICS PROFIT / (LOSS)')).toContain('(820.00)');
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'About these figures' }));
    expect(screen.getByText(/Logistics is paid 3% of the sales excluding service by Operation/)).toBeTruthy();
    expect(screen.getByText(/The fairs could not be read — the fairs are not reachable from here/)).toBeTruthy();
  });

  test('Setup & dismantle: its 1% less the fair transport, whichever department booked it; an account opens its lines', async () => {
    draw('&dbasis=performance&dv=setupDismantle');
    const table = await screen.findByRole('table', { name: 'Department P&L, Setup & dismantle' });
    expect(rowText(table, 'Setup & dismantle — 1% of sales excluding service')).toContain('430.00');
    expect(rowText(table, 'SETUP & DISMANTLE PROFIT / (LOSS)')).toContain('(190.00)');
    fireEvent.click(within(rowOf(table, 'TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)')).getByRole('button', { name: '620.00' }));
    await screen.findByRole('region', { name: 'Lines of 900-T031 · TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)' });
    expect(linesAsked().at(-1)).toEqual({ view: 'dept', dbasis: 'performance', ...MONTHS, block: 'expenses', d: 'setupDismantle', keys: '900-T031' });
  });

  test("a department's page folds to a level, and so does its file", async () => {
    draw('&dbasis=performance&dv=ga');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(rowText(table, 'SHOW ROOM (KELANA JAYA)')).toContain('2,200.00');
    expect(rowText(table, 'RENTAL')).toBe('RENTAL');
    fireEvent.click(screen.getByRole('button', { name: 'Display' }));
    const levels = within(screen.getByRole('group', { name: 'Levels' }));
    expect(levels.getAllByRole('button').map((b) => b.textContent)).toEqual(['L1', 'L2', 'All']);
    fireEvent.click(levels.getByRole('button', { name: 'L1' }));
    expect(within(table).queryByText('SHOW ROOM (KELANA JAYA)')).toBeNull();
    expect(rowText(table, 'RENTAL')).toContain('2,200.00');
    expect(rowText(table, 'Total G&A expenses')).toContain('7,995.00');
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalled());
    const sheet = xlsx.mock.calls.at(-1)![0] as ReportSheet;
    expect(sheet.subtitle).toBe('Sep 2026 – Oct 2026 · RM · level 1');
    expect(sheet.tables[0]!.rows.map((r) => r.label)).toEqual([
      'CHARGES BETWEEN DEPARTMENTS', 'G&A — 5% of sales excluding service', 'Total charges between departments',
      'OTHER INCOME', 'OTHER INCOMES', 'Total other income',
      'G&A EXPENSES', 'ADVERTISEMENT - MANAGEMENT FEES', 'PRINTING & STATIONERY', 'RENTAL', 'STAFF COSTS', 'Total G&A expenses', 'G&A PROFIT / (LOSS)',
    ]);
  });

  test('G&A: what it booked, the HQ teams on rows of their own, its share from the selling department; the rate saved', async () => {
    draw('&dbasis=performance&dv=ga');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(rowText(table, 'Finance team · salary, EPF, SOCSO, EIS, allowance')).toContain('1,620.00');
    expect(rowText(table, 'G&A — 5% of sales excluding service')).toContain('2,150.00');
    expect(rowText(table, 'G&A PROFIT / (LOSS)')).toContain('(5,835.00)');
    expect(within(screen.getByRole('table', { name: 'HQ payroll lines counted' })).getByText("FINANCE - SALARY - OCT'26")).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.change(screen.getByLabelText('G&A share percent'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putOf('/acc-events/departments/rate')).toContainEqual({ dept: 'ga', pct: 10 }));
  });

  test("G&A: a team's figure reads its lines", async () => {
    draw('&dbasis=performance&dv=ga');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    fireEvent.click(within(rowOf(table, 'Finance team · salary, EPF, SOCSO, EIS, allowance')).getByRole('button', { name: '1,620.00' }));
    const panel = await screen.findByRole('region', { name: 'Lines of Finance team · salary, EPF, SOCSO, EIS, allowance' });
    expect(await within(panel).findByText("FINANCE - SALARY - OCT'26")).toBeTruthy();
    expect(within(panel).getByText('1,620.00')).toBeTruthy();
    expect(linesAsked().at(-1)).toEqual({ view: 'ga', dbasis: 'performance', ...MONTHS, block: 'expenses', keys: 'team:FINANCE' });
  });

  test('by month: a Total, then one column per month, the newest leftmost', async () => {
    draw('&dbasis=performance&dv=ga&dm=months');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    const names = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(names[1]).toMatch(/^Total/);
    expect(names.slice(2)).toEqual([expect.stringMatching(/^Oct 2026/), expect.stringMatching(/^Sep 2026/)]);
  });

  test('a column order this browser saved before the months turned newest-first is not applied', async () => {
    window.localStorage.setItem('fin-grid-v1:department-pnl-dept|months|1', JSON.stringify({ w: {}, order: ['2026-09', 'T', '2026-10'], hidden: [], freeze: 0 }));
    draw('&dbasis=performance&dv=ga&dm=months');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(heads(table).slice(1)).toEqual([expect.stringMatching(/^Total/), expect.stringMatching(/^Oct 2026/), expect.stringMatching(/^Sep 2026/)]);
  });

  test('the Show switch keeps its place in the URL from one department to another', async () => {
    draw('&dbasis=performance&dv=operation&dm=months');
    await screen.findByRole('table', { name: 'Department P&L, Operation' });
    fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name: 'Logistics' }));
    await screen.findByRole('table', { name: 'Department P&L, Logistics' });
    expect(within(screen.getByRole('group', { name: 'Whole range or by month' })).getByRole('button', { name: 'By month' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('owner 2026-12-07 (「应该是income - 那些expense」): a department the others pay reads the charges first, as income, above its expenses; the selling department keeps them under its expenses', async () => {
    const at = (table: HTMLElement, label: string) => within(table).getAllByRole('row').indexOf(rowOf(table, label));
    const tileOrder = (name: string) => screen.getByRole('group', { name }).textContent;
    for (const [dv, label] of [['operation', 'Operation'], ['logistics', 'Logistics'], ['ga', 'G&A'], ['setupDismantle', 'Setup & dismantle']] as const) {
      const shown = draw(`&dbasis=performance&dv=${dv}`);
      const table = await screen.findByRole('table', { name: `Department P&L, ${label}` });
      expect(at(table, 'CHARGES BETWEEN DEPARTMENTS')).toBeLessThan(at(table, `${label.toUpperCase()} EXPENSES`));
      expect(at(table, 'Total charges between departments')).toBeLessThan(at(table, `${label.toUpperCase()} EXPENSES`));
      const tiles = tileOrder(`${label} totals`);
      expect(tiles.indexOf('Charges between departments')).toBeLessThan(tiles.indexOf(`${label} expenses`));
      shown.unmount();
    }
    draw('&dbasis=performance&dv=operation');
    const operation = await screen.findByRole('table', { name: 'Department P&L, Operation' });
    expect(at(operation, 'Total charges between departments')).toBeLessThan(at(operation, 'OTHER INCOME'));
    expect(rowText(operation, 'OPERATION PROFIT / (LOSS)')).toContain('(6,970.00)');
  });

  test('the selling department pays the charges: they stay under its expenses', async () => {
    const at = (table: HTMLElement, label: string) => within(table).getAllByRole('row').indexOf(rowOf(table, label));
    draw('&dbasis=performance&dv=exhibition');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    expect(at(table, 'EXHIBITION EXPENSES')).toBeLessThan(at(table, 'CHARGES BETWEEN DEPARTMENTS'));
    expect(rowText(table, 'EXHIBITION PROFIT / (LOSS)')).toContain('10,640.00');
    const tiles = screen.getByRole('group', { name: 'Exhibition totals' }).textContent;
    expect(tiles.indexOf('Gross profit')).toBeLessThan(tiles.indexOf('Charges between departments'));
  });
});

describe("an older server's reply, while a deploy finishes", () => {
  const base = fetchMock.getMockImplementation()!;
  afterEach(() => { fetchMock.mockImplementation(base); });

  test('All or a department in the shape of before says the report is being updated', async () => {
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/acc-events/departments/all?')) return { departments: [], totals: {} };
      if (path.startsWith('/acc-events/departments/dept?')) return { ...fixture.ga, between: undefined };
      return base(path, init);
    });
    draw('&dbasis=performance');
    expect(await screen.findByText('The report is being updated — reload the page in a minute.')).toBeTruthy();
    expect(screen.queryByRole('table', { name: ALL })).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name: 'G&A' }));
    await waitFor(() => expect(read('/acc-events/departments/dept?d=ga&dbasis=performance&from=2026-09-01&to=2026-10-31')).toBe(true));
    expect(await screen.findByText('The report is being updated — reload the page in a minute.')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Department P&L, G&A' })).toBeNull();
  });
});

describe('departmentChoices', () => {
  test("All, the company's own departments, Setup & dismantle after Logistics; nothing but All before the plan", () => {
    expect(departmentChoices(undefined).map((c) => c.value)).toEqual(['all']);
    expect(departmentChoices({ ...fixture.plan, showrooms: null } as DepartmentPlan).map((c) => `${c.value}:${c.kind}`))
      .toEqual(['all:all', 'exhibition:dept', 'operation:operation', 'logistics:logistics', 'setupDismantle:setupDismantle', 'ga:ga']);
    expect(departmentChoices({ departments: [{ key: 'showroom', label: 'Showroom', view: 'dept' }, { key: 'ga', label: 'G&A', view: 'ga' }], selling: 'showroom', branches: [], showrooms: null })
      .map((c) => `${c.value}:${c.kind}`)).toEqual(['all:all', 'showroom:dept', 'ga:ga']);
  });
});

describe("Operation's sheet by DO and region", () => {
  test("the owner's sheet by region, a % of DO beside; the fairs said when unread; nothing spread", async () => {
    draw('&dbasis=performance&dv=operation&dop=sheet');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    for (const h of ['Penang', 'KL', 'SBH & SWK', 'Total']) expect(within(table).getAllByText(h).length).toBeGreaterThan(0);
    expect(rowText(table, '7% Income from Delivery Order')).toContain('2,800.007.0%');
    expect(rowText(table, 'Income:- 2990 income')).toContain('700.00');
    expect(rowText(table, 'Warehouse Manpower - Storekeeper')).toContain('300.00');
    expect(rowText(table, 'Rental Warehouse')).toContain('7,200.00');
    expect(rowText(table, 'Recruitment (job ads)')).toContain('60.00');
    expect(rowText(table, 'Net Profit / (Loss) After Logistics & Setup/Dismantle')).toContain('(8,000.00)');
    expect(screen.getByText(/The fairs could not be read/)).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'Warehouse upkeep and insurance spread' })).toBeNull();
  });

  test('by month: a Total over the months, then each month, the newest leftmost', async () => {
    draw('&dbasis=performance&dv=operation&dop=sheet&dm=months');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    expect(heads(table).slice(1)).toEqual([expect.stringMatching(/^Total/), expect.stringMatching(/^Oct 2026/), expect.stringMatching(/^Sep 2026/)]);
  });

  test("a row's figure opens its lines in that column, totalled to the figure; the results open nothing", async () => {
    draw('&dbasis=performance&dv=operation&dop=sheet');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    fireEvent.click(within(rowOf(table, 'Rental Warehouse')).getByRole('button', { name: '5,400.00' }));
    const rental = await screen.findByRole('region', { name: 'Lines of Rental Warehouse' });
    expect(within(rental).getByText(/Sep 2026 – Oct 2026 · KL · 2 lines/)).toBeTruthy();
    expect(within(rental).getAllByText('2,700.00')).toHaveLength(2);
    expect(within(rental).getByText('5,400.00')).toBeTruthy();
    expect(within(rental).getByRole('link', { name: /Open in General ledger/ }).getAttribute('href')).toContain('accounts=900-R005');
    fireEvent.click(within(rental).getByRole('button', { name: 'Close the lines' }));
    expect(screen.queryByRole('region', { name: 'Lines of Rental Warehouse' })).toBeNull();
    fireEvent.click(within(rowOf(table, 'Warehouse Manpower - Operation')).getByRole('button', { name: '1,605.00' }));
    const pay = await screen.findByRole('region', { name: 'Lines of Warehouse Manpower - Operation' });
    expect(within(pay).getByText('DO-value share of the line 900.00')).toBeTruthy();
    expect(within(pay).getByText('1,605.00')).toBeTruthy();
    for (const label of ['Gross Profit / (Loss)', 'Net Profit / (Loss)', 'Net Profit / (Loss) After Logistics & Setup/Dismantle']) {
      expect(within(rowOf(table, label)).queryAllByRole('button')).toHaveLength(0);
    }
    fireEvent.click(within(rowOf(table, '7% Income from Delivery Order')).getAllByRole('button')[0]!);
    const income = await screen.findByRole('region', { name: 'Lines of 7% Income from Delivery Order' });
    expect(within(income).getByText('7% of the DO value 10,000.00')).toBeTruthy();
  });

  test('Total Warehouse Expenses opens every warehouse line, each with its row', async () => {
    draw('&dbasis=performance&dv=operation&dop=sheet');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    fireEvent.click(within(rowOf(table, 'Total Warehouse Expenses')).getByRole('button', { name: '9,390.00' }));
    const lines = await screen.findByRole('region', { name: 'Lines of Total Warehouse Expenses' });
    expect(within(lines).getByRole('columnheader', { name: /Row/ })).toBeTruthy();
    expect(within(lines).getAllByText('Rental Warehouse').length).toBeGreaterThan(0);
    expect(within(lines).getByText('9,390.00')).toBeTruthy();
  });
});

/* Owner 2026-12-29: 「看detail 要可以看到pi或pv reference， 然后可以点那个pi和pv打开看是什么，然后退回也是退回从哪里打开」. */
describe('the document behind a line', () => {
  const link = (panel: HTMLElement, name: string) => within(panel).getByRole('link', { name }).getAttribute('href');
  const SALARY = 'STAFF SALARIES & OVERTIME';
  const salaryLines = async () => {
    draw('&dbasis=performance&dv=operation');
    const table = await screen.findByRole('table', { name: 'Department P&L, Operation' });
    fireEvent.click(within(rowOf(table, SALARY)).getAllByRole('button')[0]!);
    return screen.findByRole('region', { name: `Lines of 900-S100 · ${SALARY}` });
  };

  test("a department's own page: each line under its document, which opens, and its journal's number beside; a line with none says so", async () => {
    const manual = { ...ledger('g28', '2026-10-31', '900-S100', SALARY, 'OCT PAY, BY JOURNAL', 'operation', 93_000), doc: null, document: null };
    const kept = LINES['900-S100']!;
    LINES['900-S100'] = reply([...kept.lines.slice(0, 2), manual]);
    try {
      const panel = await salaryLines();
      expect(await within(panel).findByRole('link', { name: 'API-g7' })).toBeTruthy();
      expect(link(panel, 'API-g7')).toBe('/scm/ap-invoices/bill-g7');
      expect(within(panel).getAllByRole('columnheader').map((h) => h.textContent).slice(0, 3)).toEqual(['Date', 'Document', 'Journal']);
      const cells = (text: string) => within(within(panel).getByText(text).closest('tr')!).getAllByRole('cell').map((td) => td.textContent);
      expect(cells("WAREHOUSE OPERATIONS SALARY - SEPT'26").slice(1, 3)).toEqual(['API-g7', 'JE-g7']);
      expect(cells('OCT PAY, BY JOURNAL').slice(1, 3)).toEqual(['—', 'JE-g28']);
    } finally {
      LINES['900-S100'] = kept;
    }
  });

  test('the Operation sheet: its lines come with numbers alone, so their documents are read as the figure opens; a bill to another debtor opens too', async () => {
    draw('&dbasis=performance&dv=operation&dop=sheet');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    fireEvent.click(within(rowOf(table, 'Rental Warehouse')).getByRole('button', { name: '5,400.00' }));
    const rental = await screen.findByRole('region', { name: 'Lines of Rental Warehouse' });
    expect(within(rental).getByText('JE-15')).toBeTruthy();
    expect(await within(rental).findByRole('link', { name: 'PV-15' })).toBeTruthy();
    expect(link(rental, 'PV-31')).toBe('/scm/payment-vouchers/id-JE-31');
    expect(read('/accounting/gl/refs?je=JE-15%2CJE-31')).toBe(true);
    fireEvent.click(within(rowOf(table, 'Income:- 2990 income')).getAllByRole('button')[0]!);
    const income = await screen.findByRole('region', { name: 'Lines of Income:- 2990 income' });
    expect((await within(income).findByRole('link', { name: 'HC-ODB-2610-001' })).getAttribute('href')).toBe('/scm/ar-invoices/bills/6');
  });

  test('documents that were not read: the lines stay, and say their numbers open nothing', async () => {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/accounting/gl/refs?')) throw new Error('timeout');
      return base(path, init);
    });
    try {
      draw('&dbasis=performance&dv=operation&dop=sheet');
      const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
      fireEvent.click(within(rowOf(table, 'Rental Warehouse')).getByRole('button', { name: '5,400.00' }));
      expect(await screen.findByText(/The documents behind these entries were not read/)).toBeTruthy();
      expect(within(screen.getByRole('region', { name: 'Lines of Rental Warehouse' })).getByText('JE-15')).toBeTruthy();
    } finally {
      fetchMock.mockImplementation(base);
    }
  });

  test('Back from the document: the same figure open on the same page, once', async () => {
    const panel = await salaryLines();
    fireEvent.click(await within(panel).findByRole('link', { name: 'API-g7' }));
    cleanup();
    const back = draw('&dbasis=performance&dv=operation');
    expect(await screen.findByRole('link', { name: 'API-g7' })).toBeTruthy();
    back.unmount();
    draw('&dbasis=performance&dv=operation');
    await screen.findByRole('table', { name: 'Department P&L, Operation' });
    expect(screen.queryByRole('region', { name: /^Lines of/ })).toBeNull();
  });
});

describe("a supplier's rebate the layout places in a group (owner 2026-12-28)", () => {
  const base = fetchMock.getMockImplementation()!;
  afterEach(() => { fetchMock.mockImplementation(base); });
  const cells = { '2026-09': 40_000, '2026-10': 50_000 };
  const [rent, rebate] = [
    { kind: 'account', id: 'acc:599-0000', key: '599-0000', code: '599-0000', label: '599-0000 · ADDITIONAL INCOME', amountSen: 1_000, pct: null, children: [], cells: { '2026-09': 1_000 } },
    { kind: 'account', id: 'rebate:400-R001:sales', key: 'rebate:400-R001:sales', label: 'REBATE CO sales rebate (estimate)', amountSen: 90_000, pct: null, children: [], cells },
  ];
  const NOTE = /Other income adds each supplier rebate estimated from the month's bills/;
  const withOther = (otherIncome: unknown[]) => fetchMock.mockImplementation(async (path: string, init?: RequestInit) => (path.startsWith('/acc-events/departments/dept?d=exhibition&')
    ? { ...fixture.exhibition, tree: { ...fixture.exhibition.tree, otherIncome } } : base(path, init)));

  test('its row under the group, in its total; the note says where it is from; the group opened asks for both', async () => {
    withOther([{ kind: 'category', id: 'cat:reb', label: 'Rebates', amountSen: 91_000, pct: null, children: [rent, rebate], cells: { '2026-09': 41_000, '2026-10': 50_000 } }]);
    draw('&dbasis=performance&dv=exhibition&dpct=0');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    expect([rowText(table, 'REBATE CO sales rebate (estimate)'), rowText(table, 'Total Rebates')]).toEqual(['REBATE CO sales rebate (estimate)900.00', 'Total Rebates910.00']);
    expect(screen.getByText(NOTE)).toBeTruthy();
    fireEvent.click(within(rowOf(table, 'Total Rebates')).getByRole('button', { name: '910.00' }));
    await screen.findByRole('region', { name: 'Lines of Rebates' });
    expect(linesAsked().at(-1)).toMatchObject({ block: 'otherIncome', d: 'exhibition', keys: '599-0000,rebate:400-R001:sales' });
  });

  test('a group with no rebate in it: no such note', async () => {
    withOther([{ kind: 'category', id: 'cat:reb', label: 'Rebates', amountSen: 1_000, pct: null, children: [rent], cells: { '2026-09': 1_000 } }]);
    draw('&dbasis=performance&dv=exhibition');
    await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe('a figure holding an estimate (owner 2026-12-02: 如果没有amount的话可以自动拿上个月的amount吗？像hookka这样)', () => {
  const base = fetchMock.getMockImplementation()!;
  const OCT = (sen: string) => `Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Oct 2026: ${sen}, Sep 2026's amount).`;
  const RELEASED_OCT = 'Includes an estimate, not posted: the monthly commission release still to post, worked out from sales so far, orders of Oct 2026 at their Event Commission amounts while no commission bill is keyed for them (Oct 2026: 4,500.00).';
  const BOOTH_OCT = { '900-B003': { '2026-10': 450_000 } };
  const BOOTH_LINES = reply([{
    id: 'est:2026-10:900-B003:', month: '2026-10', day: null, accountCode: '900-B003', accountName: 'BOOTH SET UP', doc: null, document: null, ref: null, text: null,
    dept: 'exhibition', team: null, sen: 450_000, source: 'estimate',
  }]);
  const REPLIES: Array<[string, unknown]> = [
    ['/acc-events/departments/dept?d=exhibition&', { ...fixture.exhibition, estimated: BOOTH_OCT }],
    ['/acc-events/departments/dept?d=ga&', { ...fixture.ga, estimated: { 'team:FINANCE': { '2026-10': 82_000 } } }],
    ['/acc-events/departments/all?dbasis=performance&', { ...fixture.all, estimated: { exhibition: BOOTH_OCT, total: BOOTH_OCT } }],
    ['/acc-events/departments/operation?', {
      ...fixture.sheet,
      lines: fixture.sheet.lines.map((l) => (l.id === 'gl:g31' ? { ...l, id: 'est:rental:2026-10:900-R005', src: 'estimate', day: null, ref: null, text: null } : l)),
    }],
  ];
  beforeEach(() => {
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/acc-events/departments/lines?') && path.includes('keys=900-B003')) return BOOTH_LINES;
      const hit = REPLIES.find(([k]) => path.startsWith(k));
      return hit ? hit[1] : base(path, init);
    });
  });
  afterEach(() => { fetchMock.mockImplementation(base); });
  const shaded = (row: HTMLElement) => within(row).getAllByRole('cell').filter((td) => td.hasAttribute('data-estimate'));

  test("a department's own page: the figure's month and its Total shaded, said on hover and in the note; its lines say what the estimate is", async () => {
    draw('&dbasis=performance&dv=exhibition&dm=months');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    const booth = shaded(rowOf(table, 'BOOTH SET UP'));
    expect(booth.map((td) => td.getAttribute('data-col'))).toEqual(['T', '2026-10']);
    expect(booth.map((td) => td.getAttribute('title'))).toEqual([OCT('4,500.00'), OCT('4,500.00')]);
    expect(booth[0]!.className).toMatch(/estimate/);
    expect(shaded(rowOf(table, 'STAFF SALARIES & OVERTIME'))).toEqual([]);
    expect(screen.getByText(/Shaded figures are estimates/)).toBeTruthy();
    fireEvent.click(within(booth[1]!).getByRole('button', { name: '4,500.00' }));
    const panel = await screen.findByRole('region', { name: 'Lines of 900-B003 · BOOTH SET UP' });
    expect(await within(panel).findByText("Estimate, not posted: nothing recorded for Oct 2026 yet, so Sep 2026's figure stands")).toBeTruthy();
    expect(within(panel).queryByRole('link', { name: /Open in General ledger/ })).toBeNull();
  });

  test("G&A by month: the Finance team's October shaded, not its September", async () => {
    draw('&dbasis=performance&dv=ga&dm=months');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(shaded(rowOf(table, 'Finance team · salary, EPF, SOCSO, EIS, allowance')).map((td) => td.getAttribute('data-col'))).toEqual(['T', '2026-10']);
    expect(shaded(rowOf(table, 'DIRECTOR REMUNERATION'))).toEqual([]);
  });

  test("All: an account's Total holding an estimate shaded; a total line is not", async () => {
    draw('&dbasis=performance');
    const table = await screen.findByRole('table', { name: ALL });
    const cells = within(rowOf(table, 'BOOTH SET UP')).getAllByRole('cell');
    expect(cells.flatMap((td, i) => (td.hasAttribute('data-estimate') ? [[i, td.getAttribute('title')]] : []))).toEqual([[0, OCT('4,500.00')]]);
    expect(shaded(rowOf(table, 'Total expenses'))).toEqual([]);
    expect(screen.getByText(/Shaded figures are estimates/)).toBeTruthy();
  });

  test("Operation's sheet: the region and the Total holding the estimate's line shaded; its line says so", async () => {
    draw('&dbasis=performance&dv=operation&dop=sheet');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    const cells = shaded(rowOf(table, 'Rental Warehouse'));
    expect(cells.map((td) => td.getAttribute('data-col'))).toEqual(['KL', 'T']);
    expect(cells[0]!.getAttribute('title')).toBe(OCT('2,700.00'));
    fireEvent.click(within(cells[0]!).getByRole('button'));
    const panel = await screen.findByRole('region', { name: 'Lines of Rental Warehouse' });
    expect(within(panel).getByText("Estimate, not posted: nothing recorded for Oct 2026 yet, so Sep 2026's figure stands")).toBeTruthy();
  });

  test('owner 2026-12-07 (只显示估算): the account the commission release estimates says how, on hover and on its line', async () => {
    const release = { code: '900-B003', standIn: ['2026-10'] };
    const before = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/acc-events/departments/lines?') && path.includes('keys=900-B003')) return { ...BOOTH_LINES, releaseEstimate: release };
      if (path.startsWith('/acc-events/departments/dept?d=exhibition&')) return { ...fixture.exhibition, estimated: BOOTH_OCT, releaseEstimate: release };
      return before(path, init);
    });
    draw('&dbasis=performance&dv=exhibition&dm=months');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    const booth = shaded(rowOf(table, 'BOOTH SET UP'));
    expect(booth.map((td) => td.getAttribute('title'))).toEqual([RELEASED_OCT, RELEASED_OCT]);
    fireEvent.click(within(booth[1]!).getByRole('button', { name: '4,500.00' }));
    const panel = await screen.findByRole('region', { name: 'Lines of 900-B003 · BOOTH SET UP' });
    expect(await within(panel).findByText("Estimate, not posted: Oct 2026's commission release still to post, worked out from sales, orders of Oct 2026 at their Event Commission amounts while no commission bill is keyed for them")).toBeTruthy();
  });

  test("owner 2026-12-08 (commission还是空的): on orders, a month with no commission bill keyed yet at its orders' Event Commission — on hover, on All, on its line", async () => {
    const standIn = { code: '900-B003', months: ['2026-10'] };
    const STOOD_IN = "Includes an estimate, not posted: no commission bill is keyed for Oct 2026 yet, so the orders' Event Commission amounts stand in (Oct 2026: 4,500.00).";
    const LINE = "Estimate, not posted: no commission bill is keyed for Oct 2026 yet, so its orders' Event Commission amounts stand in";
    const before = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/acc-events/departments/lines?') && path.includes('keys=900-B003')) {
        return { ...reply([{ id: 'standin:2026-10', month: '2026-10', day: null, accountCode: '900-B003', accountName: 'BOOTH SET UP', doc: null, document: null, ref: null, text: LINE, dept: 'exhibition', team: null, sen: 450_000, source: 'stand_in' }]), releaseEstimate: null };
      }
      if (path.startsWith('/acc-events/departments/dept?d=exhibition&')) return { ...fixture.exhibition, estimated: BOOTH_OCT, commissionBills: true, commissionStandIn: standIn };
      if (path.startsWith('/acc-events/departments/all?dbasis=performance&')) return { ...fixture.all, estimated: { exhibition: BOOTH_OCT, total: BOOTH_OCT }, commissionBills: true, commissionStandIn: standIn };
      return before(path, init);
    });
    try {
      const shown = draw('&dbasis=performance&dv=exhibition&dm=months');
      const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
      const booth = shaded(rowOf(table, 'BOOTH SET UP'));
      expect(booth.map((td) => td.getAttribute('title'))).toEqual([STOOD_IN, STOOD_IN]);
      expect(screen.getByText(/by journal date, its commission at the month's commission bills \(.*an estimate\) and merchandise at its rate in place of the terminal charges\./)).toBeTruthy();
      fireEvent.click(within(booth[1]!).getByRole('button', { name: '4,500.00' }));
      const panel = await screen.findByRole('region', { name: 'Lines of 900-B003 · BOOTH SET UP' });
      expect(await within(panel).findByText(LINE)).toBeTruthy();
      expect(within(panel).getByText("Oct 2026's orders at their Event Commission amounts, in place of the commission bill not keyed yet")).toBeTruthy();
      shown.unmount();
      draw('&dbasis=performance');
      const all = await screen.findByRole('table', { name: ALL });
      expect(shaded(rowOf(all, 'BOOTH SET UP')).map((td) => td.getAttribute('title'))).toEqual([STOOD_IN]);
      expect(screen.getByText(/by product group, its commission at the month's commission bills .* and merchandise at its rate in place of the terminal charges; every other figure as booked, nothing spread\./)).toBeTruthy();
    } finally {
      fetchMock.mockImplementation(before);
    }
  });

  test("owner 2026-12-16 (booth set up 可能要拿project overview的): on orders, each fair's Setup in the month it starts — in the note, on hover, on All, line by line", async () => {
    const FAIR_EST = "Includes an estimate, not posted: a fair with no setup cost recorded yet counts at its typed Forecast, else at the last same fair's amount (Oct 2026: 4,500.00).";
    const NOTE = "its booth setup at Project Overview's Setup, each fair in the month it starts (one with no cost recorded yet at its typed Forecast, else at the last same fair's amount, an estimate)";
    const fair = (id: number, day: string, text: string, sen: number, source: string): Entry =>
      ({ id: `fair:${id}`, month: day.slice(0, 7), day, accountCode: '900-B003', accountName: 'BOOTH SET UP', doc: null, document: null, ref: null, text, dept: 'exhibition', team: null, sen, source });
    const before = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.startsWith('/acc-events/departments/lines?') && path.includes('keys=900-B003')) {
        return { ...reply([
          fair(1, '2026-10-02', 'FAIR ONE', 100_000, 'fair'), fair(2, '2026-10-09', 'FAIR TWO', 200_000, 'fair_forecast'), fair(3, '2026-10-16', 'FAIR THREE', 130_000, 'fair_last_event'),
          ledger('g99', '2026-10-20', '900-B003', 'BOOTH SET UP', 'SIGNBOARD, NO FAIR', 'exhibition', 20_000),
        ]), releaseEstimate: null };
      }
      if (path.startsWith('/acc-events/departments/dept?d=exhibition&')) return { ...fixture.exhibition, estimated: BOOTH_OCT, boothSetup: { code: '900-B003' } };
      if (path.startsWith('/acc-events/departments/all?dbasis=performance&')) return { ...fixture.all, estimated: { exhibition: BOOTH_OCT, total: BOOTH_OCT }, boothSetup: { code: '900-B003' } };
      return before(path, init);
    });
    try {
      const shown = draw('&dbasis=performance&dv=exhibition&dm=months');
      const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
      const booth = shaded(rowOf(table, 'BOOTH SET UP'));
      expect(booth.map((td) => td.getAttribute('title'))).toEqual([FAIR_EST, FAIR_EST]);
      const note = screen.getByText(/Shaded figures are estimates/).textContent!;
      expect(note).toContain(`merchandise at its rate in place of the terminal charges and ${NOTE}.`);
      expect(note).toContain('Nothing is spread: every other amount counts in the month it is booked');
      fireEvent.click(within(booth[1]!).getByRole('button', { name: '4,500.00' }));
      const panel = await screen.findByRole('region', { name: 'Lines of 900-B003 · BOOTH SET UP' });
      const said = async (text: string) => (await within(panel).findByText(text)).closest('tr')!.textContent;
      expect(await said('FAIR ONE')).toContain("Project Overview's Setup, in the month the fair starts");
      expect(await said('FAIR TWO')).toContain('Estimate: its typed Forecast, no setup cost recorded yet');
      expect(await said('FAIR THREE')).toContain("Estimate: the last same fair's amount, no setup cost recorded yet");
      expect(await said('SIGNBOARD, NO FAIR')).not.toContain('Setup');
      shown.unmount();
      draw('&dbasis=performance');
      const all = await screen.findByRole('table', { name: ALL });
      expect(shaded(rowOf(all, 'BOOTH SET UP')).map((td) => td.getAttribute('title'))).toEqual([FAIR_EST]);
      expect(screen.getByText(/every other figure as booked, nothing spread\./).textContent).toContain(NOTE);
    } finally {
      fetchMock.mockImplementation(before);
    }
  });

  const inColumns = (of: Record<string, Record<string, number>>) => (column: string) => of[column] ?? {};
  const NOV_DEC = { '2026-11': 2_000, '2026-12': 3_000 };

  test('owner 2026-12-08: a Total over two months standing in names both', () => {
    expect(standInCells(['T', '2026-12'], inColumns({ T: NOV_DEC, '2026-12': { '2026-12': 3_000 } }))).toEqual({
      T: "Includes an estimate, not posted: no commission bill is keyed for Nov 2026 and Dec 2026 yet, so the orders' Event Commission amounts stand in (Nov 2026: 20.00; Dec 2026: 30.00).",
      '2026-12': "Includes an estimate, not posted: no commission bill is keyed for Dec 2026 yet, so the orders' Event Commission amounts stand in (Dec 2026: 30.00).",
    });
    expect(standInCells(['T'], inColumns({ T: { '2026-11': 0 } }))).toBeUndefined();
  });

  test('a Total over two estimated months names each', () => {
    expect(estimateCells(['T', '2026-11', '2026-10'], inColumns({ T: { '2026-10': 0, ...NOV_DEC }, '2026-11': { '2026-11': 2_000 }, '2026-10': { '2026-10': 0 } }), null)).toEqual({
      T: "Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Nov 2026: 20.00, Oct 2026's amount; Dec 2026: 30.00, Nov 2026's amount).",
      '2026-11': "Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Nov 2026: 20.00, Oct 2026's amount).",
    });
    expect(estimateCells(['T'], inColumns({}), null)).toBeUndefined();
  });

  test('owner 2026-12-07 (只显示估算): the commission release names the months standing in up to each column', () => {
    expect(estimateCells(['T', '2026-11'], inColumns({ T: NOV_DEC, '2026-11': { '2026-11': 2_000 } }), ['2026-11', '2026-12'])).toEqual({
      T: 'Includes an estimate, not posted: the monthly commission release still to post, worked out from sales so far, orders of Nov 2026 and Dec 2026 at their Event Commission amounts while no commission bill is keyed for them (Nov 2026: 20.00; Dec 2026: 30.00).',
      '2026-11': 'Includes an estimate, not posted: the monthly commission release still to post, worked out from sales so far, orders of Nov 2026 at their Event Commission amounts while no commission bill is keyed for them (Nov 2026: 20.00).',
    });
    expect(releaseText([{ ym: '2026-12', sen: 3_000 }], [])).toBe('Includes an estimate, not posted: the monthly commission release still to post, worked out from sales so far (Dec 2026: 30.00).');
  });
});
