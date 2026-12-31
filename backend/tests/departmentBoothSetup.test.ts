/* The booth set up of a company selling at fairs, in the Department P&L's Performance, through the
   handlers over the fake-PostgREST harness (owner 2026-12-15: 「Performance PNL 的booth set up 可能要拿
   project overview的」; 2026-12-16 「做第 1 点」). How a fair's Setup is read is tests/boothSetups.test.ts;
   pinned here, with made-up figures:
     • each fair counts in the month it starts, and the bills booked for it leave the month and the
       department they were booked in; a bill naming no such fair stays where it was;
     • last month's amount does not stand in as well; a fair's estimate is marked one;
     • nothing else moves: every other figure, Actual, a company selling in its showroom, a chart
       with no set up account, the Forecast's averages; another company's fair claims no bill;
     • All and the department's page agree, and the figure opens to lines adding up to it. */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import type { BoothSetup } from '../src/services/fairForecastMonths';
import { openAll } from './lib/departmentFigures';

const { fairsRead } = vi.hoisted(() => ({ fairsRead: vi.fn() }));
vi.mock('../src/services/fairForecastMonths', async (importOriginal) => ({ ...(await importOriginal() as object), boothSetups: fairsRead }));
const { departmentLinesHandler, departmentViewHandler, departmentsAllHandler } = await import('../src/scm/routes/acc-departments');
const { forecastDepartmentsHandler } = await import('../src/scm/routes/accounting-forecast');

