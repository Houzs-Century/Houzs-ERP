/* The Department P&L tab (owner 2026-11-19: an Operation report = his "Operation
   PNL - Auto" sheet, a G&A report, and 「我要可以看全部的，也要可以看单独部门的」;
   2026-11-25: Actual or Performance, the selling department paying the others;
   owner 2026-12-03: 「我希望overall actual 和department （all department）actual 应该一样」,
   「就是每个account的 detail」, nothing spread). The replies are made up in the
   handlers' own shapes over a two-month world (DepartmentPnl.fixture.json; the server
   half is backend/tests/departmentPnl.test.ts). Pinned:
     • All: the Overall P&L's accounts on its tree, a column per department, then the
       Total (in Actual, the Overall P&L); the charges between departments rows of their
       own, - in the department paying, + in the one paid, 0.00 in the Total; the levels
       and the Codes switch; the % of the company's sales beside;
     • a figure opens the lines behind it under its line (owner 2026-11-20: 「我希望这里点开
       也能看」): a department's figure its lines, the Total's (Actual only) every
       department's, a charge its months at the rate; on orders the selling department's
       sales and cost, and the Total, open no lines;
     • a department's own P&L: its part of the books (Performance: its orders' sales and
       cost by product group), the charges between departments, its profit — the profit
       of its column on All; the rates Finance sets here; G&A's HQ teams; Operation's
       sheet by DO and region beside, nothing spread;
     • the department switch lives in the URL;
     • a figure holding an estimate (owner 2026-12-02: 像hookka这样) is shaded and says so on
       hover, on every view, and its lines say what the estimate is. */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import fixture from './DepartmentPnl.fixture.json';

const { fetchMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(async (_path: string, _init?: RequestInit): Promise<unknown> => ({ ok: true })),
}));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({
  authedFetch: (path: string, init?: RequestInit) => fetchMock(path, init),
}));

import { DepartmentPnlTab, departmentChoices } from './DepartmentPnl';
import type { DepartmentPlan } from '../../vendor/scm/lib/department-queries';
import { estimateCells } from './reports/pnlEstimates';

