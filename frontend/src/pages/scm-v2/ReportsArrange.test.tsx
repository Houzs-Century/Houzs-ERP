/* The Finance reports' lines and groups dragged by their names on their own pages (owner 2026-12-28: 「我希望houzs的报表特别是
   cash flow， pnl都要能拖」), on a made-up server that keeps each layout and lays every read on it as the real one does
   (vendor/shared/report-laying.ts). Pinned, on the P&L by month, the views side by side, All departments, a department's page,
   the Balance Sheet and the Cash Flow:
     • a line into another group, a whole group beside another: there at once in every column, held and not saved, no figure
       read again, no figure or total changed but the groups' own; saved, all moves in one save, and read again, the table is to
       the letter what the page had drawn itself;
     • the last move undone, or none of them saved, it is exactly what there was; a save refused leaves the rows as moved, says
       why and can be pressed again; what is moved stays from one page of the report to another, and leaving the report asks
       (owner 2026-12-29: 「拖了后，离开前会问要不要保存下来」);
     • on the P&L's pages a line or a group into another block, and a whole block into another as a group (owner 2026-12-29:
       「PNL 大组拖着大组分类可以做了」): both blocks' totals and the gross profit follow in every column, the net profit does not
       change; the block it left can take it back;
     • who may not arrange has no grip, is told nothing of it and the layout is not even read; nor on a phone, nor while
       Layout is open;
     • a report read on a layout saved later than this browser's, by somebody else, is shown on that one, and one put back to
       the chart's own is read again;
     • its rows stand in the layout's order, whichever of its columns has them; where the layout is not read, one that comes to
       nothing in the Total stands where the months alone put it;
     • the Cash Flow: with its forecasts, by debtor / creditor, in Total and its Excel, and a line taking the Settlement /
       Deposit split of the group it goes into; a department's showrooms; the Balance Sheet's forecast months, and its first
       move, when no layout is saved yet, which says what that means.
   Where a row lands is reports/layoutLanding.test.ts; the bar, the mark and the scrolling ForecastArrange.test.tsx. */
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { confirmLeaving, leaveGuardActive, setLeaveGuardAsker, type Unsaved } from '../../lib/leaveGuard';
import {
  eachPnlBlock, laidSum, layOutBlock, layOutCashRows, layOutPnl, pnlTotals, withCharges,
  type CashFlowRow, type Flow, type LaidLine, type LaidNode, type Layout, type LayoutItem, type PnlLaid,
} from '../../vendor/shared/report-laying';
import type { CashFlowForecast } from '../../vendor/scm/lib/cash-flow-forecast-queries';
import { unitMonth, type DepartmentsAll, type DeptMonth } from '../../vendor/scm/lib/department-queries';
import type { ForecastFairsResponse, ForecastResponse } from '../../vendor/scm/lib/forecast-queries';
import { useResetReportLayout, type ReportKey } from '../../vendor/scm/lib/report-layout';
import fixture from './DepartmentPnl.fixture.json';
import showrooms from './DepartmentPnlShowrooms.fixture.json';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
const notify = vi.fn();
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (o: unknown) => notify(o) }));
vi.mock('../../vendor/scm/lib/dashboard-queries', async (importOriginal) => ({
  ...(await importOriginal<object>()), useDashboardChart: () => ({ data: undefined, isLoading: false, isError: false }),
}));
vi.mock('../../lib/activeCompany', async (importOriginal) => ({ ...(await importOriginal<object>()), getActiveCompanyId: () => 1 }));
const auth = { arrange: true };
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: null, can: (p: string) => p !== 'scm.payment_voucher.post' || auth.arrange, pageAccess: () => 'full' }) }));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));
vi.mock('./ReportLayoutEditor', () => ({ ReportLayoutEditor: () => <div role="dialog" aria-label="Layout">editor</div> }));

import { row, rowIds, senOf } from './forecastTable.testutil';
import { bar, doNotSave, drag, draggable, inTheWindow, lift, mouse, nameOf, nothingHeld, pressSave, saveMoves, settled, shape, undoLast } from './reports/dragRows.testutil';
import { DepartmentPnlTab } from './DepartmentPnl';
import { PnlSideBySideTab } from './PnlSideBySide';
import { ReceiptsPaymentsTab } from './ReceiptsPayments';
import { BalanceSheetTab, PnLTab } from './Reports';

const account = (code: string, flow?: Flow): LayoutItem => ({ kind: 'account', code, ...(flow ? { flow } : {}) });
const group = (id: string, children: LayoutItem[], more: object = {}): LayoutItem => ({ kind: 'category', id, label: `Group ${id}`, children, ...more });
const TREES: Record<'pnl' | 'balance_sheet' | 'rp', Layout> = {
  pnl: {
    version: 1,
    blocks: {
      tradingIncome: [account('500-0001')], costOfSales: [account('601-0001')], otherIncome: [account('599-0000')], taxation: [],
      expenses: [
        group('rental', ['900-R001', '900-R004', '900-R005', '900-R009'].map((c) => account(c))), group('staff', [account('900-D100'), account('900-S100')]),
        ...['900-A001', '900-A004', '900-B001', '900-B003', '900-P001', '900-T005', '900-T009', '900-T031'].map((c) => account(c)),
      ],
    },
  },
  balance_sheet: { version: 1, blocks: { assets: [group('bank', [account('310-0010'), account('310-0020')]), group('owed', [account('330-0000')]), account('320-0000'), account('325-0000')], liabilities: [account('400-0000')], equity: [account('100-0000')] } },
  rp: {
    version: 1,
    blocks: {
      accounts: [
        group('in', [group('customers', [account('300-0000', 'in')]), account('590-0000', 'in')], { flow: 'in' }),
        group('out', [
          group('purchases', [account('601-0001', 'out')], { split: { settlement: 1, deposit: 0 } }), group('office', [account('900-A004', 'out'), account('900-S100', 'out')], { split: { settlement: 0, deposit: 1 } }),
          account('900-P001', 'out'), account('900-T005', 'out'),
        ], { flow: 'out' }),
        { kind: 'subtotal', id: 'net', label: 'Net cash' },
        group('funding', [account('350-0000', 'net')], { flow: 'in' }),
      ],
    },
  },
};

type Kept = { tree: Layout; at: string | null };
const server = { layouts: {} as Record<string, Kept>, puts: [] as Array<[string, Layout]>, refuse: null as Error | null, gate: null as Promise<void> | null, unread: false };
let asked: string[];
const on = (report: ReportKey) => {
  const { tree, at } = server.layouts[report]!;
  return { blocks: tree.blocks, stored: at !== null, asOf: at ?? new Date().toISOString() };
};
const save = (report: string, tree: Layout) => { server.layouts[report] = { tree, at: `2026-12-15T04:00:${String(10 + server.puts.length)}.000Z` }; };