const CO = 1;
const PLAN = { departments: ['exhibition', 'ga'], selling: 'exhibition', folds: { showroom: 'ga', operation: 'ga', logistics: 'ga' } };
const account = (account_code: string, account_name: string, section: string, department_row: string | null, pms_row: string | null = null): Row => ({
  company_id: CO, account_code, account_name, section, is_active: true, parent_code: null, logistics_row: null, department_row, pms_row,
  account_type: section === 'SALES' ? 'INCOME' : section === 'CURRENT ASSETS' ? 'ASSET' : 'EXPENSE',
});
const ACCOUNTS: Row[] = [
  account('500-0000', 'SALES', 'SALES', null),
  account('360-0011', 'SET UP PAID AHEAD', 'CURRENT ASSETS', null, 'setup'),
  account('900-B003', 'BOOTH SET UP', 'EXPENSES', 'exhibition', 'setup'),
  account('900-B005', 'BOOTH SET UP - NEW DESIGN', 'EXPENSES', 'exhibition', 'setup'),
  account('900-E011', 'DECORATION', 'EXPENSES', 'ga', 'setup'),
  account('900-P001', 'PRINTING', 'EXPENSES', 'ga'),
  account('900-R032', 'RENTAL - EXHIBITION', 'EXPENSES', 'exhibition', 'rental'),
];
const gl = (line_id: string, account_code: string, entry_date: string, sen: number, over: Row = {}): Row => ({
  company_id: CO, line_id, account_code, account_name: null, account_type: 'EXPENSE', debit_sen: Math.max(sen, 0), credit_sen: Math.max(-sen, 0), entry_date,
  posted: true, reversed: false, reversed_by_je: null, opening: false, notes: `bill ${line_id}`, je_no: `JE-${line_id}`, source_type: 'PV', source_doc_no: null, ...over,
});
/* Fairs 1, 2, 3 start in September, October and November, 4, 5 and 6 in December, 7 in January; 90 is cancelled. */
const LEDGER: Row[] = [
  gl('sep', '900-B003', '2026-09-20', 100_000), gl('sep-undone', '900-B003', '2026-09-21', 8_000, { reversed: true }),
  gl('oct', '900-B003', '2026-10-20', 200_000), gl('oct-design', '900-B005', '2026-10-21', 30_000), gl('oct-decor', '900-E011', '2026-10-22', 4_000),
  gl('oct-late', '900-B003', '2026-11-05', 50_000),
  gl('nov', '900-B003', '2026-11-20', 60_000), gl('nov-refund', '900-B003', '2026-11-21', -1_200),
  gl('no-fair', '900-B003', '2026-11-22', 7_000), gl('cancelled', '900-B005', '2026-11-23', 900), gl('jan-ahead', '900-B003', '2026-11-24', 2_500),
  gl('rent-sep', '900-R032', '2026-09-10', 11_000), gl('rent-oct', '900-R032', '2026-10-10', 12_000), gl('rent-nov', '900-R032', '2026-11-10', 13_000),
  gl('print', '900-P001', '2026-11-11', 640),
];
const TAGS: Record<string, number> = {
  sep: 1, 'sep-undone': 1, oct: 2, 'oct-design': 2, 'oct-decor': 2, 'oct-late': 2, nov: 3, 'nov-refund': 3, cancelled: 90, 'jan-ahead': 7, 'rent-nov': 2,
};
const fair = (id: number, name: string, start: string, sen: number, source: BoothSetup['source'] = 'actual'): BoothSetup => ({ id, name, start, month: start.slice(0, 7), sen, source });
/* October's fair had a supplier's credit of 100 off its bills, which the books carry elsewhere. */
const FAIRS = [
  fair(1, 'SEP FAIR', '2026-09-18', 100_000), fair(2, 'OCT FAIR', '2026-10-30', 283_900), fair(3, 'NOV FAIR', '2026-11-13', 58_800),
  fair(4, 'DEC TYPED', '2026-12-11', 33_000, 'forecast'), fair(5, 'DEC AS LAST', '2026-12-18', 22_000, 'last_event'), fair(6, 'DEC PAID', '2026-12-19', 7_400),
];
const world = (over: Record<string, Row[]> = {}) => fakeSb({
  accounts: ACCOUNTS.map((r) => ({ ...r })), v_gl_entries: LEDGER.map((r) => ({ ...r })),
  journal_entry_lines: [
    { id: 'no-fair', company_id: 2, project_id: 3 },
    ...LEDGER.map((l) => ({ id: l.line_id, company_id: l.company_id, project_id: TAGS[String(l.line_id)] ?? null })),
  ],
  acc_report_layouts: [], inventory_movements: [], warehouses: [], acc_account_roles: [], journal_entries: [], acc_company_settings: [], item_groups: [],
  acc_item_group_accounts: [], acc_logistics_settings: [], acc_forecast_pnl: [], acc_forecast_performance: [], suppliers: [],
  acc_department_settings: [{ company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: PLAN }],
  mfg_sales_orders: ['2026-09', '2026-10', '2026-11', '2026-12'].map((m) => ({ company_id: CO, doc_no: `SO-${m}`, so_date: `${m}-05`, status: 'CONFIRMED', delivery_fee_sen: 0 })),
  mfg_sales_order_items: ['2026-09', '2026-10', '2026-11', '2026-12'].map((m) => ({
    company_id: CO, doc_no: `SO-${m}`, item_group: 'BEDFRAME', item_code: 'BF-1', qty: 1, total_sen: 1_000_000, unit_cost_sen: 400_000, line_cost_sen: 400_000, cancelled: false,
  })),
  ...over,
});
/** The same books with the set up accounts in no row of Project Overview: the booth set up as it is booked. */
const unmapped = () => world({ accounts: ACCOUNTS.map((r) => ({ ...r, pms_row: r.pms_row === 'setup' ? null : r.pms_row })) });

const NO_PROJECTS = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } };
function harness(sb: ReturnType<typeof world>) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { id: 7, name: 'Finance', permissions_set: ['scm.payment_voucher.post'] } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.get('/dept', departmentViewHandler as never);
  app.get('/all', departmentsAllHandler as never);
  app.get('/lines', departmentLinesHandler as never);
  app.get('/forecast', forecastDepartmentsHandler as never);
  return async (path: string) => {
    const r = await app.request(path, undefined, NO_PROJECTS);
    return { status: r.status, body: await r.json() as any };
  };
}

const RANGE = '&from=2026-09-01&to=2026-12-31';
const leaves = (ns: any[]): any[] => ns.flatMap((n: any) => ((n.children ?? []).length > 0 ? leaves(n.children) : [n]));
const leaf = (tree: any[], code: string): any => leaves(tree).find((n: any) => n.code === code);
const sum = (cells: Record<string, number> = {}): number => Object.values(cells).reduce((a, b) => a + b, 0);
/** Every figure of a page but the set up accounts', by row. */
const others = (page: any): Array<[string, Record<string, number>]> =>
  ['tradingIncome', 'costOfSales', 'otherIncome', 'expenses', 'taxation'].flatMap((b) => leaves(page.tree[b]).map((n: any) => [n.id, n.cells] as [string, Record<string, number>]))
    .filter(([id]) => !/900-(B003|B005|E011)/.test(id));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-16T04:00:00Z'));
  fairsRead.mockReset();
  fairsRead.mockImplementation(async (_env: unknown, _co: number, from: string, to: string) => ({
    ok: true, fairs: FAIRS.filter((f) => f.month >= from && f.month <= to), counted: new Set([1, 2, 3, 4, 5, 6, 7]),
  }));
});
afterEach(() => { vi.useRealTimers(); });