type Entry = { id: string; month: string; day: string | null; accountCode: string; accountName: string; ref: string | null; text: string | null; dept: string; team: string | null; sen: number; source: string };
const reply = (lines: Entry[]) => ({ lines, totalSen: lines.reduce((t, l) => t + l.sen, 0) });
const ledger = (id: string, day: string, accountCode: string, accountName: string, text: string, dept: string, sen: number, team: string | null = null): Entry =>
  ({ id, month: day.slice(0, 7), day, accountCode, accountName, ref: `JE-${id}`, text, dept, team, sen, source: 'ledger' });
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
    id: `rate:${month}:900-T009`, month, day: null, accountCode: '900-T009', accountName: 'TERMINAL INTEREST CHARGES', ref: null, text: null,
    dept: 'exhibition', team: null, sen: [50_000, 36_000][i]!, source: 'rate',
  }))),
};
fetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
  if (init?.method === 'PUT') return { ok: true };
  if (path === '/acc-events/departments/plan') return fixture.plan;
  if (path.startsWith('/acc-events/departments/lines?')) return LINES[new URLSearchParams(path.split('?')[1]).get('keys') ?? ''] ?? reply([]);
  if (path.startsWith('/acc-events/departments/all?dbasis=actual&')) return fixture.allActual;
  if (path.startsWith('/acc-events/departments/all?dbasis=performance&')) return fixture.all;
  if (path.startsWith('/acc-events/departments/operation?')) return fixture.sheet;
  const dept = /^\/acc-events\/departments\/dept\?d=(\w+)&/.exec(path)?.[1];
  if (dept) return (fixture as Record<string, unknown>)[dept];
  throw new Error(`unexpected ${path}`);
});
beforeEach(() => {
  fetchMock.mockClear();
  window.localStorage.clear();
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
  test("Actual: every account of the Overall P&L on its tree, a column per department, the Total the Overall P&L; each charge a row of its own, 0.00 in the Total", async () => {
    draw('&dbasis=actual&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    expect(heads(table)).toEqual([
      'Account', 'Exhibitionsales invoices, as booked', 'Operationwarehouse', 'Logisticsdelivery', 'Setup & dismantlefair transport',
      'G&Aadmin, IT, legal, HQ', 'No department yetgive each a Department', 'Totalthe Overall P&L',
    ]);
    expect(figures(table, 'BOOTH SET UP')).toEqual(['8,500.00', '', '', '', '', '', '8,500.00']);
    expect(figures(table, 'STAFF SALARIES & OVERTIME')).toEqual(['410.00', '2,130.00', '1,010.00', '', '1,620.00', '', '5,170.00']);
    expect(figures(table, 'Total STAFF COSTS')).toEqual(['410.00', '2,130.00', '1,010.00', '', '5,720.00', '', '9,270.00']);
    expect(figures(table, 'Total expenses')).toEqual(['9,045.00', '9,390.00', '2,510.00', '620.00', '7,995.00', '200.00', '29,760.00']);
    expect(figures(table, 'G&A — 5% of sales excluding service')).toEqual(['(4,700.00)', '', '', '', '4,700.00', '', '0.00']);
    expect(figures(table, 'Logistics — 3% of sales excluding service, from Operation')).toEqual(['', '(2,820.00)', '2,820.00', '', '', '', '0.00']);
    expect(figures(table, 'Total charges between departments')).toEqual(['(12,220.00)', '3,760.00', '2,820.00', '940.00', '4,700.00', '', '0.00']);
    expect(figures(table, 'NET PROFIT')).toEqual(['72,735.00', '(4,930.00)', '710.00', '320.00', '(3,285.00)', '(200.00)', '65,350.00']);
    expect(within(table).queryByText('PROFIT BEFORE TAX')).toBeNull();
    expect(screen.getByText(/Closing stock is what the shelves hold now/)).toBeTruthy();
    expect(screen.getByText(/No department yet: 900-U014 · UPKEEP OF LORI - VRH 9058 \(200\.00\)/)).toBeTruthy();
    const tiles = screen.getByRole('group', { name: 'Department totals' });
    expect(within(tiles).getByText('Total · the Overall P&L')).toBeTruthy();
    expect(within(tiles).getByText('65,350')).toBeTruthy();
    expect(read('/acc-events/departments/all?dbasis=actual&from=2026-09-01&to=2026-10-31')).toBe(true);
  });

  test("each % beside is of the company's sales", async () => {
    draw('&dbasis=actual');
    const table = await screen.findByRole('table', { name: ALL });
    expect(heads(table).at(-1)).toBe('Totalthe Overall P&L%');
    expect(figures(table, 'BOOTH SET UP')).toEqual(['8,500.009.0%', '', '', '', '', '', '8,500.009.0%']);
  });

  test("Actual: a department's figure opens its lines; the Total's every department's; a total its accounts'", async () => {
    draw('&dbasis=actual&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    fireEvent.click(within(table).getByRole('button', { name: '900-S100 · STAFF SALARIES & OVERTIME · Operation' }));
    const panel = await screen.findByRole('region', { name: 'Lines of 900-S100 · STAFF SALARIES & OVERTIME' });
    expect(await within(panel).findByText("WAREHOUSE OPERATIONS SALARY - SEPT'26")).toBeTruthy();
    expect(within(panel).getByText(/Operation · Sep 2026 – Oct 2026 · 3 lines/)).toBeTruthy();
    expect(within(panel).getByText('2,130.00')).toBeTruthy();
    expect(linesAsked().at(-1)).toEqual({ view: 'all', dbasis: 'actual', ...MONTHS, block: 'expenses', d: 'operation', keys: '900-S100' });
    fireEvent.click(within(table).getByRole('button', { name: '900-S100 · STAFF SALARIES & OVERTIME · Total' }));
    await waitFor(() => expect(linesAsked().at(-1)).toEqual({ view: 'all', dbasis: 'actual', ...MONTHS, block: 'expenses', d: 'all', keys: '900-S100' }));
    fireEvent.click(within(table).getByRole('button', { name: 'Total STAFF COSTS · G&A' }));
    await waitFor(() => expect(linesAsked().at(-1)).toMatchObject({ d: 'ga', block: 'expenses', keys: '900-D100,900-S100' }));
    fireEvent.click(within(table).getByRole('button', { name: 'Total income · Exhibition' }));
    await waitFor(() => expect(linesAsked().at(-1)).toMatchObject({ d: 'exhibition', block: 'tradingIncome', keys: '501-0000,503-0000' }));
  });

  test("Performance: the selling department on its orders — those figures and the Total open no lines; a booked figure opens on the orders' basis", async () => {
    draw('&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    expect(heads(table)[1]).toBe('Exhibitionsales orders by SO date');
    expect(heads(table).at(-1)).toBe('Totaldepartments added up');
    const bedframe = within(table).getAllByText('Bedframe').map((el) => el.closest('tr')!);
    expect(bedframe.map((tr) => within(tr).getAllByRole('cell').map((td) => td.textContent))).toEqual([
      ['25,000.00', '', '', '', '', '', '25,000.00'],
      ['10,000.00', '', '', '', '', '', '10,000.00'],
    ]);
    for (const tr of bedframe) expect(within(tr).getAllByRole('cell').filter((td) => within(td).queryByRole('button'))).toEqual([]);
    expect(figures(table, 'Merchandise — 2% of sales excluding service, in place of 900-T009 TERMINAL INTEREST CHARGES (RM 135.00 booked)'))
      .toEqual(['860.00', '', '', '', '', '', '860.00']);
    expect(figures(table, 'NET PROFIT')).toEqual(['10,640.00', '(6,970.00)', '(820.00)', '(190.00)', '(5,835.00)', '(200.00)', '(3,375.00)']);
    expect(screen.queryByText(/Closing stock is what the shelves hold now/)).toBeNull();
    fireEvent.click(within(table).getAllByRole('button', { name: 'Lines of Bedframe' })[0]!);
    expect(await screen.findByText(/These are the sales orders’ own figures, by product group/)).toBeTruthy();
    const room = rowOf(table, 'SHOW ROOM (KELANA JAYA)');
    expect(within(within(room).getAllByRole('cell')[6]!).queryByRole('button')).toBeNull();
    fireEvent.click(within(room).getByRole('button', { name: '900-R009 · SHOW ROOM (KELANA JAYA) · G&A' }));
    await screen.findByRole('region', { name: 'Lines of 900-R009 · SHOW ROOM (KELANA JAYA)' });
    expect(linesAsked().at(-1)).toEqual({ view: 'all', dbasis: 'performance', ...MONTHS, block: 'expenses', d: 'ga', keys: '900-R009' });
    fireEvent.click(within(room).getByRole('button', { name: 'Lines of 900-R009 · SHOW ROOM (KELANA JAYA)' }));
    expect(await screen.findByText(/On orders the Total adds the departments up/)).toBeTruthy();
    expect(linesAsked()).toHaveLength(1);
  });

  test('a charge opens its months at the rate in the column paying or paid; its Total opens nothing', async () => {
    draw('&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    const label = 'G&A — 5% of sales excluding service';
    const row = rowOf(table, label);
    expect(within(within(row).getAllByRole('cell')[6]!).queryByRole('button')).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: `${label} · Exhibition` }));
    const panel = await screen.findByRole('region', { name: `Lines of ${label}` });
    expect(within(panel).getByText(/Exhibition · Sep 2026 – Oct 2026 · 2 lines/)).toBeTruthy();
    expect(within(panel).getByText("5% of the month's sales excluding service, 25,000.00")).toBeTruthy();
    expect(within(panel).getByText("5% of the month's sales excluding service, 18,000.00")).toBeTruthy();
    expect(within(panel).getByText('(1,250.00)')).toBeTruthy();
    expect(within(panel).getByText('(2,150.00)')).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: `Lines of ${label}` }));
    expect(await screen.findByText(/Exhibition to G&A · Sep 2026 – Oct 2026 · 2 lines/)).toBeTruthy();
    expect(linesAsked()).toEqual([]);
  });

  test("the levels fold the categories; Codes puts each account's code before its name", async () => {
    draw('&dbasis=actual&dpct=0');
    const table = await screen.findByRole('table', { name: ALL });
    expect(within(table).queryByText('900-B003')).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Codes' }));
    expect(within(table).getByText('900-B003')).toBeTruthy();
    const levels = screen.getByRole('group', { name: 'Levels' });
    expect(within(levels).getAllByRole('button').map((b) => b.textContent)).toEqual(['L1', 'L2', 'All']);
    fireEvent.click(within(levels).getByRole('button', { name: 'L1' }));
    await waitFor(() => expect(within(table).queryByText('WAREHOUSE - (PENANG)')).toBeNull());
    expect(within(table).queryByText('Total RENTAL')).toBeNull();
    expect(figures(table, 'RENTAL')).toEqual(['', '7,200.00', '', '', '2,200.00', '', '9,400.00']);
  });

  test('the switch offers every department of the company, Setup & dismantle after Logistics, and lives in the URL', async () => {
    draw();
    await screen.findByRole('table', { name: ALL });
    expect(read('/acc-events/departments/all?dbasis=performance&from=2026-09-01&to=2026-10-31')).toBe(true);
    const group = screen.getByRole('group', { name: 'Department' });
    await waitFor(() => expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['All departments', 'Exhibition', 'Operation', 'Logistics', 'Setup & dismantle', 'G&A']));
    fireEvent.click(within(group).getByRole('button', { name: 'Operation' }));
    expect(await screen.findByRole('table', { name: 'Department P&L, Operation' })).toBeTruthy();
    expect(read('/acc-events/departments/dept?d=operation&dbasis=performance&from=2026-09-01&to=2026-10-31')).toBe(true);
  });
});

