/* A company that sells in its showrooms: its P&L by showroom, in Performance, through the
   handlers over the fake-PostgREST harness (owner 2026-12-16: 「showroom PNL 我要可以单看一个
   showroom，或多个showroom」, 「penang fair 算exhibition吧？」). The rules are
   scm/lib/department-showrooms.test.ts, Actual departmentShowroomsActual.test.ts; pinned here, with
   made-up figures and names:
     • an Exhibition for the fairs, and the showrooms named; a company selling at fairs and one with
       no Showroom project are as they were;
     • Exhibition, the Showroom and G&A add up to what the company made before they were told
       apart, the showrooms add up to the Showroom, each figure opens to lines adding up to it,
       All's too, sales and cost of sales to the orders of the place (owner 2026-12-30);
     • the rent account's showroom: Finance's right, checked, saved whole, read back;
     • operating and logistics at the month's rate of each place's own sales, a second rate for the
       whole of a month above an amount (owner 2026-12-29), in place of their bills;
     • the Forecast P&L's Performance by place (owner 2026-12-28): each column's averages are the
       pages' own figures over the 3 months, its orders on their products' accounts, and what may
       be typed for a place;
     • nothing of another company's is read; the projects unreachable is an error, not a guess. */

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import {
  departmentLinesHandler, departmentViewHandler, departmentsAllHandler, departmentsPlanHandler, saveShowroomAccountsHandler,
} from '../src/scm/routes/acc-departments';
import { forecastDepartmentsHandler } from '../src/scm/routes/accounting-forecast';
import { forecastTypedPutHandler } from '../src/scm/routes/accounting-forecast-performance';
import { placeMonthFigures } from '../src/scm/shared/forecast-places';
import { NO_PURCHASES } from '../src/scm/shared/forecast-pnl';
import { loadFairSetup } from '../src/scm/lib/forecast-fairs';
import { readPlaceSales } from '../src/scm/lib/forecast-place-orders';
import { loadForecastAccounts } from '../src/scm/routes/accounting-forecast';
import { openAll } from './lib/departmentFigures';