const MONTHS = ['2026-09', '2026-10', '2026-11', '2026-12'];
const monthsOf = (from: string, to: string): string[] => MONTHS.filter((m) => m >= from.slice(0, 7) && m <= to.slice(0, 7));
type Books = Record<string, [name: string, september: number, october: number, november: number, december: number]>;
const moved = (books: Books, code: string, from: string, to: string): number => monthsOf(from, to).reduce((sum, m) => sum + Number(books[code]![MONTHS.indexOf(m) + 1]), 0);
const linesOf = (books: Books, codes: string[], from: string, to: string): LaidLine[] =>
  codes.map((code) => ({ code, name: books[code]![0], amountSen: moved(books, code, from, to) })).filter((l) => l.amountSen !== 0);
const total = (lines: LaidLine[]) => lines.reduce((sum, l) => sum + l.amountSen, 0);

const PNL_BOOKS: Books = {
  '500-0001': ['SALES', 900_000, 800_000, 700_000, 600_000], '601-0001': ['PURCHASES', 400_000, 300_000, 350_000, 200_000], '599-0000': ['SUNDRY INCOME', 1_000, 0, 2_000, 0],
  '900-A004': ['ADVERTISEMENT', 6_000, 2_500, 0, 4_000], '900-B003': ['BOOTH SET UP', 0, 85_000, 0, 0], '900-D100': ['DIRECTOR', 41_000, 41_000, 41_000, 41_000], '900-P001': ['PRINTING', 0, 0, 5_000, 0],
  '900-R004': ['WAREHOUSE', 18_000, 18_000, 18_000, 18_000], '900-R009': ['SHOWROOM', 22_000, 0, 0, 22_000], '900-S100': ['SALARY', 51_000, 52_000, 53_000, 0],
  '900-T009': ['TOLL', 0, 700, 0, -700], '900-U014': ['UPKEEP OF LORRY', 0, 2_000, 0, 0],
};
const EXPENSES = Object.keys(PNL_BOOKS).filter((c) => c.startsWith('900-'));
const pnl = (from: string, to: string, expenses = EXPENSES) => {
  const { blocks, stored, asOf } = on('pnl');
  const codes = { tradingIncome: ['500-0001'], costOfSales: ['601-0001'], otherIncome: ['599-0000'], expenses, taxation: [] };
  const by = eachPnlBlock((b) => linesOf(PNL_BOOKS, codes[b], from, to));
  const baseSen = total(by.tradingIncome);
  const laid = layOutPnl(eachPnlBlock((b) => ({ lines: by[b], figures: [] })), blocks, 1, baseSen);
  return { ...by, layout: { stored, asOf, baseSen, ...laid }, totals: pnlTotals((b) => laidSum(laid[b], null)) };
};

const BALANCES: Books = {
  '310-0010': ['BANK ONE', 500, 100, 100, 100], '310-0020': ['BANK TWO', 90, 0, 0, 0], '320-0000': ['CASH', 0, 0, 40, 0], '325-0000': ['DEPOSITS PAID', 8, 0, -8, 0], '330-0000': ['STOCK', 300, 0, 60, 0],
  '340-0000': ['PREPAID', 0, 0, 70, 0], '400-0000': ['CREDITORS', 200, 10, 20, 30], '410-0000': ['ACCRUALS', 0, 5, 5, 5], '100-0000': ['CAPITAL', 600, 0, 0, 0],
};
const balance = (asOf: string) => {
  const kept = on('balance_sheet');
  const block = (b: string, codes: string[]) => linesOf(BALANCES, codes, '2026-09', asOf);
  const by = { assets: block('assets', ['310-0010', '310-0020', '320-0000', '325-0000', '330-0000', '340-0000']), liabilities: block('liabilities', ['400-0000', '410-0000']), equity: block('equity', ['100-0000']) };
  const base = total(by.assets);
  return {
    ...by,
    layout: { stored: kept.stored, asOf: kept.asOf, baseSen: base, ...Object.fromEntries(Object.entries(by).map(([b, l]) => [b, layOutBlock(kept.blocks[b] ?? [], l, 1, base)])) },
    totals: { assetsSen: base, liabilitiesSen: total(by.liabilities), equitySen: total(by.equity), earningsSen: base - total(by.liabilities) - total(by.equity), checkSen: 0 },
  };
};

const IN: Books = { '300-0000': ['ACCOUNT RECEIVABLE', 700, 600, 500, 400], '590-0000': ['OTHER INCOME', 0, 7, 0, 0], '350-0000': ['RELATED COMPANY', 90, 0, 0, 0] };
const OUT: Books = {
  '350-0000': ['RELATED COMPANY', 0, 30, 0, 0], '601-0001': ['PURCHASES', 300, 0, 200, 100], '900-A004': ['ADVERTISEMENT', 6, 5, 0, 4], '900-P001': ['PRINTING', 0, 0, 8, 0],
  '900-S100': ['SALARY', 51, 52, 53, 54], '900-T005': ['TRAVELLING', 0, 3, 0, -3], '900-U014': ['UPKEEP OF LORRY', 0, 2, 0, 0],
};
const cash = (from: string, to: string, party: boolean, refs: boolean, scale = 1) => {
  const { blocks, stored, asOf } = on('rp');
  const rows = (books: Books, names: string[]): CashFlowRow[] => linesOf(books, Object.keys(books), from, to).flatMap((l) => {
    const sen = l.amountSen * scale;
    const row = (key: string, name: string, part: number): CashFlowRow => ({ key, code: l.code, name, cells: { '310-0010': part }, totalSen: part });
    if (l.code !== '300-0000') return [row(l.code, l.name, sen)];
    return names.map((name, i) => ({ ...row(`300-0000:${name}`, name, i === 0 ? sen - 100 : 100), splitTo: i === 0 ? 'settlement' as const : 'deposit' as const }));
  });
  const receipts = rows(IN, party ? ['C1', 'C2'] : ['BAL:CASH', 'DEP:CASH']);
  const payments = rows(OUT, []);
  const sum = (list: CashFlowRow[]) => list.reduce((s, r) => s + r.totalSen, 0);
  const columns = [{ code: '310-0010', name: 'BANK ONE' }];
  const { nodes, inSen, outSen } = layOutCashRows(blocks.accounts!, { columns, receipts, payments }, 1);
  return {
    from, to, byParty: party, columns, opening: { '310-0010': 0 }, receipts, payments, entries: [], card: { takingsSen: 0, transitSen: 0, codes: [] },
    totals: {
      receipts: { '310-0010': sum(receipts) }, payments: { '310-0010': sum(payments) }, closing: { '310-0010': sum(receipts) - sum(payments) },
      openingTotalSen: 0, receiptsTotalSen: sum(receipts), paymentsTotalSen: sum(payments), closingTotalSen: sum(receipts) - sum(payments),
    },
    layout: { stored, asOf, tree: nodes, inSen, outSen },
    ...(refs ? { docTotals: { siSen: 1, siCount: 1, soSen: 1, soCount: 1 } } : {}),
  };
};
const cashForecast = (party: boolean): CashFlowForecast => {
  const month = (m: string, future: boolean, scale: number) => ({ month: m, future, report: cash(`${future ? '2026-09' : m}-01`, `${future ? '2026-09' : m}-28`, party, false, scale) });
  return {
    from: '2026-10', to: '2026-12', currentMonth: '2026-12',
    months: [...['2026-10', '2026-11', '2026-12'].map((m) => month(m, false, 2)), month('2027-01', true, 3)],
    docs: { months: [month('2027-01', true, 4)], asAt: '2026-12-15', undated: [], beyond: { orders: 0, orderSen: 0, bills: 0, billSen: 0 }, flagged: [] },
    current: { month: '2026-12', asAt: '2026-12-15', balanceSen: 0, upcoming: cash('2026-11-01', '2026-11-30', party, false, 5), passed: { orders: 0, sen: 0 } },
    measured: { from: '2026-09-01', to: '2026-11-30' }, receiptMix: [], flagged: [], nonCash: [], rebated: [], tf: null, books: null, collection: null,
  };
};