describe("a department's own P&L", () => {
  test("Exhibition on its orders: the product groups' sales and cost, what it booked, the charges it pays; the profit of its column on All", async () => {
    draw('&dv=exhibition');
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
    expect(within(rowOf(table, 'Bedframe')).queryAllByRole('button')).toHaveLength(0);
    expect(within(rowOf(table, 'Total sales')).queryAllByRole('button')).toHaveLength(0);
  });

  test("Exhibition: a charge opens its months at the rate; merchandise's rate is Finance's to set", async () => {
    draw('&dv=exhibition');
    const table = await screen.findByRole('table', { name: 'Department P&L, Exhibition' });
    fireEvent.click(within(rowOf(table, 'G&A — 5% of sales excluding service')).getByRole('button', { name: '(2,150.00)' }));
    const panel = await screen.findByRole('region', { name: 'Lines of G&A — 5% of sales excluding service' });
    expect(within(panel).getByText("5% of the month's sales excluding service, 25,000.00")).toBeTruthy();
    expect(within(panel).getByText("5% of the month's sales excluding service, 18,000.00")).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Merchandise percent'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putOf('/acc-events/departments/rate')).toContainEqual({ dept: 'merchandise', pct: 2.5 }));
  });

  test("Exhibition: a figure reads the department's lines on the page's basis; merchandise's are at its rate", async () => {
    draw('&dv=exhibition');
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
    draw('&dv=operation');
    const table = await screen.findByRole('table', { name: 'Department P&L, Operation' });
    expect(within(table).queryByText('GROSS PROFIT')).toBeNull();
    expect(rowText(table, 'ADDITIONAL INCOME')).toContain('700.00');
    expect(rowText(table, 'Total Operation expenses')).toContain('9,390.00');
    expect(rowText(table, 'Operation — 7% of sales excluding service')).toContain('3,010.00');
    expect(rowText(table, 'Logistics — 3% of sales excluding service, from Operation')).toContain('(1,290.00)');
    expect(rowText(table, 'Total charges between departments')).toContain('1,720.00');
    expect(rowText(table, 'OPERATION PROFIT / (LOSS)')).toContain('(6,970.00)');
    expect(screen.getByText(/Operation passes 3% of the sales excluding service on to Logistics/)).toBeTruthy();
    fireEvent.click(within(rowOf(table, 'WAREHOUSE - (BELAKONG)')).getByRole('button', { name: '5,400.00' }));
    await screen.findByRole('region', { name: 'Lines of 900-R005 · WAREHOUSE - (BELAKONG)' });
    expect(linesAsked().at(-1)).toEqual({ view: 'dept', dbasis: 'performance', ...MONTHS, block: 'expenses', d: 'operation', keys: '900-R005' });
  });

  test("Operation: its P&L, or the owner's sheet by DO and region beside", async () => {
    draw('&dv=operation');
    await screen.findByRole('table', { name: 'Department P&L, Operation' });
    fireEvent.click(within(screen.getByRole('group', { name: 'Operation P&L or its sheet' })).getByRole('button', { name: 'Sheet by DO & region' }));
    expect(await screen.findByRole('table', { name: 'Operation sheet, by DO and region' })).toBeTruthy();
    expect(read('/acc-events/departments/operation?from=2026-09-01&to=2026-10-31')).toBe(true);
  });

  test('Logistics: its 3% from Operation less the delivery cost; the fairs said when unread', async () => {
    draw('&dv=logistics');
    const table = await screen.findByRole('table', { name: 'Department P&L, Logistics' });
    expect(rowText(table, 'Logistics — 3% of sales excluding service, from Operation')).toContain('1,290.00');
    expect(rowText(table, 'LOGISTICS PROFIT / (LOSS)')).toContain('(820.00)');
    expect(screen.getByText(/Logistics is paid 3% of the sales excluding service by Operation/)).toBeTruthy();
    expect(screen.getByText(/The fairs could not be read — the fairs are not reachable from here/)).toBeTruthy();
  });

  test('Setup & dismantle: its 1% less the fair transport, whichever department booked it; an account opens its lines', async () => {
    draw('&dv=setupDismantle');
    const table = await screen.findByRole('table', { name: 'Department P&L, Setup & dismantle' });
    expect(rowText(table, 'Setup & dismantle — 1% of sales excluding service')).toContain('430.00');
    expect(rowText(table, 'SETUP & DISMANTLE PROFIT / (LOSS)')).toContain('(190.00)');
    fireEvent.click(within(rowOf(table, 'TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)')).getByRole('button', { name: '620.00' }));
    await screen.findByRole('region', { name: 'Lines of 900-T031 · TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)' });
    expect(linesAsked().at(-1)).toEqual({ view: 'dept', dbasis: 'performance', ...MONTHS, block: 'expenses', d: 'setupDismantle', keys: '900-T031' });
  });

  test('G&A: what it booked, the HQ teams on rows of their own, its share from the selling department; the rate saved', async () => {
    draw('&dv=ga');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(rowText(table, 'Finance team · salary, EPF, SOCSO, EIS, allowance')).toContain('1,620.00');
    expect(rowText(table, 'G&A — 5% of sales excluding service')).toContain('2,150.00');
    expect(rowText(table, 'G&A PROFIT / (LOSS)')).toContain('(5,835.00)');
    expect(within(screen.getByRole('table', { name: 'HQ payroll lines counted' })).getByText("FINANCE - SALARY - OCT'26")).toBeTruthy();
    fireEvent.change(screen.getByLabelText('G&A share percent'), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(putOf('/acc-events/departments/rate')).toContainEqual({ dept: 'ga', pct: 10 }));
  });

  test("G&A: a team's figure reads its lines", async () => {
    draw('&dv=ga');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    fireEvent.click(within(rowOf(table, 'Finance team · salary, EPF, SOCSO, EIS, allowance')).getByRole('button', { name: '1,620.00' }));
    const panel = await screen.findByRole('region', { name: 'Lines of Finance team · salary, EPF, SOCSO, EIS, allowance' });
    expect(await within(panel).findByText("FINANCE - SALARY - OCT'26")).toBeTruthy();
    expect(within(panel).getByText('1,620.00')).toBeTruthy();
    expect(linesAsked().at(-1)).toEqual({ view: 'ga', dbasis: 'performance', ...MONTHS, block: 'expenses', keys: 'team:FINANCE' });
  });

  test('by month: a Total, then one column per month', async () => {
    draw('&dv=ga&dm=months');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    const names = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    expect(names[1]).toMatch(/^Total/);
    expect(names.slice(2)).toEqual([expect.stringMatching(/^Sep 2026/), expect.stringMatching(/^Oct 2026/)]);
  });

  test('the Show switch keeps its place in the URL from one department to another', async () => {
    draw('&dv=operation&dm=months');
    await screen.findByRole('table', { name: 'Department P&L, Operation' });
    fireEvent.click(within(screen.getByRole('group', { name: 'Department' })).getByRole('button', { name: 'Logistics' }));
    await screen.findByRole('table', { name: 'Department P&L, Logistics' });
    expect(within(screen.getByRole('group', { name: 'Whole range or by month' })).getByRole('button', { name: 'By month' }).getAttribute('aria-pressed')).toBe('true');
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
    draw();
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
    expect(departmentChoices(fixture.plan as DepartmentPlan).map((c) => `${c.value}:${c.kind}`))
      .toEqual(['all:all', 'exhibition:dept', 'operation:operation', 'logistics:logistics', 'setupDismantle:setupDismantle', 'ga:ga']);
    expect(departmentChoices({ departments: [{ key: 'showroom', label: 'Showroom', view: 'dept' }, { key: 'ga', label: 'G&A', view: 'ga' }], selling: 'showroom', branches: [] })
      .map((c) => `${c.value}:${c.kind}`)).toEqual(['all:all', 'showroom:dept', 'ga:ga']);
  });
});

