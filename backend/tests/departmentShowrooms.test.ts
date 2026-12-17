/* A company that sells in its showrooms: its P&L by showroom, in Performance, through the
   handlers over the fake-PostgREST harness (owner 2026-12-16: 「showroom PNL 我要可以单看一个
   showroom，或多个showroom」, 「penang fair 算exhibition吧？」). The rules are
   scm/lib/department-showrooms.test.ts; pinned here, with made-up figures and names:
     • Performance has an Exhibition for the fairs, and the showrooms named; Actual, a company
       selling at fairs and one with no Showroom project are as they were;
     • Exhibition, the Showroom and G&A add up to what the company made before they were told
       apart, the showrooms add up to the Showroom, each figure opens to lines adding up to it;
     • the rent account's showroom: Finance's right, checked, saved whole, read back;
     • nothing of another company's is read; the projects unreachable is an error, not a guess. */

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import {
  departmentLinesHandler, departmentViewHandler, departmentsAllHandler, departmentsPlanHandler, saveShowroomAccountsHandler,
} from '../src/scm/routes/acc-departments';
import { pnlReport } from '../src/scm/routes/accounting-reports';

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
const world = (over: Record<string, Row[]> = {}) => fakeSb({
  accounts: ACCOUNTS.map((r) => ({ ...r })), v_gl_entries: LEDGER.map((r) => ({ ...r })),
  acc_report_layouts: [], inventory_movements: [], warehouses: [], acc_account_roles: [], journal_entries: [], acc_company_settings: [], item_groups: [],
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
  app.get('/pnl', pnlReport as never);
  app.put('/showroom-accounts', saveShowroomAccountsHandler as never);
  const env = db === null ? {} : { DB: db };
  const read = async (r: Response) => ({ status: r.status, body: await r.json() as any });
  return {
    get: async (path: string) => read(await app.request(path, undefined, env)),
    put: async (body: unknown) => read(await app.request('/showroom-accounts', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }, env)),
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
  test('Performance: Exhibition in front, the showrooms named; as stored without a basis and in Actual', async () => {
    const h = harness(world());
    const perf = (await h.get('/plan?dbasis=performance')).body;
    expect(perf.departments.map((d: any) => [d.key, d.label, d.view])).toEqual([['exhibition', 'Exhibition', 'dept'], ['showroom', 'Showroom', 'dept'], ['ga', 'G&A', 'ga']]);
    expect([perf.selling, perf.showrooms]).toEqual(['showroom', [{ key: '10', label: 'Store East' }, { key: '11', label: 'Store West' }, { key: 'others', label: 'Others' }]]);
    for (const q of ['', '?dbasis=actual']) {
      const plan = (await h.get(`/plan${q}`)).body;
      expect([plan.departments.map((d: any) => d.key), plan.showrooms]).toEqual([['showroom', 'ga'], null]);
    }
    expect((await h.get('/plan?dbasis=books')).body.error).toBe('bad_basis');
    expect((await h.get(`/dept?d=exhibition&dbasis=actual${RANGE}`)).body.error).toBe('bad_department');
  });

  test('a company with no Showroom project keeps one Showroom; the projects unreachable is an error', async () => {
    const h = harness(world(), projectsDb([]));
    expect((await h.get('/plan?dbasis=performance')).body.showrooms).toBeNull();
    const page = (await h.get(`/dept?d=showroom${RANGE}`)).body;
    expect([page.showrooms, cellsOf(page.tree.expenses, '900-B001')]).toEqual([null, { '2026-10': 80_900 }]);
    const cut = await harness(world(), null).get(`/dept?d=showroom${RANGE}`);
    expect([cut.status, cut.body.message]).toEqual([500, 'The showrooms could not be read — try again.']);
  });

  test('Actual is as it was: one Showroom, the Total the Overall P&L', async () => {
    const h = harness(world());
    const actual = (await h.get(`/all?dbasis=actual${RANGE}`)).body;
    expect(actual.columns.map((c: any) => c.key)).toEqual(['showroom', 'ga']);
    expect(actual.totals.total.netProfitSen).toBe((await h.get(`/pnl?${RANGE.slice(1)}`)).body.totals.netProfitSen);
    expect((await h.get(`/dept?d=showroom&dbasis=actual${RANGE}`)).body.showrooms).toBeNull();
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
  });

  test('every figure opens to its lines: a showroom, several, the Showroom, Exhibition', async () => {
    const h = harness(world());
    const shop = await pageOf(h, 'showroom');
    const range = (m: string) => `&from=${m}-01&to=${m === '2026-09' ? '2026-09-30' : '2026-10-31'}`;
    let checked = 0;
    for (const block of ['otherIncome', 'expenses', 'taxation'] as const) {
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
    expect((await h.get(`/lines?view=dept&d=exhibition&block=tradingIncome&keys=order:sofa${RANGE}`)).body.error).toBe('from_orders');
    expect((await h.get(`/lines?view=dept&d=showroom&showrooms=99&block=expenses&keys=900-A001${RANGE}`)).body.error).toBe('bad_showroom');
  });

  test("a cost not recorded yet stands at last month's amount where last month's lines were, a fair's while one is on", async () => {
    vi.setSystemTime(new Date('2026-11-10T04:00:00Z'));
    const books = { acc_company_settings: [{ company_id: CO, books_start_date: '2026-09-01' }] };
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
    expect((await h.get(`/all?dbasis=performance${nov}`)).body.totals.total).toEqual((await harness(world(books), projectsDb([])).get(`/all?dbasis=performance${nov}`)).body.totals.total);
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
  });

  test("every read is the company's own", async () => {
    const db = projectsDb();
    await harness(world(), db).get(`/dept?d=showroom${RANGE}`);
    expect(db.asked).toHaveLength(3);
    const decoys = world({ acc_settlement_matches: [{ id: 9, company_id: 1, settlement_row_id: 1, doc_no: 'SO-E1' }] });
    expect(cellsOf((await pageOf(harness(decoys), 'showroom')).showrooms.tree.expenses, '900-T009')['others|2026-09']).toBe(910);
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