describe("the booth set up on orders: Project Overview's Setup, each fair in the month it starts", () => {
  test("a fair's bills leave the month and department booked; one naming no such fair stays; a fair with no cost yet is an estimate", async () => {
    const get = harness(world());
    const page = (await get(`/dept?d=exhibition&dbasis=performance${RANGE}`)).body;
    expect(leaf(page.tree.expenses, '900-B003').cells).toEqual({ '2026-09': 100_000, '2026-10': 283_900, '2026-11': 58_800 + 7_000, '2026-12': 33_000 + 22_000 + 7_400 });
    expect(leaf(page.tree.expenses, '900-B005').cells).toEqual({ '2026-11': 900 });
    expect(page.estimated['900-B003']).toEqual({ '2026-12': 55_000 });
    expect(page.boothSetup).toEqual({ code: '900-B003' });
    expect(leaf(page.tree.expenses, '900-B003').label).toBe("900-B003 · BOOTH SET UP — Project Overview's Setup, each fair in the month it starts (RM 4,453.00 booked)");
    const ga = (await get(`/dept?d=ga&dbasis=performance${RANGE}`)).body;
    expect(leaf(ga.tree.expenses, '900-E011')).toBeUndefined();
    expect(ga.boothSetup).toBeNull();
    expect(fairsRead.mock.calls[0]!.slice(1)).toEqual([CO, '2026-09', '2026-12', '2026-12-16']);
  });

  test('nothing else moves: every other figure, and the profit only by the set up', async () => {
    const perf = harness(world());
    const before = harness(unmapped());
    for (const d of ['exhibition', 'ga']) {
      const now = (await perf(`/dept?d=${d}&dbasis=performance${RANGE}`)).body;
      const was = (await before(`/dept?d=${d}&dbasis=performance${RANGE}`)).body;
      expect(others(now), d).toEqual(others(was));
      const setUp = (p: any, m: string) => ['900-B003', '900-B005', '900-E011'].reduce((x, code) => x + (leaf(p.tree.expenses, code)?.cells[m] ?? 0), 0);
      expect(now.perMonth.map((m: any, i: number) => m.netSen - was.perMonth[i].netSen), d)
        .toEqual(now.perMonth.map((m: any) => setUp(was, m.month) - setUp(now, m.month)));
    }
    expect(fairsRead).toHaveBeenCalledTimes(2);
  });

  test("All is the departments' own pages added up, month by month too", async () => {
    const get = harness(world());
    const all = (await get(`/all?dbasis=performance${RANGE}`)).body;
    expect(leaf(all.blocks.expenses, '900-B003').cells).toEqual({ exhibition: 512_100, total: 512_100 });
    expect(all.boothSetup).toEqual({ code: '900-B003' });
    expect(all.estimated.total['900-B003']).toEqual({ '2026-12': 55_000 });
    expect((await openAll(get, '/lines', all, RANGE)).wrong).toEqual([]);
    for (const d of ['exhibition', 'ga']) {
      const own = (await get(`/dept?d=${d}&dbasis=performance${RANGE}`)).body;
      expect(all.totals[d].netProfitSen, d).toBe(own.perMonth.reduce((x: number, m: any) => x + m.netSen, 0));
    }
    let byMonth = 0;
    for (const [m, to] of [['2026-09', '30'], ['2026-10', '31'], ['2026-11', '30'], ['2026-12', '31']]) {
      byMonth += (await get(`/all?dbasis=performance&from=${m}-01&to=${m}-${to}`)).body.totals.total.netProfitSen;
    }
    expect(byMonth).toBe(all.totals.total.netProfitSen);
  });

  test('the figure opens to its fairs and what is left booked, adding up to it', async () => {
    const get = harness(world());
    const lines = async (q: string) => (await get(`/lines?block=expenses&dbasis=performance&${q}`)).body;
    const nov = await lines('view=dept&d=exhibition&keys=900-B003&from=2026-11-01&to=2026-11-30');
    expect(nov.lines.map((l: any) => [l.id, l.day, l.text, l.sen, l.source])).toEqual([
      ['fair:3', '2026-11-13', 'NOV FAIR', 58_800, 'fair'], ['no-fair', '2026-11-22', 'bill no-fair', 7_000, 'ledger'],
    ]);
    expect(nov.totalSen).toBe(65_800);
    const dec = await lines('view=all&d=exhibition&keys=900-B003&from=2026-12-01&to=2026-12-31');
    expect(dec.lines.map((l: any) => [l.id, l.source, l.accountCode])).toEqual([
      ['fair:4', 'fair_forecast', '900-B003'], ['fair:5', 'fair_last_event', '900-B003'], ['fair:6', 'fair', '900-B003'],
    ]);
    expect((await lines(`view=dept&d=exhibition&keys=900-B005${RANGE}`)).lines.map((l: any) => l.id)).toEqual(['cancelled']);
    expect((await lines(`view=ga&keys=900-E011${RANGE}`)).lines).toEqual([]);
    const page = (await get(`/dept?d=exhibition&dbasis=performance${RANGE}`)).body;
    const keys = leaves(page.tree.expenses).map((n: any) => n.code).join(',');
    expect((await lines(`view=dept&d=exhibition&keys=${keys}${RANGE}`)).totalSen).toBe(page.perMonth.reduce((x: number, m: any) => x + m.expensesSen, 0));
  });

  test('a failed read of the fairs is an error, never the booked figure', async () => {
    fairsRead.mockResolvedValue({ ok: false, reason: 'boom' });
    const get = harness(world());
    for (const path of [`/dept?d=exhibition${RANGE}`, `/all?dbasis=performance${RANGE}`, `/lines?view=dept&d=exhibition&block=expenses&keys=900-B003${RANGE}`]) {
      const r = await get(path);
      expect([r.status, r.body.reason], path).toEqual([500, 'boom']);
    }
  });
});