const leavesOf = (nodes: LaidNode[]): LaidNode[] => nodes.flatMap((n) => (n.kind === 'account' ? [n] : leavesOf(n.children)));
const laidOn = (tree: PnlLaid, without: string[] = []): PnlLaid => layOutPnl(eachPnlBlock((block) => {
  const leaves = leavesOf(tree[block]).filter((n) => !without.includes(n.code ?? ''));
  const coded = leaves.filter((n) => n.code).sort((a, b) => (a.code! < b.code! ? -1 : 1));
  return { lines: coded.map((n): LaidLine => ({ code: n.code!, name: '', label: n.label, key: n.key ?? n.code!, amountSen: n.amountSen, cells: n.cells! })), figures: leaves.filter((n) => !n.code) };
}), on('pnl').blocks, 1, null);
const monthsOn = <M extends DeptMonth>(months: M[], laid: PnlLaid, cell: (m: M) => string): M[] => months.map((m) => {
  const t = pnlTotals((b) => laidSum(laid[b], cell(m)));
  return { ...m, salesSen: t.tradingIncomeSen, costOfSalesSen: t.costOfSalesSen, grossSen: t.grossProfitSen, otherIncomeSen: t.otherIncomeSen, expensesSen: t.expensesSen, taxationSen: t.taxationSen };
});
type DepartmentReply = { tree: PnlLaid; perMonth: DeptMonth[]; showrooms?: { tree: PnlLaid; perMonth: Array<DeptMonth & { unit: string }> } | null };
const department = (reply: DepartmentReply) => {
  const tree = laidOn(reply.tree);
  const rooms = reply.showrooms && { ...reply.showrooms, tree: laidOn(reply.showrooms.tree) };
  return {
    ...reply, layoutAsOf: on('pnl').asOf, tree, perMonth: monthsOn(reply.perMonth, tree, (m) => m.month),
    ...(rooms ? { showrooms: { ...rooms, perMonth: monthsOn(rooms.perMonth, rooms.tree, (m) => unitMonth(m.unit, m.month)) } } : {}),
  };
};
const allDepartments = (without: string[]) => {
  const all = fixture.all as unknown as DepartmentsAll;
  const blocks = laidOn(all.blocks, without);
  return { ...all, layoutAsOf: on('pnl').asOf, blocks, totals: Object.fromEntries(Object.entries(all.totals).map(([key, had]) => [key, withCharges(pnlTotals((b) => laidSum(blocks[b], key)), had!.betweenSen)])) };
};
let sells: 'fairs' | 'showrooms';

const forecast = (): ForecastResponse => {
  const { blocks, stored, asOf } = on('pnl');
  const month = Object.fromEntries(EXPENSES.map((code, i) => [code, { amtSen: 1_000 * (i + 1) }]));
  const accounts = ['500-0001', '599-0000', ...EXPENSES].map((code) => ({ code, name: PNL_BOOKS[code]![0], section: code.startsWith('5') ? (code === '599-0000' ? 'OTHER INCOMES' : 'SALES') : 'EXPENSES', type: 'x' }));
  return { months: { '2026-09': month, '2026-10': month }, accounts, layout: { stored, asOf, blocks }, sellsAtFairs: true };
};
const FORECAST_DEPARTMENTS = {
  months: ['2026-08', '2026-09', '2026-10'], columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'ga', label: 'G&A' }], selling: 'exhibition', setupDismantle: null,
  lines: {}, homes: {}, figures: [], between: [], salesShares: {}, rebates: [], places: null,
};
const FAIRS: ForecastFairsResponse = {
  from: '2026-09', to: '2026-10', sellsAtFairs: true, standIns: { sales: ['500-0001'], setup: ['900-B003'] }, months: [{ month: '2026-09', events: 1, estimated: 0, amounts: { sales: 3_000_000, setup: 300_000 } }],
};