const CO = 2;
const SHOP_PLAN = { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom', operation: 'showroom', logistics: 'showroom' } };
const account = (account_code: string, account_name: string, section: string, department_row: string | null = null): Row => ({
  company_id: CO, account_code, account_name, section, is_active: true, parent_code: null,
  account_type: section === 'SALES' || section === 'OTHER INCOMES' ? 'INCOME' : 'EXPENSE', logistics_row: null, department_row,
});
const ACCOUNTS: Row[] = [
  account('500-0000', 'SALES', 'SALES'), account('599-0000', 'SUNDRY INCOME', 'OTHER INCOMES'),
  account('900-A001', 'ADVERTISEMENT', 'EXPENSES', 'showroom'), account('900-B001', 'BOOTH SET UP', 'EXPENSES', 'exhibition'),
  account('900-P001', 'PRINTING', 'EXPENSES', 'ga'), account('900-R001', 'RENT - STORE EAST', 'EXPENSES', 'showroom'),
  account('900-S100', 'STAFF SALARIES & OVERTIME', 'EXPENSES'), account('900-T009', 'TERMINAL CHARGES', 'EXPENSES', 'showroom'),
  account('900-U001', 'UNPLACED', 'EXPENSES'), account('950-0000', 'TAXATION', 'TAXATION', 'ga'),
];
const gl = (line_id: string, account_code: string, entry_date: string, debit_sen: number, credit_sen = 0, over: Row = {}): Row => ({
  company_id: CO, line_id, account_code, account_name: null, account_type: account_code < '600' ? 'INCOME' : 'EXPENSE', debit_sen, credit_sen, entry_date,
  posted: true, reversed: false, reversed_by_je: null, opening: false, notes: null, je_no: `JE-${line_id}`, source_type: 'MANUAL', source_doc_no: null, ...over,
});
const fee = (line_id: string, day: string, sen: number, source_doc_no: string): Row => gl(line_id, '900-T009', day, sen, 0, { source_type: 'SETTLEMENT', source_doc_no });

/* Store East is project 10, Store West 11 (from 1 October), the fair 20. */
const LEDGER: Row[] = [
  gl('sales', '500-0000', '2026-09-30', 0, 9_000_000),
  gl('rent-sep', '900-R001', '2026-09-07', 450_000), gl('rent-oct', '900-R001', '2026-10-07', 450_000),
  gl('ad-east', '900-A001', '2026-09-10', 12_000), gl('ad-west', '900-A001', '2026-10-10', 7_000), gl('ad-none', '900-A001', '2026-09-12', 3_000),
  /* October moves a cost from no showroom to Store West: the account comes to nothing but for the ad. */
  gl('moved-in', '900-U001', '2026-10-31', 2_500), gl('moved-out', '900-U001', '2026-10-31', 0, 2_500),
  gl('swap-in', '900-B001', '2026-09-20', 1_100), gl('swap-out', '900-B001', '2026-09-20', 0, 1_100),
  gl('booth', '900-B001', '2026-10-03', 80_000), gl('booth-untagged', '900-B001', '2026-10-04', 900),
  gl('print-fair', '900-P001', '2026-10-05', 640), gl('print', '900-P001', '2026-10-06', 5_000),
  gl('pay-fin', '900-S100', '2026-09-30', 40_000, 0, { notes: "FINANCE - SALARY - SEP'26" }), gl('pay-fair', '900-S100', '2026-10-31', 15_000, 0, { notes: 'FAIR TEAM SALARY' }),
  gl('pay-shop', '900-S100', '2026-09-30', 60_000, 0, { notes: "GROSS SALARY - SEP'26" }),
  fee('fee-east', '2026-09-15', 910, 'SETTLE-1'), fee('fee-fair', '2026-10-04', 820, 'SETTLE-2'), fee('fee-both', '2026-10-05', 730, 'SETTLE-3'),
  fee('fee-held', '2026-10-06', 640, 'SETTLEAT-7-FEE'), fee('fee-month', '2026-10-31', 5_400, 'SETTLECHARGE-9'), fee('fee-lost', '2026-10-30', 111, 'SETTLE-4'),
  gl('income-east', '599-0000', '2026-09-18', 0, 2_000), gl('income', '599-0000', '2026-09-19', 0, 300), gl('tax', '950-0000', '2026-10-31', 1_000),
  gl('other-co', '900-A001', '2026-09-10', 999_999, 0, { company_id: 1 }),
];
const TAGS: Record<string, number> = { 'ad-east': 10, 'ad-west': 11, 'moved-in': 11, 'swap-in': 10, booth: 20, 'print-fair': 20, 'pay-fair': 20, 'income-east': 10 };
const order = (doc_no: string, so_date: string, venue: string | null, sen: number, project_id: number | null = null, over: Row = {}) => ({ doc_no, so_date, venue, sen, project_id, over });
const ORDERS = [
  order('SO-E1', '2026-09-05', 'Store East', 1_000_001), order('SO-E2', '2026-10-06', 'old east', 2_000_000), order('SO-W1', '2026-10-07', 'Store West', 750_000),
  order('SO-F1', '2026-10-03', 'Store East', 3_000_000, 20), order('SO-F2', '2026-10-04', 'Fair Hall', 500_000), order('SO-X1', '2026-10-20', 'Fair Hall', 40_000),
  order('SO-Z', '2026-10-05', 'Store East', 999_000, null, { status: 'CANCELLED' }),
];
/* No operating and logistics rate: the bills as booked, but for the tests of the rate. */
const AS_BOOKED = { company_id: CO, performance_opex_rate_bp: 0, performance_opex_account: '900-O001', performance_opex_also: [] };
const world = (over: Record<string, Row[]> = {}) => fakeSb({
  accounts: ACCOUNTS.map((r) => ({ ...r })), v_gl_entries: LEDGER.map((r) => ({ ...r })),
  acc_report_layouts: [], inventory_movements: [], warehouses: [], acc_account_roles: [], journal_entries: [], acc_company_settings: [AS_BOOKED], item_groups: [],
  acc_department_settings: [{ company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: SHOP_PLAN, showroom_accounts: { '900-R001': 10 } }], acc_logistics_settings: [],
  journal_entry_lines: LEDGER.map((l) => ({ id: l.line_id, company_id: l.company_id, project_id: TAGS[String(l.line_id)] ?? null })),
  acc_settlement_matches: [
    { id: 1, company_id: CO, settlement_row_id: 1, doc_no: 'SO-E1' }, { id: 2, company_id: CO, settlement_row_id: 2, doc_no: 'SO-F1' },
    { id: 3, company_id: CO, settlement_row_id: 3, doc_no: 'SO-F1' }, { id: 4, company_id: CO, settlement_row_id: 3, doc_no: 'SO-E2' },
    { id: 5, company_id: CO, settlement_row_id: 4, doc_no: 'SO-GONE' }, { id: 6, company_id: 1, settlement_row_id: 1, doc_no: 'SO-F1' },
  ],
  acc_money_at_company: [{ id: 7, company_id: CO, doc_no: 'SO-W1' }, { id: 7, company_id: 1, doc_no: 'SO-F1' }],
  mfg_sales_orders: [
    ...ORDERS.map((o) => ({ company_id: CO, doc_no: o.doc_no, so_date: o.so_date, venue: o.venue, project_id: o.project_id, status: 'CONFIRMED', delivery_fee_sen: 0, ...o.over })),
    { company_id: 1, doc_no: 'SO-OTHER', so_date: '2026-10-06', venue: 'Store East', project_id: null, status: 'CONFIRMED', delivery_fee_sen: 0 },
  ],
  mfg_sales_order_items: ORDERS.map((o) => ({
    company_id: CO, doc_no: o.doc_no, item_group: o.doc_no === 'SO-W1' ? 'BEDFRAME' : 'SOFA', item_code: 'X-1', qty: 1, total_sen: o.sen, unit_cost_sen: 0, line_cost_sen: Math.round(o.sen / 2), cancelled: false,
  })),
  ...over,
});

const SHOWROOMS = [
  { id: 10, companyid: CO, venue: 'Store East', startdate: '2026-06-01', enddate: null, live: 1 },
  { id: 11, companyid: CO, venue: 'Store West', startdate: '2026-10-01', enddate: null, live: 1 },
];
/** The projects the handlers read through env.DB: the showrooms, their former names, the fairs. */
function projectsDb(showrooms: Row[] = SHOWROOMS, fairEnds = '2026-10-05') {
  const asked: string[] = [];
  const all = async (sql: string, binds: unknown[]) => {
    asked.push(sql);
    if (sql.includes('project_venue_former_names')) return { results: [{ companyid: CO, former: 'Old East', current: 'Store East' }] };
    if (sql.includes('p.company_id = ?')) return { results: binds[0] === CO ? showrooms : [] };
    if (sql.includes(`p.company_id = ${CO}`)) return { results: [{ id: 20, venue: 'Fair Hall', start_date: '2026-10-01', end_date: fairEnds, status: 'confirmed' }] };
    throw new Error(`not the company's: ${sql}`);
  };
  return { asked, prepare: (sql: string) => ({ bind: (...binds: unknown[]) => ({ all: () => all(sql, binds) }) }) };
}

function harness(sb: ReturnType<typeof world>, db: unknown = projectsDb(), perms: string[] = ['scm.payment_voucher.post']) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { id: 7, name: 'Finance', permissions_set: perms } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.get('/plan', departmentsPlanHandler as never);
  app.get('/dept', departmentViewHandler as never);
  app.get('/all', departmentsAllHandler as never);
  app.get('/lines', departmentLinesHandler as never);
  app.put('/showroom-accounts', saveShowroomAccountsHandler as never);
  app.get('/forecast/departments', forecastDepartmentsHandler as never);
  app.put('/forecast/performance', forecastTypedPutHandler as never);
  const env = db === null ? {} : { DB: db };
  const read = async (r: Response) => ({ status: r.status, body: await r.json() as any });
  const send = async (path: string, body: unknown) => read(await app.request(path, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, env));
  return {
    get: async (path: string) => read(await app.request(path, undefined, env)),
    put: (body: unknown) => send('/showroom-accounts', body),
    type: (body: unknown) => send('/forecast/performance', body),
  };
}