describe('the booth set up as booked', () => {
  test("Actual: every bill in its month and department, last month's amount where nothing is recorded; the fairs are not read", async () => {
    const get = harness(world());
    const page = (await get(`/dept?d=exhibition&dbasis=actual${RANGE}`)).body;
    expect(leaf(page.tree.expenses, '900-B003').cells).toEqual({ '2026-09': 100_000, '2026-10': 200_000, '2026-11': 118_300, '2026-12': 118_300 });
    expect(page.estimated['900-B003']).toEqual({ '2026-12': 118_300 });
    expect(page.boothSetup).toBeNull();
    const ga = (await get(`/dept?d=ga&dbasis=actual${RANGE}`)).body;
    expect(leaf(ga.tree.expenses, '900-E011').cells).toEqual({ '2026-10': 4_000 });
    expect((await get(`/all?dbasis=actual${RANGE}`)).body.boothSetup).toBeNull();
    expect((await get(`/lines?view=dept&d=exhibition&dbasis=actual&block=expenses&keys=900-B003&from=2026-11-01&to=2026-11-30`)).body.totalSen).toBe(118_300);
    expect(fairsRead).not.toHaveBeenCalled();
  });

  test('a company selling in its showroom, and one with no set up account on the chart: as booked', async () => {
    const shop = harness(world({ acc_department_settings: [{ company_id: CO, plan: { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom', operation: 'showroom', logistics: 'showroom' } } }] }));
    const page = (await shop(`/dept?d=showroom&dbasis=performance${RANGE}`)).body;
    expect(sum(leaf(page.tree.expenses, '900-B003').cells)).toBe(100_000 + 200_000 + 118_300 + 118_300);
    expect(page.boothSetup).toBeNull();
    const plain = (await harness(unmapped())(`/dept?d=exhibition&dbasis=performance${RANGE}`)).body;
    expect([sum(leaf(plain.tree.expenses, '900-B003').cells), plain.boothSetup]).toEqual([536_600, null]);
    expect(fairsRead).not.toHaveBeenCalled();
  });

  test("the Forecast's 3-month averages, where the fairs stand in for the set up accounts already: the fairs are not read again", async () => {
    const r = await harness(world())('/forecast');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.departments).not.toBeNull();
    expect(fairsRead).not.toHaveBeenCalled();
  });
});