const LAYOUT = /^\/accounting\/reports\/layout\?report=(\w+)$/;
const answer = async (path: string, init?: { method?: string; body?: string }): Promise<unknown> => {
  asked.push(`${init?.method ?? 'GET'} ${path}`);
  const said = new URLSearchParams(path.split('?')[1]);
  const [from, to] = [said.get('from') ?? '', said.get('to') ?? ''];
  const [, report] = LAYOUT.exec(path) ?? [];
  if (report && init?.method === 'PUT') {
    await server.gate;
    if (server.refuse) throw server.refuse;
    const { layout } = JSON.parse(init.body!) as { layout: Layout };
    server.puts.push([report, layout]);
    save(report, layout);
    return { ok: true, stored: true, layout, updatedAt: server.layouts[report]!.at, updatedBy: 'Tester' };
  }
  if (report && init?.method === 'DELETE') {
    server.layouts[report] = { tree: TREES[report as 'pnl'], at: null };
    return { ok: true, stored: false, layout: TREES[report as 'pnl'], updatedAt: null, updatedBy: null };
  }
  if (report) {
    if (server.unread) throw new Error('No answer.');
    const { tree, at } = server.layouts[report]!;
    const names = Object.entries({ ...PNL_BOOKS, ...BALANCES, ...IN, ...OUT }).map(([code, [name]]) => ({ code, name, section: '', type: '' }));
    return { report, blocks: [], stored: at !== null, updatedAt: at, updatedBy: null, layout: tree, companies: [], accounts: names };
  }
  if (path.startsWith('/accounting/reports/pnl?')) return pnl(from, to);
  if (path.startsWith('/accounting/reports/pnl-views?')) {
    const actual = pnl(from, to);
    return { from, to, months: monthsOf(from, to), layoutAsOf: on('pnl').asOf, actual, performance: actual, forecast: pnl('2026-09-01', to, EXPENSES.filter((c) => c !== '900-S100')) };
  }
  if (path.startsWith('/accounting/reports/balance-sheet?')) return balance(said.get('asOf')!);
  if (path === '/accounting/reports/balance-sheet-forecast') {
    return { start: '2026-11-30', currentMonth: '2026-12', months: [{ month: '2026-12', report: balance('2026-10-31') }, { month: '2027-01', report: balance('2026-11-30') }], accrual: null, depositCostAccrual: null, receipts: { orders: 0, sen: 0, capSen: 0, countedSen: 0 } };
  }
  if (path.startsWith('/accounting/reports/receipts-payments?')) return cash(from, to, said.has('party'), said.has('refs'));
  if (path.startsWith('/accounting/reports/cash-flow-forecast?')) return cashForecast(said.has('party'));
  if (path === '/accounting/accounts') return { accounts: [] };
  if (path === '/accounting/forecast') return forecast();
  if (path === '/accounting/forecast/departments') return { departments: FORECAST_DEPARTMENTS };
  if (path === '/accounting/forecast/performance') return { months: {} };
  if (path.startsWith('/accounting/forecast/fairs?')) return FAIRS;
  const world = sells === 'fairs' ? { ...fixture, plan: { ...fixture.plan, showrooms: null } } : showrooms;
  if (path.startsWith('/acc-events/departments/plan?')) return world.plan;
  if (path.startsWith('/acc-events/departments/all?')) return allDepartments(from.slice(0, 7) === to.slice(0, 7) ? ['900-B003'] : ['900-T005']);
  if (path.startsWith('/acc-events/departments/dept?')) return department((world as unknown as Record<string, DepartmentReply>)[said.get('d')!]!);
  throw new Error(`unexpected read ${path}`);
};

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
let client: QueryClient;
const draw = (address: string, page: ReactNode) => {
  client = newClient();
  return render(<MemoryRouter initialEntries={[`/scm/accounting?${address}`]}><QueryClientProvider client={client}>{page}</QueryClientProvider></MemoryRouter>);
};
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T04:00:00Z'));
  Object.assign(server, { layouts: Object.fromEntries(Object.entries(TREES).map(([k, tree]) => [k, { tree, at: '2026-12-01T00:00:00.000Z' }])), puts: [], refuse: null, gate: null, unread: false });
  auth.arrange = true;
  sells = 'fairs';
  asked = [];
  window.localStorage.clear();
  nothingHeld();
  notify.mockClear();
  fetched.mockReset();
  fetched.mockImplementation(answer);
  const putBack = inTheWindow();
  return () => { putBack(); vi.useRealTimers(); };
});