const RANGE = '&from=2026-09-01&to=2026-10-31';
const MONTHS = ['2026-09', '2026-10'];
const BLOCKS = ['tradingIncome', 'costOfSales', 'otherIncome', 'expenses', 'taxation'] as const;
const FIGURES = ['salesSen', 'costOfSalesSen', 'grossSen', 'otherIncomeSen', 'expensesSen', 'taxationSen', 'betweenSen', 'netSen'] as const;
const leaves = (ns: any[]): any[] => ns.flatMap((n: any) => ((n.children ?? []).length > 0 ? leaves(n.children) : [n]));
const cellsOf = (tree: any[], code: string): Record<string, number> => leaves(tree).find((n: any) => n.code === code)?.cells ?? {};
const netOf = (months: any[]): number => months.reduce((a: number, m: any) => a + m.netSen, 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-02-10T04:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('the departments of a company selling in its showrooms', () => {
  test('Exhibition in front, the showrooms named', async () => {
    const h = harness(world());
    const perf = (await h.get('/plan?dbasis=performance')).body;
    expect(perf.departments.map((d: any) => [d.key, d.label, d.view])).toEqual([['exhibition', 'Exhibition', 'dept'], ['showroom', 'Showroom', 'dept'], ['ga', 'G&A', 'ga']]);
    expect([perf.selling, perf.showrooms]).toEqual(['showroom', [{ key: '10', label: 'Store East' }, { key: '11', label: 'Store West' }, { key: 'others', label: 'Others' }]]);
    expect((await h.get('/plan')).body).toEqual(perf);
    expect((await h.get('/plan?dbasis=books')).body.error).toBe('bad_basis');
    expect((await h.get(`/dept?d=logistics${RANGE}`)).body.error).toBe('bad_department');
  });

  test('a company with no Showroom project keeps one Showroom; the projects unreachable is an error', async () => {
    const h = harness(world(), projectsDb([]));
    expect((await h.get('/plan?dbasis=performance')).body.showrooms).toBeNull();
    const page = (await h.get(`/dept?d=showroom${RANGE}`)).body;
    expect([page.showrooms, cellsOf(page.tree.expenses, '900-B001')]).toEqual([null, { '2026-10': 80_900 }]);
    const cut = await harness(world(), null).get(`/dept?d=showroom${RANGE}`);
    expect([cut.status, cut.body.message]).toEqual([500, 'The showrooms could not be read — try again.']);
  });
});

describe('Performance, the showrooms told apart', () => {
  const pageOf = async (h: ReturnType<typeof harness>, d: string, range = RANGE) => (await h.get(`/dept?d=${d}${range}`)).body;

  test('each order where it was sold, each cost where it is written; what names no place in Others', async () => {
    const h = harness(world());
    const shop = await pageOf(h, 'showroom');
    const s = shop.showrooms;
    const sales = (unit: string) => s.perMonth.filter((m: any) => m.unit === unit).map((m: any) => m.salesSen);
    expect([sales('10'), sales('11'), sales('others')]).toEqual([[1_000_001, 2_000_000], [0, 750_000], [0, 40_000]]);
    expect(cellsOf(s.tree.expenses, '900-R001')).toEqual({ '10|2026-09': 450_000, '10|2026-10': 450_000 });
    expect(cellsOf(s.tree.expenses, '900-A001')).toEqual({ '10|2026-09': 12_000, '11|2026-10': 7_000, 'others|2026-09': 3_000 });
    expect(cellsOf(s.tree.expenses, '900-U001')).toEqual({ '11|2026-10': 2_500 });
    expect(cellsOf(s.tree.expenses, '900-B001')).toEqual({ '10|2026-09': 1_100, 'others|2026-09': -1_100, 'others|2026-10': 900 });
    expect(cellsOf(s.tree.expenses, '900-T009')).toEqual({ '10|2026-09': 910, '11|2026-10': 640, 'others|2026-10': 730 + 5_400 + 111 });
    expect(cellsOf(s.tree.otherIncome, '599-0000')).toEqual({ '10|2026-09': 2_000 });
    expect(s.accounts).toEqual([{ code: '900-R001', name: 'RENT - STORE EAST', showroom: '10' }]);
    expect([shop.commissionBills, shop.merchandiseAccounts]).toEqual([false, []]);

    const fair = await pageOf(h, 'exhibition');
    expect([fair.label, fair.selling, fair.showrooms, fair.rebateRules, fair.commissionStandIn]).toEqual(['Exhibition', 'exhibition', null, null, null]);
    expect(fair.perMonth.map((m: any) => m.salesSen)).toEqual([0, 3_500_000]);
    expect(Object.fromEntries(leaves(fair.tree.expenses).map((n: any) => [n.code, n.cells]))).toEqual({
      '900-B001': { '2026-10': 80_000 }, '900-P001': { '2026-10': 640 }, '900-S100': { '2026-10': 15_000 }, '900-T009': { '2026-10': 820 },
    });
    const ga = await pageOf(h, 'ga');
    expect(cellsOf(ga.tree.expenses, '900-P001')).toEqual({ '2026-10': 5_000 });
    expect(ga.teams.map((t: any) => [t.team, t.sen ?? t.cells])).toHaveLength(1);
  });

  test('each place pays G&A on its own sales, together what the company pays', async () => {
    const h = harness(world());
    const [fair, shop, ga] = [await pageOf(h, 'exhibition'), await pageOf(h, 'showroom'), await pageOf(h, 'ga')];
    const charge = (page: any) => page.between.find((n: any) => n.id === 'charge:ga')!.cells as Record<string, number>;
    expect(charge(fair)).toEqual({ '2026-10': -280_000 });
    expect(charge(shop)).toEqual({ '2026-09': -80_000, '2026-10': -223_200 });
    expect(charge(ga)).toEqual({ '2026-09': 80_000, '2026-10': 503_200 });
    expect(shop.showrooms.between[0].cells).toEqual({ '10|2026-09': -80_000, '10|2026-10': -160_000, '11|2026-10': -60_000, 'others|2026-10': -3_200 });
    expect([fair, shop].map((p) => p.betweenRows.map((r: any) => [r.id, r.payer, r.payee]))).toEqual([[['charge:ga', 'exhibition', 'ga']], [['charge:ga', 'showroom', 'ga']]]);
    expect(fair.perMonth.map((m: any) => m.baseSen)).toEqual([0, 3_500_000]);
  });

  test('the showrooms add up to the Showroom; with Exhibition, G&A and no department, to the company as before', async () => {
    const h = harness(world());
    const before = harness(world(), projectsDb([]));
    const all = (await h.get(`/all?dbasis=performance${RANGE}`)).body;
    const was = (await before.get(`/all?dbasis=performance${RANGE}`)).body;
    expect(all.columns.map((c: any) => c.key)).toEqual(['exhibition', 'showroom', 'ga', 'none']);
    expect(all.totals.total).toEqual(was.totals.total);
    for (const block of BLOCKS) {
      const totals = (a: any) => leaves(a.blocks[block]).filter((n: any) => n.cells.total).map((n: any) => [n.id, n.cells.total]);
      expect(totals(all), block).toEqual(totals(was));
    }
    const shop = await pageOf(h, 'showroom');
    for (const d of ['exhibition', 'showroom', 'ga']) expect(netOf((await pageOf(h, d)).perMonth), d).toBe(all.totals[d].netProfitSen);
    for (const m of shop.perMonth) {
      const own = shop.showrooms.perMonth.filter((x: any) => x.month === m.month);
      expect(own).toHaveLength(3);
      for (const k of FIGURES) expect(own.reduce((a: number, x: any) => a + x[k], 0), `${m.month} ${k}`).toBe(m[k]);
    }
    const { opened, wrong } = await openAll(h.get, '/lines', all, RANGE);
    expect(wrong).toEqual([]);
    expect(opened).toBeGreaterThan(30);
  });

  test('every figure opens to its lines: a showroom, several, the Showroom, Exhibition', async () => {
    const h = harness(world());
    const shop = await pageOf(h, 'showroom');
    const range = (m: string) => `&from=${m}-01&to=${m === '2026-09' ? '2026-09-30' : '2026-10-31'}`;
    let checked = 0;
    for (const block of BLOCKS) {
      for (const n of leaves(shop.showrooms.tree[block])) {
        for (const pick of [['10'], ['11'], ['others'], ['10', 'others'], ['10', '11', 'others']]) {
          for (const m of MONTHS) {
            const { body } = await h.get(`/lines?view=dept&d=showroom&showrooms=${pick.join(',')}&block=${block}&keys=${n.key ?? n.code}${range(m)}`);
            const want = pick.reduce((a, u) => a + (n.cells[`${u}|${m}`] ?? 0), 0);
            expect(body.totalSen, `${n.code} ${pick.join('+')} ${m}`).toBe(want);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
    const moved = (await h.get(`/lines?view=dept&d=showroom&showrooms=10&block=expenses&keys=900-B001${RANGE}`)).body;
    expect(moved.lines.map((l: any) => [l.id, l.sen])).toEqual([['swap-in', 1_100]]);
    for (const d of ['exhibition', 'ga']) {
      const page = await pageOf(h, d);
      for (const n of leaves(page.tree.expenses).filter((x: any) => !String(x.key ?? '').startsWith('team:'))) {
        expect((await h.get(`/lines?view=${d === 'ga' ? 'ga' : 'dept'}&d=${d}&block=expenses&keys=${n.key ?? n.code}${RANGE}`)).body.totalSen, `${d} ${n.code}`).toBe(n.amountSen);
      }
    }
    const sold = async (q: string) => (await h.get(`/lines?view=dept&${q}&block=tradingIncome&keys=order:sofa,order:bedframe${RANGE}`)).body.lines.map((l: any) => [l.doc, l.dept, l.sen]);
    expect(await sold('d=exhibition')).toEqual([['SO-F1', 'exhibition', 3_000_000], ['SO-F2', 'exhibition', 500_000]]);
    expect(await sold('d=showroom&showrooms=10')).toEqual([['SO-E1', 'showroom', 1_000_001], ['SO-E2', 'showroom', 2_000_000]]);
    expect(await sold('d=showroom&showrooms=11,others')).toEqual([['SO-W1', 'showroom', 750_000], ['SO-X1', 'showroom', 40_000]]);
    expect((await h.get(`/lines?view=dept&d=showroom&showrooms=99&block=expenses&keys=900-A001${RANGE}`)).body.error).toBe('bad_showroom');
  });

  test("a sales or cost line of G&A's stays G&A's whatever project is on it, opening to the same figure: on orders a place's are its orders' own", async () => {
    const goods = [gl('samples', '601-0009', '2026-10-08', 4_000), gl('samples-east', '601-0009', '2026-10-09', 600)];
    const h = harness(world({
      accounts: [...ACCOUNTS, account('601-0009', 'SAMPLES', 'COST OF GOODS SOLD', 'ga')], v_gl_entries: [...LEDGER, ...goods],
      journal_entry_lines: [...LEDGER, ...goods].map((l) => ({ id: l.line_id, company_id: CO, project_id: l.line_id === 'samples-east' ? 10 : TAGS[String(l.line_id)] ?? null })),
    }));
    expect(cellsOf((await pageOf(h, 'ga')).tree.costOfSales, '601-0009')).toEqual({ '2026-10': 4_600 });
    const { body } = await h.get(`/lines?view=ga&d=ga&block=costOfSales&keys=601-0009${RANGE}`);
    expect([body.totalSen, body.lines.map((l: any) => l.id).sort()]).toEqual([4_600, ['samples', 'samples-east']]);
    const all = (await h.get(`/all?dbasis=performance${RANGE}`)).body;
    expect(cellsOf(all.blocks.costOfSales, '601-0009')).toEqual({ ga: 4_600, total: 4_600 });
    expect((await openAll(h.get, '/lines', all, RANGE)).wrong).toEqual([]);
  });

  test("a cost not recorded yet stands at last month's amount where last month's lines were, a fair's while one is on", async () => {
    vi.setSystemTime(new Date('2026-11-10T04:00:00Z'));
    const books = { acc_company_settings: [{ ...AS_BOOKED, books_start_date: '2026-09-01' }] };
    const h = harness(world(books), projectsDb(SHOWROOMS, '2026-11-20'));
    const nov = '&from=2026-11-01&to=2026-11-30';
    const shop = await pageOf(h, 'showroom', nov);
    expect(cellsOf(shop.showrooms.tree.expenses, '900-R001')).toEqual({ '10|2026-11': 450_000 });
    expect(shop.showrooms.estimated['900-R001']).toEqual({ '10|2026-11': 450_000 });
    expect(shop.showrooms.estimated['900-A001']).toEqual({ '11|2026-11': 7_000 });
    expect(shop.showrooms.estimated['900-T009']).toEqual({ '11|2026-11': 640, 'others|2026-11': 730 + 5_400 + 111 });
    expect((await pageOf(h, 'exhibition', nov)).estimated).toEqual({ '900-S100': { '2026-11': 15_000 }, '900-T009': { '2026-11': 820 } });
    const over = harness(world(books));
    expect((await pageOf(over, 'exhibition', nov)).estimated).toEqual({});
    expect((await pageOf(over, 'showroom', nov)).showrooms.estimated).toMatchObject({ '900-S100': { 'others|2026-11': 15_000 }, '900-T009': { '11|2026-11': 640, 'others|2026-11': 730 + 5_400 + 111 + 820 } });
    const all = (await h.get(`/all?dbasis=performance${nov}`)).body;
    expect(all.totals.total).toEqual((await harness(world(books), projectsDb([])).get(`/all?dbasis=performance${nov}`)).body.totals.total);
    expect((await openAll(h.get, '/lines', all, nov)).wrong).toEqual([]);
  });

  test('merchandise stands in place of the terminal charges in each place, at the rate of its own sales', async () => {
    const charges = { merchandise: ['900-T009'], merchandiseBp: 200 };
    const h = harness(world({ acc_department_settings: [{ company_id: CO, ga_share_bp: 800, plan: SHOP_PLAN, charges }] }));
    const [fair, shop] = [await pageOf(h, 'exhibition'), await pageOf(h, 'showroom')];
    expect(cellsOf(fair.tree.expenses, '900-T009')).toEqual({ '2026-10': 70_000 });
    expect(cellsOf(shop.tree.expenses, '900-T009')).toEqual({ '2026-09': 20_000, '2026-10': 55_800 });
    expect(cellsOf(shop.showrooms.tree.expenses, '900-T009')).toEqual({ '10|2026-09': 20_000, '10|2026-10': 40_000, '11|2026-10': 15_000, 'others|2026-10': 800 });
    const lines = async (q: string) => (await h.get(`/lines?view=dept&${q}&block=expenses&keys=900-T009${RANGE}`)).body.totalSen;
    expect([await lines('d=exhibition'), await lines('d=showroom'), await lines('d=showroom&showrooms=10,others')]).toEqual([70_000, 75_800, 60_800]);
    expect((await openAll(h.get, '/lines', (await h.get(`/all?dbasis=performance${RANGE}`)).body, RANGE)).wrong).toEqual([]);
  });

  test("every read is the company's own", async () => {
    const db = projectsDb();
    await harness(world(), db).get(`/dept?d=showroom${RANGE}`);
    expect(db.asked).toHaveLength(3);
    const decoys = world({ acc_settlement_matches: [{ id: 9, company_id: 1, settlement_row_id: 1, doc_no: 'SO-E1' }] });
    expect(cellsOf((await pageOf(harness(decoys), 'showroom')).showrooms.tree.expenses, '900-T009')['others|2026-09']).toBe(910);
  });
});

describe("operating and logistics at the month's rate (owner 2026-12-29: 「应该不是用actual的吧，应该是用percentage的16%， above 400k 14%」)", () => {
  /* The company sells 10,000.01 in September and 62,900.00 in October: under the made-up 50,000 and above it. */
  const ABOVE = { performance_opex_above_sen: 5_000_000, performance_opex_above_rate_bp: 1400 };
  const RATE = { company_id: CO, performance_opex_rate_bp: 1600, performance_opex_account: '900-O001', performance_opex_also: ['900-T004'], ...ABOVE };
  const under = (code: string, name: string, over: Row): Row => ({ ...account(code, name, 'EXPENSES'), parent_code: '900-T004', ...over });
  const CHART = [
    ...ACCOUNTS, account('900-O001', 'OPERATING EXPENSE', 'EXPENSES', 'operation'), account('900-T004', 'TRANSPORT', 'EXPENSES'), account('900-T008', 'TRANSPORT - OTHERS', 'EXPENSES', 'ga'),
    under('900-T005', 'TRANSPORT (KL)', { logistics_row: 'outsource_kl' }), under('900-T030', 'TRANSPORT FAIR', { department_row: 'exhibition' }), under('900-T099', 'TRANSPORT (NEW)', {}),
  ];
  const BILLS = [
    gl('op-sep', '900-O001', '2026-09-30', 77_000), gl('op-oct', '900-O001', '2026-10-31', 123_000), gl('kl', '900-T005', '2026-10-20', 4_500), gl('kl-east', '900-T005', '2026-10-21', 600),
    gl('fair-lorry', '900-T030', '2026-10-02', 8_000), gl('gifts', '900-T008', '2026-10-13', 700), gl('new-lorry', '900-T099', '2026-10-14', 300),
  ];
  const billed = (settings: Row) => world({
    accounts: CHART.map((r) => ({ ...r })), v_gl_entries: [...LEDGER, ...BILLS].map((r) => ({ ...r })), acc_company_settings: [settings],
    journal_entry_lines: [...LEDGER, ...BILLS].map((l) => ({ id: l.line_id, company_id: l.company_id, project_id: { ...TAGS, 'kl-east': 10, 'fair-lorry': 20 }[String(l.line_id)] ?? null })),
  });
  const shopWith = (settings: Row) => harness(billed(settings));
  const pageOf = async (h: ReturnType<typeof harness>, d: string) => (await h.get(`/dept?d=${d}${RANGE}`)).body;
  const allOf = async (h: ReturnType<typeof harness>) => (await h.get(`/all?dbasis=performance${RANGE}`)).body;
  const EAST = { '10|2026-09': 160_000, '10|2026-10': 280_000 };

  test('each place pays the month’s rate of its own sales, on the one line; the bills leave every column, what the chart gives another department stays', async () => {
    const h = shopWith(RATE);
    const [fair, shop, ga] = [await pageOf(h, 'exhibition'), await pageOf(h, 'showroom'), await pageOf(h, 'ga')];
    expect(cellsOf(shop.showrooms.tree.expenses, '900-O001')).toEqual({ ...EAST, '11|2026-10': 105_000, 'others|2026-10': 5_600 });
    expect([cellsOf(shop.tree.expenses, '900-O001'), cellsOf(fair.tree.expenses, '900-O001')]).toEqual([{ '2026-09': 160_000, '2026-10': 390_600 }, { '2026-10': 490_000 }]);
    const labels = [shop.showrooms, shop, fair].map((p) => leaves(p.tree.expenses).find((n: any) => n.code === '900-O001').label);
    expect(labels).toEqual(Array(3).fill('Operating & logistics — 16%, above 50k 14%'));
    for (const page of [shop.showrooms, shop, fair, ga]) expect(leaves(page.tree.expenses).filter((n: any) => ['900-T005', '900-T099'].includes(n.code))).toEqual([]);
    expect([cellsOf(fair.tree.expenses, '900-T030'), cellsOf(ga.tree.expenses, '900-T008'), cellsOf(ga.tree.expenses, '900-O001')]).toEqual([{ '2026-10': 8_000 }, { '2026-10': 700 }, {}]);
    const said = { rateBp: 1_600, above: { sen: 5_000_000, bp: 1_400 }, accounts: ['900-O001', '900-T004'] };
    expect([shop.operating, fair.operating, ga.operating, (await allOf(h)).operating]).toEqual([said, said, null, said]);
  });

  test('the places add up to the Showroom, the columns to the company: 16% of September, 14% of October, over what it made without them', async () => {
    const h = shopWith(RATE);
    const [all, booked] = [await allOf(h), await allOf(shopWith(AS_BOOKED))];
    const paid = 160_000 + 880_600;
    expect(leaves(all.blocks.expenses).find((n: any) => n.code === '900-O001').cells).toEqual({ exhibition: 490_000, showroom: 550_600, total: paid });
    expect(all.totals.total.netProfitSen).toBe(booked.totals.total.netProfitSen + 77_000 + 123_000 + 4_500 + 600 + 300 - paid);
    expect([all, booked].map((a) => a.unassigned.lines.map((l: any) => l.code))).toEqual([['900-U001'], ['900-T099', '900-U001']]);
    for (const d of ['exhibition', 'showroom', 'ga']) expect(netOf((await pageOf(h, d)).perMonth), d).toBe(all.totals[d].netProfitSen);
    const shop = await pageOf(h, 'showroom');
    for (const m of shop.perMonth) {
      const own = shop.showrooms.perMonth.filter((x: any) => x.month === m.month);
      for (const k of FIGURES) expect(own.reduce((a: number, x: any) => a + x[k], 0), `${m.month} ${k}`).toBe(m[k]);
    }
  });

  test('a figure opens to its working, month by month, adding up to it; a covered bill opens nowhere', async () => {
    const h = shopWith(RATE);
    const lines = async (q: string) => (await h.get(`/lines?view=dept&${q}&block=expenses${RANGE}`)).body;
    const east = await lines('d=showroom&showrooms=10&keys=900-O001');
    expect(east.lines.map((l: any) => [l.id, l.sen, l.source, l.text])).toEqual([
      ['rate:900-O001:2026-09', 160_000, 'rate', '16% of sales excluding service, RM 10,000.01'],
      ['rate:900-O001:2026-10', 280_000, 'rate', '14% of sales excluding service, RM 20,000.00 (the company sold RM 62,900.00 that month, above RM 50,000)'],
    ]);
    const sums = await Promise.all(['d=showroom&showrooms=11', 'd=showroom&showrooms=10,others', 'd=showroom', 'd=exhibition'].map(async (q) => (await lines(`${q}&keys=900-O001`)).totalSen));
    expect(sums).toEqual([105_000, 445_600, 550_600, 490_000]);
    for (const q of ['d=showroom', 'd=exhibition', 'd=showroom&showrooms=10']) expect((await lines(`${q}&keys=900-T005`)).lines, q).toEqual([]);
    const ga = (await h.get(`/lines?view=ga&d=ga&block=expenses&keys=900-O001,900-T008${RANGE}`)).body;
    expect(ga.lines.map((l: any) => l.id)).toEqual(['gifts']);
    const total = (await h.get(`/lines?view=all&d=all&block=expenses&keys=900-O001,900-T005${RANGE}`)).body;
    expect(total.lines.map((l: any) => [l.id, l.dept, l.sen])).toEqual([
      ['rate:900-O001:2026-09:showroom', 'showroom', 160_000], ['rate:900-O001:2026-10:exhibition', 'exhibition', 490_000], ['rate:900-O001:2026-10:showroom', 'showroom', 390_600],
    ]);
    expect((await openAll(h.get, '/lines', await allOf(h), RANGE)).wrong).toEqual([]);
  });

  test('one rate whatever the month sold; at 0% the bills stand as booked, where they are written', async () => {
    const one = await pageOf(shopWith({ ...RATE, performance_opex_above_sen: null, performance_opex_above_rate_bp: null }), 'showroom');
    expect([cellsOf(one.showrooms.tree.expenses, '900-O001')['10|2026-10'], one.operating.above]).toEqual([320_000, null]);
    expect(leaves(one.tree.expenses).find((n: any) => n.code === '900-O001').label).toBe('Operating & logistics — 16%');
    const none = await pageOf(shopWith({ ...AS_BOOKED, performance_opex_also: ['900-T004'] }), 'showroom');
    expect(cellsOf(none.showrooms.tree.expenses, '900-O001')).toEqual({ 'others|2026-09': 77_000, 'others|2026-10': 123_000 });
    expect(cellsOf(none.showrooms.tree.expenses, '900-T005')).toEqual({ '10|2026-10': 600, 'others|2026-10': 4_500 });
    expect(none.operating).toEqual({ rateBp: 0, above: null, accounts: ['900-O001', '900-T004'] });
  });

  test('a month with no bill keyed yet takes its rate, not last month’s bill', async () => {
    vi.setSystemTime(new Date('2026-11-10T04:00:00Z'));
    const nov = '&from=2026-11-01&to=2026-11-30';
    const books = { books_start_date: '2026-09-01' };
    const read = async (settings: Row) => (await shopWith({ ...settings, ...books }).get(`/dept?d=showroom${nov}`)).body.showrooms;
    expect([cellsOf((await read(AS_BOOKED)).tree.expenses, '900-O001'), (await read(AS_BOOKED)).estimated['900-O001']]).toEqual([{ 'others|2026-11': 123_000 }, { 'others|2026-11': 123_000 }]);
    const at = await read(RATE);
    expect([cellsOf(at.tree.expenses, '900-O001'), at.estimated['900-O001'], at.estimated['900-T005'], at.estimated['900-R001']]).toEqual([{}, undefined, undefined, { '10|2026-11': 450_000 }]);
  });

  test('the Forecast by place has the account and its rates; nothing charged, none', async () => {
    vi.setSystemTime(new Date('2026-12-10T04:00:00Z'));
    const placesOf = async (settings: Row) => (await shopWith(settings).get('/forecast/departments')).body.departments;
    const d = await placesOf(RATE);
    expect(d.places.opex).toEqual({ code: '900-O001', covers: ['900-T004', '900-T005', '900-T099'], rateBp: 1_600, above: { sen: 5_000_000, bp: 1_400 } });
    expect([d.lines['900-T005'], d.lines['900-T030']]).toEqual([undefined, { exhibition: Math.round(8_000 / 3) }]);
    expect((await placesOf(AS_BOOKED)).places.opex).toBeNull();
  });
});

describe('PUT /departments/showroom-accounts — the accounts kept to one showroom', () => {
  const settings = () => [{ company_id: CO, ga_share_bp: 800, plan: SHOP_PLAN, showroom_accounts: null }];

  test('saved whole and read back: an untagged line of the account counts in that showroom, a tagged one where it is written', async () => {
    const tables = { acc_department_settings: settings() };
    const h = harness(world(tables));
    const before = (await h.get(`/dept?d=showroom${RANGE}`)).body.showrooms;
    expect([before.accounts, cellsOf(before.tree.expenses, '900-R001')]).toEqual([[], { 'others|2026-09': 450_000, 'others|2026-10': 450_000 }]);
    expect((await h.put({ accounts: [{ code: ' 900-r001 ', showroom: '10' }, { code: '900-A001', showroom: 11 }] })).body)
      .toEqual({ ok: true, accounts: [{ code: '900-R001', showroom: '10' }, { code: '900-A001', showroom: '11' }] });
    expect(tables.acc_department_settings[0]).toMatchObject({ showroom_accounts: { '900-R001': 10, '900-A001': 11 }, ga_share_bp: 800 });
    const after = (await h.get(`/dept?d=showroom${RANGE}`)).body.showrooms;
    expect(after.accounts.map((a: any) => [a.code, a.showroom])).toEqual([['900-A001', '11'], ['900-R001', '10']]);
    expect(cellsOf(after.tree.expenses, '900-A001')).toEqual({ '10|2026-09': 12_000, '11|2026-09': 3_000, '11|2026-10': 7_000 });
    expect((await h.put({ accounts: [] })).body).toEqual({ ok: true, accounts: [] });
    expect(tables.acc_department_settings[0]!.showroom_accounts).toBeNull();
  });

  test("Finance's right only; an account of the company's costs or other income, once, a showroom of its own", async () => {
    const h = harness(world({ acc_department_settings: settings() }));
    const refused = async (accounts: unknown) => { const r = await h.put({ accounts }); return [r.status, r.body.error]; };
    expect(await refused('900-R001')).toEqual([400, 'bad_accounts']);
    expect(await refused([{ code: '900-R001', showroom: '10' }, { code: '900-r001', showroom: '11' }])).toEqual([400, 'bad_accounts']);
    expect(await refused([{ code: '500-0000', showroom: '10' }])).toEqual([400, 'unknown_account']);
    expect(await refused([{ code: '900-X999', showroom: '10' }])).toEqual([400, 'unknown_account']);
    for (const showroom of ['20', 'others', '', null]) expect(await refused([{ code: '900-R001', showroom }])).toEqual([400, 'unknown_showroom']);
    expect((await harness(world(), projectsDb(), ['scm.access']).put({ accounts: [] })).status).toBe(403);
    expect((await harness(world(), projectsDb([])).put({ accounts: [{ code: '900-R001', showroom: '10' }] })).body.error).toBe('unknown_showroom');
  });
});

describe("the Forecast P&L's Performance by place (owner 2026-12-28: 「performance 要by each showroom + exhibition， 每个地方的sales 不一样」)", () => {
  const PRODUCTS: Row[] = [
    account('500-0001', 'SALES OF BEDDING', 'SALES'), account('500-0003', 'SALES OF SOFA', 'SALES'), account('509-0000', 'DEPOSITS', 'SALES'),
    account('601-0001', 'PURCHASES OF BEDDING', 'COST OF GOODS SOLD'), account('601-0003', 'PURCHASES OF SOFA', 'COST OF GOODS SOLD'),
  ];
  const bound = (group_code: string, sales_account: string, purchase_account: string): Row => ({ company_id: CO, group_code, sales_account, purchase_account, sales_return_account: null });
  const shop = () => world({
    accounts: [...ACCOUNTS.filter((a) => a.account_code !== '500-0000').map((r) => ({ ...r })), ...PRODUCTS],
    v_gl_entries: LEDGER.map((r) => (r.account_code === '500-0000' ? { ...r, account_code: '500-0003' } : { ...r })),
    acc_item_group_accounts: [
      bound('BEDFRAME', '500-0001', '601-0001'), bound('CARPET', '500-0001', '601-0001'), bound('OTHERS', '599-0000', '601-0001'), bound('SOFA', '500-0003', '601-0003'),
      { ...bound('SOFA', '500-0001', '601-0001'), company_id: 1 },
    ],
  });
  beforeEach(() => { vi.setSystemTime(new Date('2026-12-10T04:00:00Z')); });
  const WINDOW = '&from=2026-09-01&to=2026-11-30';

  test("each column's averages are its own page's figures over the 3 months, the orders on their products' accounts", async () => {
    const h = harness(shop());
    const { status, body } = await h.get('/forecast/departments');
    expect(status, JSON.stringify(body)).toBe(200);
    const d = body.departments;
    expect(d.months).toEqual(['2026-09', '2026-10', '2026-11']);
    expect(d.columns).toEqual([
      { key: 'exhibition', label: 'Exhibition' }, { key: '10', label: 'Store East' }, { key: '11', label: 'Store West' }, { key: 'others', label: 'Others' },
      { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' },
    ]);
    const sofa = { sales: '500-0003', cost: '601-0003' };
    const bedding = { sales: '500-0001', cost: '601-0001' };
    expect(d.places).toEqual({
      sell: ['exhibition', '10', '11'], fairs: 'exhibition', others: 'others', department: 'showroom', service: [],
      groups: { bedframe: bedding, mattress: bedding, sofa, dining: bedding, accessory: bedding, service: bedding, others: bedding },
      opex: null,
    });
    const third = (sen: number) => Math.round(sen / 3);
    expect(d.lines['500-0003']).toEqual({ exhibition: third(3_500_000), 10: third(3_000_001), others: third(40_000) });
    expect(d.lines['601-0003']).toEqual({ exhibition: third(1_750_000), 10: third(1_500_001), others: third(20_000) });
    expect([d.lines['500-0001'], d.lines['601-0001']]).toEqual([{ 11: 250_000 }, { 11: 125_000 }]);

    const expected: Record<string, Record<string, number>> = {};
    const add = (code: string, key: string, sen: number) => { const v = Math.sign(sen) * Math.round(Math.abs(sen) / 3); if (v !== 0) (expected[code] ??= {})[key] = v; };
    const page = (await h.get(`/dept?d=showroom${WINDOW}`)).body.showrooms;
    const all = (await h.get(`/all?dbasis=performance${WINDOW}`)).body;
    for (const block of ['otherIncome', 'expenses', 'taxation'] as const) {
      for (const n of leaves(page.tree[block])) for (const u of ['10', '11', 'others']) add(n.code, u, MONTHS.reduce((sum, m) => sum + (n.cells[`${u}|${m}`] ?? 0), 0));
      for (const n of leaves(all.blocks[block])) for (const k of ['exhibition', 'ga', 'none']) add(n.code, k, n.cells[k] ?? 0);
    }
    const { '500-0001': _a, '500-0003': _b, '601-0001': _c, '601-0003': _d, ...rest } = d.lines;
    expect(rest).toEqual(expected);
    expect(Object.keys(expected).length).toBeGreaterThan(4);
  });

  test("each average is a month's part of the lines it opens: an account's, with its products' orders where it is their sales or cost (owner 2026-12-30)", async () => {
    const h = harness(shop());
    const d = (await h.get('/forecast/departments')).body.departments;
    const lines = async (at: string, block: string, key: string): Promise<number> => (await h.get(`/lines?${at}&dbasis=performance&block=${block}&keys=${key}${WINDOW}`)).body.totalSen;
    const third = (sen: number) => Math.sign(sen) * Math.round(Math.abs(sen) / 3);
    const columnAt = (key: string) => (['10', '11', 'others'].includes(key) ? `view=dept&d=showroom&showrooms=${key}` : key === 'none' ? 'view=all&d=none' : `view=dept&d=${key}`);
    const all = (await h.get(`/all?dbasis=performance${WINDOW}`)).body;
    const blockOf = new Map(BLOCKS.flatMap((b) => leaves(all.blocks[b]).map((n: any) => [n.code, b] as const)));
    let read = 0;
    for (const [code, averages] of Object.entries<Record<string, number>>(d.lines)) {
      const on = Object.entries<{ sales: string; cost: string }>(d.places.groups);
      const [side, block] = on.some(([, g]) => g.sales === code) ? ['sales', 'tradingIncome'] as const : on.some(([, g]) => g.cost === code) ? ['cost', 'costOfSales'] as const : [null, blockOf.get(code)!] as const;
      const keys = [code, ...on.filter(([, g]) => side !== null && g[side] === code).map(([group]) => `order:${group}`)];
      for (const [key, average] of Object.entries(averages)) {
        const parts = await Promise.all(keys.map((k) => lines(columnAt(key), block, k)));
        expect(parts.reduce((x, sen) => x + third(sen), 0), `${code} ${key}`).toBe(average);
        read += 1;
      }
      const whole = await lines('view=all&d=all', block, keys.join(','));
      expect(whole, code).toBe((await Promise.all(d.columns.map((c: any) => lines(columnAt(c.key), block, keys.join(','))))).reduce((x: number, sen: number) => x + sen, 0));
    }
    expect(read).toBeGreaterThan(10);
  });

  test('every place pays G&A its rate; a cost with no average goes where its account does', async () => {
    const d = (await harness(shop()).get('/forecast/departments')).body.departments;
    expect(d.between.map((b: any) => [b.id, b.payer, b.payee, b.bp])).toEqual(['exhibition', '10', '11', 'others'].map((payer) => ['charge:ga', payer, 'ga', 800]));
    expect([d.homes['900-R001'], d.homes['900-A001'], d.homes['900-B001'], d.homes['900-P001'], d.homes['900-U001']]).toEqual(['10', 'others', 'others', 'ga', 'none']);
    expect([d.figures, d.rebates, d.salesShares, d.setupDismantle, d.selling]).toEqual([[], [], {}, null, 'showroom']);
  });

  test("with nothing typed a month's sales are the average month's orders, whole", async () => {
    const sb = shop();
    const { departments: d } = (await harness(sb).get('/forecast/departments')).body;
    const accs = await loadForecastAccounts(sb, CO);
    if (!accs.ok) throw new Error(accs.reason);
    const got = placeMonthFigures({ lines: {}, suppliers: {}, own: {}, typed: {}, auto: true, accounts: accs.accounts, purchases: NO_PURCHASES, d, places: d.places });
    expect(got.total.salesSen).toBe(Math.round(3_500_000 / 3) + Math.round(3_000_001 / 3) + 250_000 + Math.round(40_000 / 3));
    expect(got.departments.reduce((s, x) => s + x.totals.netProfitSen, 0)).toBe(got.total.totals.netProfitSen);
  });

  test("Actual reads each place's sales from the orders alone, the same figures", async () => {
    const sb = shop();
    const { departments: d } = (await harness(sb).get('/forecast/departments')).body;
    const [accs, setup] = await Promise.all([loadForecastAccounts(sb, CO), loadFairSetup(sb, CO)]);
    if (!accs.ok || !setup.ok) throw new Error('the accounts or the setup');
    const window = { from: '2026-09-01', to: '2026-11-30', months: ['2026-09', '2026-10', '2026-11'] };
    const read = (db: unknown) => readPlaceSales({ DB: db }, sb, CO, { bound: setup.groups, accounts: accs.accounts, window });
    expect(await read(projectsDb())).toEqual({ ok: true, averages: { '500-0001': d.lines['500-0001'], '500-0003': d.lines['500-0003'] }, open: [...d.places.sell, d.places.others] });
    expect(await read(projectsDb([]))).toEqual({ ok: true, averages: {}, open: [] });
    expect(await read(null)).toEqual({ ok: false, reason: 'the showrooms: the projects are not reachable from here' });
  });

  test('no Showroom project: no places; the projects unreachable: an error', async () => {
    expect((await harness(shop(), projectsDb([])).get('/forecast/departments')).body).toEqual({ departments: null });
    expect((await harness(shop(), null).get('/forecast/departments')).status).toBe(500);
  });

  describe('what may be typed on it', () => {
    const WRITE = ['scm.payment_voucher.post', 'scm.payment_voucher.write'];
    const typing = (line: string, cells: unknown) => ({ month: '2027-01', line, cells });

    test('sales for a place that sells, any other line for a column or for All departments; a figure taken off anywhere', async () => {
      const ok: Array<[string, Record<string, unknown>]> = [
        ['acc:500-0003', { 10: { amtSen: 9_000_000 }, exhibition: { amtSen: 0 } }], ['acc:601-0003', { all: { bp: 5_000 }, 10: null }], ['acc:900-A001', { others: { bp: 100 }, ga: { amtSen: -5 } }],
        ['acc:950-0000', { none: { amtSen: 9 } }], ['acc:500-0003', { 99: null, others: null }], ['fair:sales', { exhibition: null }],
      ];
      for (const [line, cells] of ok) expect((await harness(shop(), projectsDb(), WRITE).type(typing(line, cells))).status, line).toBe(503);
    });

    test('nothing else', async () => {
      const refused: Array<[string, Record<string, unknown>, RegExp]> = [
        ['acc:900-A001', { showroom: { amtSen: 1 } }, /showroom is not a place/], ['acc:900-A001', { 99: { amtSen: 1 } }, /99 is not a place/],
        ['acc:500-0003', { others: { amtSen: 1 } }, /SALES OF SOFA is typed for Exhibition or a showroom/], ['acc:500-0003', { all: { amtSen: 1 } }, /typed for Exhibition or a showroom/],
        ['acc:500-0003', { 10: { bp: 100 } }, /takes an amount of 0 or more/], ['acc:500-0003', { 10: { amtSen: -1 } }, /takes an amount of 0 or more/],
        ['acc:509-0000', { 10: { amtSen: 1 } }, /DEPOSITS is no product's sales line/], ['acc:900-X999', { 10: { amtSen: 1 } }, /not a line of this forecast/],
        ['fair:sales', { exhibition: { amtSen: 1 } }, /not a line of this forecast/], ['fig:rebate:S1:sponsor', { others: { amtSen: 1 } }, /not a line of this forecast/],
      ];
      for (const [line, cells, message] of refused) {
        const r = await harness(shop(), projectsDb(), WRITE).type(typing(line, cells));
        expect([r.status, r.body.error], `${line} ${JSON.stringify(cells)}`).toEqual([400, 'bad_line']);
        expect(r.body.message).toMatch(message);
      }
      expect((await harness(shop()).type(typing('acc:900-A001', { others: { amtSen: 1 } }))).status).toBe(403);
      expect((await harness(shop(), projectsDb([]), WRITE).type(typing('acc:900-A001', { others: { amtSen: 1 } }))).body.error).toBe('no_performance_view');
    });
  });
});