describe("Operation's sheet by DO and region", () => {
  test("the owner's sheet by region, a % of DO beside; the fairs said when unread; nothing spread", async () => {
    draw('&dv=operation&dop=sheet');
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

  test("a row's figure opens its lines in that column, totalled to the figure; the results open nothing", async () => {
    draw('&dv=operation&dop=sheet');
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
    draw('&dv=operation&dop=sheet');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    fireEvent.click(within(rowOf(table, 'Total Warehouse Expenses')).getByRole('button', { name: '9,390.00' }));
    const lines = await screen.findByRole('region', { name: 'Lines of Total Warehouse Expenses' });
    expect(within(lines).getByRole('columnheader', { name: /Row/ })).toBeTruthy();
    expect(within(lines).getAllByText('Rental Warehouse').length).toBeGreaterThan(0);
    expect(within(lines).getByText('9,390.00')).toBeTruthy();
  });
});

describe('a figure holding an estimate (owner 2026-12-02: 如果没有amount的话可以自动拿上个月的amount吗？像hookka这样)', () => {
  const base = fetchMock.getMockImplementation()!;
  const OCT = (sen: string) => `Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Oct 2026: ${sen}, Sep 2026's amount).`;
  const BOOTH_OCT = { '900-B003': { '2026-10': 450_000 } };
  const BOOTH_LINES = reply([{
    id: 'est:2026-10:900-B003:', month: '2026-10', day: null, accountCode: '900-B003', accountName: 'BOOTH SET UP', ref: null, text: null,
    dept: 'exhibition', team: null, sen: 450_000, source: 'estimate',
  }]);
  const REPLIES: Array<[string, unknown]> = [
    ['/acc-events/departments/dept?d=exhibition&', { ...fixture.exhibition, estimated: BOOTH_OCT }],
    ['/acc-events/departments/dept?d=ga&', { ...fixture.ga, estimated: { 'team:FINANCE': { '2026-10': 82_000 } } }],
    ['/acc-events/departments/all?dbasis=actual&', { ...fixture.allActual, estimated: { exhibition: BOOTH_OCT, total: BOOTH_OCT } }],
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
    draw('&dv=exhibition&dm=months');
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
    draw('&dv=ga&dm=months');
    const table = await screen.findByRole('table', { name: 'Department P&L, G&A' });
    expect(shaded(rowOf(table, 'Finance team · salary, EPF, SOCSO, EIS, allowance')).map((td) => td.getAttribute('data-col'))).toEqual(['T', '2026-10']);
    expect(shaded(rowOf(table, 'DIRECTOR REMUNERATION'))).toEqual([]);
  });

  test("All: an account's figure holding an estimate shaded in its department's column and in the Total; a total line is not", async () => {
    draw('&dbasis=actual');
    const table = await screen.findByRole('table', { name: ALL });
    const cells = within(rowOf(table, 'BOOTH SET UP')).getAllByRole('cell');
    expect(cells.flatMap((td, i) => (td.hasAttribute('data-estimate') ? [[i, td.getAttribute('title')]] : []))).toEqual([[0, OCT('4,500.00')], [6, OCT('4,500.00')]]);
    expect(shaded(rowOf(table, 'Total expenses'))).toEqual([]);
    expect(screen.getByText(/Shaded figures are estimates/)).toBeTruthy();
  });

  test("Operation's sheet: the region and the Total holding the estimate's line shaded; its line says so", async () => {
    draw('&dv=operation&dop=sheet');
    const table = await screen.findByRole('table', { name: 'Operation sheet, by DO and region' });
    const cells = shaded(rowOf(table, 'Rental Warehouse'));
    expect(cells.map((td) => td.getAttribute('data-col'))).toEqual(['KL', 'T']);
    expect(cells[0]!.getAttribute('title')).toBe(OCT('2,700.00'));
    fireEvent.click(within(cells[0]!).getByRole('button'));
    const panel = await screen.findByRole('region', { name: 'Lines of Rental Warehouse' });
    expect(within(panel).getByText("Estimate, not posted: nothing recorded for Oct 2026 yet, so Sep 2026's figure stands")).toBeTruthy();
  });

  test('a Total over two estimated months names each', () => {
    expect(estimateCells({ '2026-11': 2_000, '2026-12': 3_000 }, ['T', '2026-11', '2026-10'], (k) => (k === 'T' ? ['2026-10', '2026-11', '2026-12'] : [k]))).toEqual({
      T: "Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Nov 2026: 20.00, Oct 2026's amount; Dec 2026: 30.00, Nov 2026's amount).",
      '2026-11': "Includes an estimate, not posted. Nothing recorded yet, so last month's amount is shown (Nov 2026: 20.00, Oct 2026's amount).",
    });
    expect(estimateCells(undefined, ['T'], () => ['2026-11'])).toBeUndefined();
  });
});