const press = (name: string, group_?: string) => fireEvent.click(group_ ? within(screen.getByRole('group', { name: group_ })).getByRole('button', { name }) : screen.getByRole('button', { name }));
const Q4 = 'from=2026-10-01&to=2026-12-31';
type Page = {
  report: 'pnl' | 'balance_sheet' | 'rp';
  open: () => void;
  line: string; above: string; into: string;
  group: string; before: string;
  figures: RegExp;
};
const EXPENSE_LINES = { line: 'acc:900-P001', above: 'acc:900-S100', into: 'staff', group: 'staff', before: 'rental' };
const under = (prefix: string): typeof EXPENSE_LINES => Object.fromEntries(Object.entries(EXPENSE_LINES).map(([k, id]) => [k, `${prefix}${id}`])) as typeof EXPENSE_LINES;
const PAGES: Record<string, Page> = {
  'the P&L by month': { report: 'pnl', ...EXPENSE_LINES, figures: /reports\/pnl\?/, open: () => { draw(`tab=pnl&${Q4}`, <PnLTab departmentPicker={null} />); press('By month'); } },
  'the views side by side, by month': { report: 'pnl', ...EXPENSE_LINES, figures: /pnl-views/, open: () => { draw(`tab=pnlviews&${Q4}&views=actual,forecast`, <PnlSideBySideTab />); press('By month'); } },
  'Performance beside Forecast Performance, by month': {
    report: 'pnl', ...under('expenses|'), figures: /accounting\/forecast|departments\/all/, open: () => { draw('tab=pnlviews&from=2026-09-01&to=2026-10-31&views=performance,forecast', <PnlSideBySideTab />); press('By month'); },
  },
  'All departments': { report: 'pnl', ...under('expenses|'), figures: /departments\/all/, open: () => { draw('tab=departments&from=2026-09-01&to=2026-10-31&dbasis=performance&dv=all&dm=months', <DepartmentPnlTab />); } },
  "a department's page": { report: 'pnl', ...under('expenses:'), above: 'expenses:acc:team:FINANCE', figures: /departments\/dept/, open: () => { draw('tab=departments&from=2026-09-01&to=2026-10-31&dv=ga&dm=months', <DepartmentPnlTab />); } },
  'the Balance Sheet by month': {
    report: 'balance_sheet', line: 'acc:320-0000', above: 'acc:310-0020', into: 'bank', group: 'owed', before: 'bank', figures: /balance-sheet/,
    open: () => { draw(`tab=bs&${Q4}`, <BalanceSheetTab />); press('By month'); },
  },
  'the Cash Flow in Settlement / Deposit': { report: 'rp', line: 'out:acc:900-P001', above: 'out:acc:900-S100', into: 'office', group: 'office', before: 'purchases', figures: /receipts-payments/, open: () => { draw(`tab=rp&${Q4}`, <ReceiptsPaymentsTab />); } },
};
const BLOCK = { pnl: 'expenses', balance_sheet: 'assets', rp: 'accounts' } as const;
const opened = async (page: Pick<Page, 'open' | 'line' | 'group'>) => {
  page.open();
  await waitFor(() => expect(rowIds()).toEqual(expect.arrayContaining([page.line, page.group])));
  await act(async () => {});
};
const printed = (): Array<[id: string, text: string]> => [...document.querySelectorAll<HTMLElement>('tbody tr[data-row]')].map((tr) => [tr.dataset.row!, [...tr.children].map((c) => c.textContent).join(' | ')]);
const NOTHING_IN_THE_TOTAL = /900-T005|900-T009|325-0000/;
const samePageWithoutTheLayout = (rows: ReturnType<typeof printed>, want: ReturnType<typeof printed>) => {
  expect([...rows].sort()).toEqual([...want].sort());
  const sure = (list: typeof rows) => list.filter(([id]) => !NOTHING_IN_THE_TOTAL.test(id));
  expect(sure(rows)).toEqual(sure(want));
};
const allRead = async () => {
  for (let i = 0; i < 2; i += 1) {
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {});
  }
};
const readAgain = async () => {
  const before = asked.length;
  await act(async () => { await client.invalidateQueries(); });
  await allRead();
  expect(asked.length).toBeGreaterThan(before);
};
const figuresRead = (page: Page) => asked.filter((a) => page.figures.test(a));
const laidByTheServer = () => client.getQueryCache().findAll({ predicate: (q) => /^(report-(pnl|bs|rp)|acc-events)/.test(String(q.queryKey[0])) && q.queryKey[2] !== 'plan' });
const layoutsAsked = () => asked.filter((a) => a.includes('/layout?'));
const keysOf = (items: readonly LayoutItem[]): string[] => items.flatMap((it) => (it.kind === 'category' ? [it.id, ...keysOf(it.children)] : [it.kind === 'account' ? `acc:${it.code}` : it.id]));
const inTheLayoutsOrder = (page: Page) => {
  const keys = keysOf(server.layouts[page.report]!.tree.blocks[BLOCK[page.report]]!);
  const there = rowIds().map((id) => id.replace(/^(blk:|expenses[|:]|(in|out|net):(?=acc:))/, '')).filter((id) => keys.includes(id));
  expect(there.length).toBeGreaterThan(5);
  expect(there).toEqual(keys.filter((k) => there.includes(k)));
};
const outline = (report: Page['report']) => shape(server.layouts[report]!.tree.blocks[BLOCK[report]]!);
const reset = async (report: ReportKey) => {
  const { result } = renderHook(() => useResetReportLayout(report), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await act(async () => { await result.current.mutateAsync(); });
  await allRead();
};
const notified = () => notify.mock.calls.map(([o]) => o as { title: string; body: string });
const HINT = /^Drag .* Nothing is saved until you press Save, then for /;
const NOT_SAVED = / moved, not saved yet\.$/;
const SAVED = /^Saved for every company/;
const staysSoReadAgain = async () => {
  const there = printed();
  await readAgain();
  expect(printed()).toEqual(there);
  await saveMoves();
  expect(printed()).toEqual(there);
  await readAgain();
  expect(printed()).toEqual(there);
};

describe.each(Object.entries(PAGES))('%s', (_name, page) => {
  test('a line goes into another group at once and is held there: no figure read again, none changed but the groups; saved, and read again, it is the very same table', async () => {
    await opened(page);
    const before = new Map(printed());
    const ids = rowIds();
    const reads = figuresRead(page);
    await drag(page.line, page.above, 0.2);
    const left = ids.filter((id) => id !== page.line);
    expect(rowIds()).toEqual([...left.slice(0, left.indexOf(page.above)), page.line, ...left.slice(left.indexOf(page.above))]);
    const held = printed();
    const changed = held.filter(([id, text]) => before.get(id) !== text).map(([id]) => id);
    expect(changed).toEqual(page.report === 'rp' ? [page.line, `total:${page.into}`, 'total:blk:out', 'net', 'net:sum'].filter((id) => changed.includes(id)) : [`total:${page.into}`]);
    expect(changed).toContain(`total:${page.into}`);
    expect([bar(), server.puts]).toEqual([expect.stringMatching(NOT_SAVED), []]);
    let answered = () => {};
    server.gate = new Promise((done) => { answered = done; });
    await pressSave();
    expect([bar(), printed()]).toEqual(['Saving where the rows stand…', held]);
    await act(async () => { answered(); });
    await settled();
    expect([bar(), printed()]).toEqual([expect.stringMatching(SAVED), held]);
    expect(figuresRead(page)).toEqual(reads);
    expect(server.puts.map(([report]) => report)).toEqual([page.report]);
    expect(layoutsAsked()).toEqual([`GET /accounting/reports/layout?report=${page.report}`, `GET /accounting/reports/layout?report=${page.report}`, `PUT /accounting/reports/layout?report=${page.report}`]);
    expect(laidByTheServer().map((q) => q.state.isInvalidated)).toEqual(laidByTheServer().map(() => true));
    await readAgain();
    expect(printed()).toEqual(held);
    expect(server.puts).toHaveLength(1);
  });

  test("its rows stand in the layout's order, whichever month has them, also once moved", async () => {
    await opened(page);
    inTheLayoutsOrder(page);
    await drag(page.group, page.before, 0.1);
    await saveMoves();
    inTheLayoutsOrder(page);
  });

  test("back to the chart's own layout, which is no later one, it is read again on it", async () => {
    await opened(page);
    const before = printed();
    await drag(page.line, page.above, 0.2);
    await saveMoves();
    const reads = figuresRead(page).length;
    await reset(page.report);
    expect(printed()).toEqual(before);
    expect(figuresRead(page).length).toBeGreaterThan(reads);
    expect(screen.getByText(/No layout is saved yet/)).toBeTruthy();
  });

  test('a whole group goes before another with all it holds; the last move undone, then none saved, it is exactly what there was', async () => {
    await opened(page);
    const before = printed();
    await drag(page.group, page.before, 0.1);
    const ids = rowIds();
    expect(ids.indexOf(page.group)).toBeLessThan(ids.indexOf(page.before));
    expect([...printed()].sort()).toEqual([...before].sort());
    const held = printed();
    expect(held).not.toEqual(before);
    await readAgain();
    expect(printed()).toEqual(held);
    await drag(page.line, page.above, 0.2);
    expect(bar()).toMatch(/^2 moves not saved yet, the last /);
    await undoLast();
    expect(printed()).toEqual(held);
    expect(leaveGuardActive()).toBe(true);
    await doNotSave();
    expect([printed(), bar(), server.puts, leaveGuardActive()]).toEqual([before, null, [], false]);
  });

  test('dragged back to where it stood there is nothing to save; saved in between, it saves exactly the layout there was', async () => {
    await opened(page);
    const before = printed();
    await drag(page.group, page.before, 0.1);
    await drag(page.before, page.group, 0.1);
    expect([printed(), bar(), leaveGuardActive()]).toEqual([before, null, false]);
    await drag(page.group, page.before, 0.1);
    await saveMoves();
    expect(server.layouts[page.report]!.tree).not.toEqual(TREES[page.report]);
    await drag(page.before, page.group, 0.1);
    await saveMoves();
    expect(printed()).toEqual(before);
    expect(server.layouts[page.report]!.tree).toEqual(TREES[page.report]);
  });

  test('a save refused leaves the rows where they were dragged and says why; pressed again, it goes through', async () => {
    await opened(page);
    server.refuse = new Error('Not allowed.');
    await drag(page.line, page.above, 0.2);
    const held = printed();
    await saveMoves();
    expect([printed(), bar()]).toEqual([held, expect.stringMatching(NOT_SAVED)]);
    expect(notified()).toEqual([expect.objectContaining({ title: 'The move was not saved', body: 'Not allowed.' })]);
    server.refuse = null;
    await saveMoves();
    expect([printed(), bar(), server.puts.length]).toEqual([held, expect.stringMatching(SAVED), 1]);
  });

  test('let go on the middle of a folded group it goes last in it; on the title of an open one, first', async () => {
    await opened(page);
    await drag(page.line, page.into, 0.5);
    expect(rowIds()[rowIds().indexOf(page.into) + 1]).toBe(page.line);
    await doNotSave();
    fireEvent.click(within(row(page.into)).getAllByRole('button')[0]!);
    expect(rowIds()).not.toContain(page.above);
    await drag(page.line, page.into, 0.5);
    expect(rowIds()).not.toContain(page.line);
    fireEvent.click(within(row(page.into)).getAllByRole('button')[0]!);
    expect(rowIds()[rowIds().indexOf(`total:${page.into}`) - 1]).toBe(page.line);
  });

  test('someone who may not arrange it sees the report as it comes: no grip, not a word of it, the layout not read', async () => {
    await opened(page);
    const asArranger = printed();
    expect(draggable()).toEqual(expect.arrayContaining([page.line, page.group]));
    expect(screen.getByText(HINT)).toBeTruthy();
    document.body.innerHTML = '';
    auth.arrange = false;
    asked = [];
    await opened(page);
    samePageWithoutTheLayout(printed(), asArranger);
    expect(draggable()).toEqual([]);
    expect(screen.queryByText(HINT)).toBeNull();
    expect(layoutsAsked()).toEqual([]);
    lift(page.line);
    expect(mouse('dragOver', nameOf(page.above), 0.2)).toBe(false);
  });

  test("read on a layout somebody else has saved since, it stands on that one; not dragged until that one is read here, then on from there", async () => {
    await opened(page);
    const first = printed();
    const theirs = JSON.parse(JSON.stringify(server.layouts[page.report]!.tree)) as Layout;
    theirs.blocks[BLOCK[page.report]]!.reverse();
    server.layouts[page.report] = { tree: theirs, at: '2026-12-15T03:59:00.000Z' };
    const askedFor = layoutsAsked().length;
    await act(async () => { await client.invalidateQueries({ predicate: (q) => !String(q.queryKey[0]).includes('layout') }); });
    await allRead();
    expect(layoutsAsked()).toHaveLength(askedFor + 1);
    const there = printed();
    await readAgain();
    expect(printed()).toEqual(there);
    server.unread = true;
    server.layouts[page.report] = { tree: TREES[page.report], at: '2026-12-15T03:59:30.000Z' };
    await readAgain();
    samePageWithoutTheLayout(printed(), first);
    expect(draggable()).toEqual([]);
    server.unread = false;
    server.layouts[page.report] = { tree: theirs, at: '2026-12-15T03:59:45.000Z' };
    await readAgain();
    expect(printed()).toEqual(there);
    await drag(page.line, page.above, 0.2);
    expect(rowIds()[rowIds().indexOf(page.above) - 1]).toBe(page.line);
    await staysSoReadAgain();
  });
});

describe('from block to block of the P&L', () => {
  const EXHIBITION: Page = {
    report: 'pnl', ...under('expenses:'), line: 'expenses:acc:900-T009', figures: /departments\/dept/, open: () => { draw('tab=departments&from=2026-09-01&to=2026-10-31&dbasis=performance&dv=exhibition&dm=months', <DepartmentPnlTab />); },
  };
  const P_AND_L = Object.entries(PAGES).filter(([, p]) => p.report === 'pnl');
  const idOf = (end: string): string => rowIds().find((id) => id.endsWith(end) && !id.startsWith('total:')) ?? '';
  const title = (block: string): string => rowIds().find((id) => id === block || id === `blk:${block}`) ?? '';
  const sen = (id: string): number[] => [...row(id).children].slice(1).map((td) => senOf(/^\(?[\d,]+\.\d\d\)?/.exec(td.textContent)?.[0] ?? '0'));
  const comesTo = (id: string): number[] => sen(rowIds().includes(`total:${id}`) ? `total:${id}` : id);
  const firstUnder = (id: string): string => rowIds().slice(rowIds().indexOf(id) + 1).filter((x) => !/fairs?:/.test(x))[0]!;
  const [plus, less] = [(a: number[], b: number[]) => a.map((x, i) => x + b[i]!), (a: number[], b: number[]) => a.map((x, i) => x - b[i]!)];
  const nought = (a: number[]) => a.map(() => 0);
  const profits = () => ['gross', 'net'].map((id) => idOf(id)).map((id) => (id ? sen(id) : null));

  test.each(P_AND_L)('%s: a cost among the income takes from it; both totals follow, both profits stay', async (_name, page) => {
    await opened(page);
    const [line, income, expenses, kept] = [sen(page.line), comesTo(title('otherIncome')), comesTo(title('expenses')), profits()];
    await drag(page.line, idOf('acc:599-0000'), 0.2);
    const there = idOf(page.line.replace('expenses|', '').replace('expenses:', ''));
    expect(rowIds().slice(rowIds().indexOf(title('otherIncome')) + 1).slice(0, 2)).toEqual([there, idOf('acc:599-0000')]);
    expect(sen(there)).toEqual(less(nought(line), line));
    expect([comesTo(title('otherIncome')), comesTo(title('expenses')), profits()]).toEqual([less(income, line), less(expenses, line), kept]);
    await staysSoReadAgain();
    const { blocks } = server.layouts.pnl!.tree;
    expect([shape(blocks.otherIncome!), JSON.stringify(blocks.expenses).includes('900-P001')]).toEqual([['900-P001', '599-0000'], false]);
  });

  test.each([...P_AND_L.filter(([name]) => name !== "a department's page"), ["a selling department's page", EXHIBITION] as const])('%s: a whole group under Cost of sales; the gross profit follows, the net profit stays', async (_name, page) => {
    await opened(page);
    const [staff, cost, expenses, [gross, net]] = [comesTo(page.group), comesTo(title('costOfSales')), comesTo(title('expenses')), profits()];
    expect(staff.some((x) => x !== 0)).toBe(true);
    await drag(page.group, title('costOfSales'), 0.5);
    expect(firstUnder(title('costOfSales'))).toBe(idOf('staff'));
    expect([comesTo(idOf('staff')), comesTo(title('costOfSales')), comesTo(title('expenses')), profits()]).toEqual([staff, plus(cost, staff), less(expenses, staff), [less(gross!, staff), net]]);
    await staysSoReadAgain();
  });

  test.each(P_AND_L)('%s: a whole block into another is a group there; what it left stays to take it back, and then there is nothing to save', async (_name, page) => {
    await opened(page);
    const before = printed();
    const [income, expenses, kept] = [comesTo(title('otherIncome')), comesTo(title('expenses')), profits()];
    await drag(title('otherIncome'), title('expenses'), 0.5);
    const group_ = idOf('block:otherIncome');
    expect([firstUnder(title('expenses')), firstUnder(group_)]).toEqual([group_, idOf('acc:599-0000')]);
    expect([sen(idOf('acc:599-0000')), comesTo(title('otherIncome')), comesTo(title('expenses')), profits()]).toEqual([less(nought(income), income), nought(income), less(expenses, income), kept]);
    const there = printed();
    await readAgain();
    expect(printed()).toEqual(there);
    await drag(group_, title('otherIncome'), 0.5);
    expect([printed(), bar(), leaveGuardActive()]).toEqual([before, null, false]);
  });

  test('on the Balance Sheet a line has no place in another block', async () => {
    await opened(PAGES['the Balance Sheet by month']!);
    lift('acc:320-0000');
    for (const over of ['blk:liabilities', 'acc:400-0000', 'total:blk:equity']) expect(mouse('dragOver', nameOf(over), 0.2)).toBe(false);
    expect(draggable().filter((id) => id.startsWith('blk:'))).toEqual([]);
  });
});

describe('leaving with rows moved and not saved', () => {
  const answering = (answer: 'save' | 'discard' | 'stay') => { const ask = vi.fn(async (_unsaved: Unsaved) => answer); setLeaveGuardAsker(ask); return ask; };
  const leave = async (): Promise<boolean> => { let left = false; await act(async () => { left = await confirmLeaving(); }); return left; };
  const page = PAGES['the P&L by month']!;

  test('nothing moved, or all of it saved: it does not ask', async () => {
    await opened(page);
    const ask = answering('stay');
    expect(await leave()).toBe(true);
    await drag(page.line, page.above, 0.2);
    await saveMoves();
    expect(await leave()).toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  test('it asks: to stay, they are held on; to leave without them, they are back where they were', async () => {
    await opened(page);
    const before = printed();
    await drag(page.line, page.above, 0.2);
    const held = printed();
    const ask = answering('stay');
    expect(await leave()).toBe(false);
    expect(ask).toHaveBeenCalledWith({ typed: false, moved: true });
    expect([printed(), bar()]).toEqual([held, expect.stringMatching(NOT_SAVED)]);
    answering('discard');
    expect(await leave()).toBe(true);
    expect([printed(), bar(), server.puts]).toEqual([before, null, []]);
  });

  test('to save them first: all in one save, and it leaves; refused, it stays with the rows as moved', async () => {
    await opened(page);
    await drag(page.line, page.above, 0.2);
    await drag(page.group, page.before, 0.1);
    const held = printed();
    answering('save');
    server.refuse = new Error('Not allowed.');
    expect(await leave()).toBe(false);
    expect([printed(), bar(), notified().map((n) => n.body)]).toEqual([held, expect.stringMatching(/^2 moves not saved yet/), ['Not allowed.']]);
    server.refuse = null;
    expect(await leave()).toBe(true);
    expect([printed(), server.puts.length, leaveGuardActive()]).toEqual([held, 1, false]);
  });

  test('from All departments to one department it is the same report: the rows moved are held there too, and back', async () => {
    await opened(PAGES['All departments']!);
    await drag('expenses|acc:900-P001', 'expenses|acc:900-S100', 0.2);
    const held = printed();
    press('G&A');
    await waitFor(() => expect(rowIds()).toContain('expenses:staff'));
    expect(rowIds().indexOf('expenses:acc:900-P001')).toBe(rowIds().indexOf('expenses:acc:team:FINANCE') - 1);
    expect(bar()).toMatch(NOT_SAVED);
    press('All departments');
    await waitFor(() => expect(rowIds()).toContain('expenses|staff'));
    expect(printed()).toEqual(held);
    expect(server.puts).toEqual([]);
  });
});

describe('the Cash Flow', () => {
  const said = (td: Element): string => { const pct = td.querySelector('[data-pct]')?.textContent ?? ''; return td.textContent.slice(0, td.textContent.length - pct.length); };
  const totalThenEachMonth = (id: string): string[] => ([...row(id).children].slice(1) as HTMLTableCellElement[]).map((td) => (td.colSpan > 1 && said(td) ? `both ${said(td)}` : said(td)));
  const show = async (address = '') => {
    draw(`tab=rp&${Q4}${address}`, <ReceiptsPaymentsTab />);
    await screen.findByRole('table', { name: 'Cash flow' });
    await waitFor(() => expect(rowIds()).toContain('office'));
    await act(async () => {});
  };

  test("a line takes the split of the group it goes into, and has none in a group without one", async () => {
    await show();
    expect(totalThenEachMonth('out:acc:900-P001').filter(Boolean)).toEqual(['0.08', 'both 0.08']);
    await drag('out:acc:900-P001', 'out:acc:601-0001', 0.2);
    expect(totalThenEachMonth('out:acc:900-P001').slice(0, 5)).toEqual(['0.08', '', '', '0.08', '']);
    await drag('out:acc:900-P001', 'out:acc:900-S100', 0.2);
    expect(totalThenEachMonth('out:acc:900-P001').slice(0, 5)).toEqual(['0.08', '', '', '', '0.08']);
    await drag('out:acc:900-A004', 'total:blk:out', 0.2);
    expect(totalThenEachMonth('out:acc:900-A004').filter(Boolean)).toEqual(['0.15', 'both 0.04', 'both 0.05', 'both 0.06']);
    expect(rowIds().slice(rowIds().indexOf('out:acc:900-S100'), rowIds().indexOf('total:blk:out') + 1)).toEqual(['out:acc:900-S100', 'total:office', 'out:acc:900-T005', 'out:acc:900-A004', 'total:blk:out']);
    await staysSoReadAgain();
  });

  test('a section goes above another with its total, the running subtotal between them counting what is now before it', async () => {
    await show();
    const surplus = totalThenEachMonth('net:surplus');
    expect(totalThenEachMonth('net')[0]).toBe('13.74');
    await drag('blk:funding', 'blk:out', 0.1);
    expect(rowIds().filter((id) => /^(blk|net|total:blk)/.test(id))).toEqual(['blk:in', 'total:blk:in', 'blk:funding', 'net:acc:350-0000', 'total:blk:funding', 'blk:out', 'total:blk:out', 'net', 'net:sum', 'blk:unassigned:out', 'total:blk:unassigned:out', 'net:surplus']);
    expect(totalThenEachMonth('net')[0]).toBe('14.34');
    expect(totalThenEachMonth('net:surplus')).toEqual(surplus);
    await drag('net', 'blk:out', 0.1);
    expect(totalThenEachMonth('net')[0]).toBe('22.67');
    await staysSoReadAgain();
    expect(outline('rp')).toEqual([{ in: [{ customers: ['300-0000'] }, '590-0000'] }, { funding: ['350-0000'] }, 'net', { out: [{ purchases: ['601-0001'] }, { office: ['900-A004', '900-S100'] }, '900-P001', '900-T005'] }]);
  });

  test('with its forecasts: every column of it follows, and it is read once', async () => {
    await show();
    fireEvent.click(screen.getByRole('switch', { name: 'Forecast' }));
    await waitFor(() => expect(screen.getAllByRole('columnheader').some((h) => /^Jan 2027/.test(h.textContent))).toBe(true));
    for (const kind of [/^Upcoming/, /^Month total/, /^Orders & bills/, /^P&L forecast/]) expect(screen.getAllByRole('columnheader').some((h) => kind.test(h.textContent))).toBe(true);
    const before = new Map(printed());
    await drag('out:acc:900-P001', 'out:acc:900-S100', 0.2);
    await drag('office', 'purchases', 0.1);
    await drag('out:acc:900-S100', 'total:blk:out', 0.5);
    expect(rowIds().slice(rowIds().indexOf('blk:out'), rowIds().indexOf('total:blk:out') + 1)).toEqual([
      'blk:out', 'office', 'out:acc:900-A004', 'out:acc:900-P001', 'total:office', 'purchases', 'out:acc:601-0001', 'out:acc:900-T005', 'out:acc:900-S100', 'total:blk:out',
    ]);
    for (const id of ['out:acc:900-T005', 'out:acc:601-0001', 'net:surplus', 'bal:closing']) expect(printed().find(([x]) => x === id)![1]).toBe(before.get(id));
    expect(asked.filter((a) => a.includes('cash-flow-forecast'))).toHaveLength(1);
    await staysSoReadAgain();
    await reset('rp');
    expect(new Map(printed())).toEqual(before);
  });

  test("by debtor / creditor a customer is no line to hold; what is let go behind the customers goes behind their account", async () => {
    await show();
    press('By debtor / creditor', 'Show debtor and creditor names');
    await waitFor(() => expect(rowIds()).toContain('in:acc:300-0000:C1'));
    await act(async () => {});
    expect(draggable()).not.toEqual(expect.arrayContaining([expect.stringContaining('300-0000')]));
    expect(draggable()).toContain('in:acc:590-0000');
    await drag('in:acc:590-0000', 'in:acc:300-0000:C1', 0.9);
    expect(rowIds().slice(1, 7)).toEqual(['blk:in', 'customers', 'in:acc:300-0000:C1', 'in:acc:300-0000:C2', 'in:acc:590-0000', 'total:customers']);
    await staysSoReadAgain();
    expect(outline('rp')[0]).toEqual({ in: [{ customers: ['300-0000', '590-0000'] }] });
  });

  test('in Total, and its Excel is in the new order', async () => {
    await show();
    press('Total', 'Columns');
    await waitFor(() => expect(asked).toContain('GET /accounting/reports/receipts-payments?from=2026-10-01&to=2026-12-31'));
    await act(async () => {});
    await drag('out:acc:900-U014', 'out:acc:900-A004', 0.2);
    expect(rowIds()).not.toContain('blk:unassigned:out');
    expect(asked.filter((a) => a.endsWith('from=2026-10-01&to=2026-12-31'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalledTimes(1));
    const [sheet] = xlsx.mock.calls[0]! as [{ tables: Array<{ rows: Array<{ label: string }> }> }];
    const labels = sheet.tables[0]!.rows.map((r) => r.label);
    expect(labels.slice(labels.indexOf('Group office'), labels.indexOf('Group office') + 4).map((l) => l.replace(/^.* · /, ''))).toEqual(['Group office', 'UPKEEP OF LORRY', 'ADVERTISEMENT', 'SALARY']);
  });

  test('while Layout is open nothing is dragged; closed, all of it again', async () => {
    await show();
    const all = draggable();
    press('Layout');
    expect(screen.getByRole('dialog', { name: 'Layout' })).toBeTruthy();
    expect(draggable()).toEqual([]);
    expect(screen.queryByText(HINT)).toBeNull();
    press('Layout');
    expect(draggable()).toEqual(all);
  });

  test('money both ways on one line, let go on Unassigned, is its money in and its money out again; back in a group, one line', async () => {
    await show();
    const net = totalThenEachMonth('net:acc:350-0000');
    await drag('net:acc:350-0000', 'blk:unassigned:out', 0.5);
    expect(rowIds()).not.toContain('net:acc:350-0000');
    expect(totalThenEachMonth('in:acc:350-0000')[0]).toBe('0.90');
    expect(totalThenEachMonth('out:acc:350-0000')[0]).toBe('0.30');
    const there = printed();
    await readAgain();
    expect(printed()).toEqual(there);
    await doNotSave();
    expect(totalThenEachMonth('net:acc:350-0000')).toEqual(net);
  });

  test('on a phone nothing is dragged, it is not told of and the layout is not read', async () => {
    window.history.replaceState(null, '', '/scm/accounting?mobile=1');
    try {
      await show();
      expect(draggable()).toEqual([]);
      expect(screen.queryByText(HINT)).toBeNull();
      expect(layoutsAsked()).toEqual([]);
    } finally {
      window.history.replaceState(null, '', '/');
      window.sessionStorage.clear();
    }
  });
});

describe('the Balance Sheet', () => {
  const NONE = /No layout is saved yet: from the first move on, an account opened later prints under Unassigned until it is placed\./;
  test("with no layout saved it says what the first move does; the move saves the chart's own tree with the row where it went", async () => {
    server.layouts.balance_sheet = { tree: TREES.balance_sheet, at: null };
    draw(`tab=bs&${Q4}`, <BalanceSheetTab />);
    await waitFor(() => expect(rowIds()).toContain('owed'));
    expect(await screen.findByText(NONE)).toBeTruthy();
    await drag('acc:340-0000', 'owed', 0.1);
    expect(screen.getByText(NONE)).toBeTruthy();
    await staysSoReadAgain();
    expect(outline('balance_sheet')).toEqual([{ bank: ['310-0010', '310-0020'] }, '340-0000', { owed: ['330-0000'] }, '320-0000', '325-0000']);
    expect(screen.queryByText(NONE)).toBeNull();
    expect(screen.getByText(HINT)).toBeTruthy();
  });

  test('its forecast months follow too', async () => {
    draw(`tab=bs&${Q4}`, <BalanceSheetTab />);
    press('By month');
    fireEvent.click(await screen.findByRole('switch', { name: 'Forecast' }));
    await waitFor(() => expect(screen.getAllByRole('columnheader').some((h) => /^Jan 2027/.test(h.textContent))).toBe(true));
    await act(async () => {});
    const before = printed();
    await drag('acc:320-0000', 'acc:310-0020', 0.2);
    expect(rowIds().slice(0, 6)).toEqual(['blk:assets', 'bank', 'acc:310-0010', 'acc:320-0000', 'acc:310-0020', 'total:bank']);
    expect(asked.filter((a) => a.includes('balance-sheet-forecast'))).toHaveLength(1);
    await staysSoReadAgain();
    await reset('balance_sheet');
    expect(printed()).toEqual(before);
  });
});

test("a department's showrooms: the ticked ones' figures go with the line", async () => {
  sells = 'showrooms';
  draw('tab=departments&from=2026-09-01&to=2026-10-31&dbasis=performance&dv=showroom', <DepartmentPnlTab />);
  await waitFor(() => expect(rowIds()).toContain('expenses:rental'));
  await act(async () => {});
  const before = new Map(printed());
  await drag('expenses:acc:900-U001', 'expenses:acc:900-R001', 0.8);
  expect(rowIds().slice(rowIds().indexOf('expenses:rental')).slice(0, 4)).toEqual(['expenses:rental', 'expenses:acc:900-R001', 'expenses:acc:900-U001', 'total:expenses:rental']);
  expect(rowIds()).not.toContain('expenses:unassigned');
  for (const id of ['expenses:acc:900-U001', 'expenses:acc:900-R001', 'total:expenses', 'net']) expect(printed().find(([x]) => x === id)![1]).toBe(before.get(id));
  await staysSoReadAgain();
});
