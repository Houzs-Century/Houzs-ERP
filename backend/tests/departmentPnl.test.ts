/* The Department P&L through its handlers, over the fake-PostgREST harness (owner
   2026-11-19: 「我要可以看全部的，也要可以看单独部门的」; 2026-12-03: All has the Overall
   P&L's accounts, a column per department — 「我希望overall actual 和department （all
   department）actual 应该一样」). The arithmetic is scm/lib/department-pnl.test.ts;
   pinned here, with made-up figures:
     • All: the Overall P&L's rows with a column per department and the Total; in Actual
       the Total is the Overall P&L account by account (one month, two months with the
       range's stock, the estimates); the charges between departments are rows of their
       own that come out even; each department's own page shows its column's profit;
     • the Exhibition in Performance: the Performance P&L's sales and cost, its own
       expenses, the commission bills in place of the release, merchandise in place of
       the terminal charges, the fair transport left to Setup & dismantle;
     • G&A's page: the HQ teams' pay on their own rows, adding up to its column;
     • nothing is spread in the Department P&L, while the Logistics cost report spreads;
     • Operation's sheet: the DOs by region, 7% of their value, the Logistics P&L's own 3%
       as the logistic expense, the OPERATION CHARGES bill in the month it names, the
       warehouse accounts and the warehouse teams' payroll lines;
     • the rates: Finance's right only, checked, saved and read back;
     • a figure opened (owner 2026-11-20: 「我希望这里点开也能看」): the lines behind every
       figure of a page and of All add up to it, nothing of another company's; on orders too
       (owner 2026-12-30), where sales and cost of sales open their orders;
     • the Overall P&L's estimates (owner 2026-12-02: 像hookka这样, then 要，11 月也补): a
       monthly cost not recorded yet at last month's amount in every view, the payroll split
       by the teams of the month it copies, the commission release replaced by the bills on
       orders, a month no bill is keyed for yet at its orders' Event Commission (owner
       2026-12-08: 「commission还是空的」);
     • the Forecast P&L's 3-month averages (owner 2026-12-11): All's columns on orders over the
       3 whole months before this one, a month's share, without what the fairs stand in for;
     • the Forecast P&L's Actual by department (owner 2026-12-21): split as All's Actual columns
       were over those months, so a department's forecast stands beside its own Actual; a figure
       typed for one department counts in the company's month at every door. */

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import {
  departmentLinesHandler, departmentViewHandler, departmentsAllHandler, departmentsOperationHandler, departmentsPlanHandler,
  saveDepartmentRateHandler, saveSupplierRebatesHandler,
} from '../src/scm/routes/acc-departments';
import { logisticsPnlHandler } from '../src/scm/routes/acc-logistics-pnl';
import { pnlReport } from '../src/scm/routes/accounting-reports';
import {
  forecastActualDepartmentsHandler, forecastDepartmentsHandler, forecastFiguresHandler, forecastGetHandler, forecastPutHandler,
} from '../src/scm/routes/accounting-forecast';
import { clearAutoCache } from '../src/scm/lib/forecast-auto';
import { actualDepartmentMonth, withDepartments } from '../src/scm/shared/forecast-departments';
import { NO_PURCHASES, departmentMonthFigures } from '../src/scm/shared/forecast-pnl';
import type { ReleaseRead } from '../src/acc/commission-estimate';
import { openAll } from './lib/departmentFigures';

/* The commission release's read, made up where a test sets it (the real one works out the Event Commission). */
const { releaseRead } = vi.hoisted(() => ({ releaseRead: { now: null as ReleaseRead | null } }));
vi.mock('../src/scm/routes/acc-commission-estimate', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/scm/routes/acc-commission-estimate')>();
  return { ...real, releaseSourceOf: (c: unknown, co: number) => (releaseRead.now ? async () => ({ ok: true as const, read: releaseRead.now }) : real.releaseSourceOf(c, co)) };
});

const CO = 1;
const account = (account_code: string, account_name: string, section: string, extra: Row = {}): Row => ({
  company_id: CO, account_code, account_name, section, is_active: true, parent_code: null,
  account_type: section === 'SALES' || section === 'OTHER INCOMES' ? 'INCOME' : 'EXPENSE', logistics_row: null, department_row: null, ...extra,
});
let seq = 0;
const gl = (account_code: string, debit_sen: number, credit_sen: number, over: Row = {}): Row => ({
  company_id: CO, line_id: `g${++seq}`, account_code, account_name: account_code, account_type: 'EXPENSE', debit_sen, credit_sen,
  entry_date: '2026-09-15', posted: true, reversed: false, reversed_by_je: null, opening: false, notes: null, je_no: `JE-${seq}`, ...over,
});

const ACCOUNTS: Row[] = [
  account('501-0000', 'SALES', 'SALES'),
  account('599-0000', 'ADDITIONAL INCOME', 'OTHER INCOMES'),
  account('900-S100', 'STAFF SALARIES & OVERTIME', 'EXPENSES'),
  account('900-D100', 'DIRECTOR REMUNERATION', 'EXPENSES', { department_row: 'ga' }),
  account('900-P001', 'PRINTING & STATIONERY', 'EXPENSES', { department_row: 'ga' }),
  account('900-R004', 'WAREHOUSE - (PENANG)', 'EXPENSES', { department_row: 'op_rental_pg' }),
  account('900-R005', 'WAREHOUSE - (BELAKONG)', 'EXPENSES', { department_row: 'op_rental_kl' }),
  account('900-T005', 'TRANSPORT (PNG, PERLIS, KEDAH, KELATAN, TERENGGANU, PAHANG)', 'EXPENSES', { logistics_row: 'outsource_pg' }),
  account('900-B003', 'BOOTH SET UP', 'EXPENSES', { department_row: 'exhibition' }),
  account('900-R009', 'SHOW ROOM (KELANA JAYA)', 'EXPENSES', { department_row: 'showroom' }),
  account('900-A004', 'ADVERTISEMENT - MANAGEMENT FEES', 'EXPENSES', { department_row: 'hire' }),
  account('900-U014', 'UPKEEP OF LORI - VRH 9058', 'EXPENSES'),
];

const LEDGER: Row[] = [
  gl('501-0000', 0, 5_000_000, { account_type: 'INCOME' }),
  gl('599-0000', 0, 70_000, { account_type: 'INCOME', notes: "OPERATION CHARGES - AUG'26" }),
  gl('599-0000', 0, 40_000, { account_type: 'INCOME', notes: "LOGISTICS CHARGES - AUG'26" }),
  gl('599-0000', 0, 1_000, { account_type: 'INCOME', notes: 'SUNDRY' }),
  gl('900-S100', 80_000, 0, { notes: "FINANCE - SALARY - SEP'26", entry_date: '2026-09-30' }),
  gl('900-S100', 50_000, 0, { notes: "OPERATION HELPER SALARY - SEPT'26", entry_date: '2026-09-30' }),
  gl('900-S100', 90_000, 0, { notes: "WAREHOUSE OPERATIONS SALARY - SEPT'26", entry_date: '2026-09-30' }),
  gl('900-S100', 30_000, 0, { notes: "OPERATION STOREKEEPER PG SALARY - SEPT'26", entry_date: '2026-09-30' }),
  gl('900-S100', 20_000, 0, { notes: "GROSS SALARY - SEP'26", entry_date: '2026-09-30' }),
  gl('900-D100', 200_000, 0, { notes: "SALARY - SEP'26" }),
  gl('900-P001', 5_000, 0),
  gl('900-P001', 9_999, 0, { reversed: true }),                  // undone by its contra —
  gl('900-P001', 0, 9_999, { reversed_by_je: 'JE-X' }),          // the pair counts nowhere
  gl('900-R004', 180_000, 0, { entry_date: '2026-09-07' }),
  gl('900-R005', 270_000, 0, { entry_date: '2026-09-07' }),
  gl('900-T005', 150_000, 0),
  gl('900-B003', 400_000, 0),
  gl('900-R009', 220_000, 0, { entry_date: '2026-09-07' }),
  gl('900-A004', 6_000, 0, { notes: 'WAREHOUSE ASSISTANT - AUG26' }),
  gl('900-A004', 2_500, 0, { notes: 'ACCOUNT EXECUTIVE - AUG26' }),
  gl('900-U014', 20_000, 0),
];
/* Houzs's plan (migration 20261119T2310): its showroom counts in G&A. */
const HOUZS_PLAN = { departments: ['exhibition', 'operation', 'logistics', 'ga'], selling: 'exhibition', folds: { showroom: 'ga' } };

const world = (over: Record<string, Row[]> = {}) => fakeSb({
  accounts: ACCOUNTS.map((r) => ({ ...r })),
  v_gl_entries: LEDGER.map((r) => ({ ...r })),
  acc_report_layouts: [], inventory_movements: [], warehouses: [], acc_account_roles: [], journal_entries: [], acc_company_settings: [],
  acc_department_settings: [{ company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: HOUZS_PLAN }],
  lorries: [], acc_logistics_settings: [], acc_logistics_spreads: [], acc_logistics_area_rates: [], acc_logistics_trip_marks: [],
  delivery_orders: [
    { id: 'd1', company_id: CO, do_number: 'HC-DO-1', so_doc_no: null, status: 'LOADED', state: 'Selangor', do_date: '2026-09-10', customer_delivery_date: null },
    { id: 'd2', company_id: CO, do_number: 'HC-DO-2', so_doc_no: null, status: 'LOADED', state: 'Penang', do_date: '2026-09-12', customer_delivery_date: null },
  ],
  delivery_order_crew: [],
  delivery_order_items: [
    { id: 'i1', delivery_order_id: 'd1', company_id: CO, line_total_sen: 3_000_000 },
    { id: 'i2', delivery_order_id: 'd2', company_id: CO, line_total_sen: 1_000_000 },
  ],
  threepl_do_charges: [], threepl_bill_lines: [], ap_invoices: [], suppliers: [], threepl_companies: [],
  mfg_sales_orders: [{ company_id: CO, doc_no: 'HC-SO-1', so_date: '2026-09-05', status: 'CONFIRMED', delivery_fee_sen: 0 }],
  mfg_sales_order_items: [{ company_id: CO, doc_no: 'HC-SO-1', item_group: 'BEDFRAME', item_code: 'BF-1', qty: 1, total_sen: 2_500_000, unit_cost_sen: 1_000_000, line_cost_sen: 1_000_000, cancelled: false }],
  acc_debtors: [{ id: 'dt1', company_id: CO, name: '2990 HOME SDN BHD' }],
  acc_debtor_bills: [{ id: 'b1', company_id: CO, bill_number: 'HC-ODB-2610-001', bill_date: '2026-10-23', status: 'POSTED', debtor_id: 'dt1' }],
  acc_debtor_bill_lines: [
    { id: 'bl1', company_id: CO, bill_id: 'b1', line_no: 1, description: "OPERATION CHARGES - SEP'26", credit_account_code: '599-0000', amount_sen: 70_000 },
    { id: 'bl2', company_id: CO, bill_id: 'b1', line_no: 2, description: "LOGISTICS CHARGES - SEP'26", credit_account_code: '599-0000', amount_sen: 40_000 },
  ],
  ...over,
});


/* A shop asks public.projects for its showrooms: here it has none (tests/departmentShowrooms.test.ts and departmentShowroomsActual.test.ts have). */
const NO_PROJECTS = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } };
function harness(sb: ReturnType<typeof world>, perms: string[] = ['scm.payment_voucher.post'], env: object = {}) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { id: 7, name: 'Finance', permissions_set: perms } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.get('/departments/plan', departmentsPlanHandler as never);
  app.get('/departments/dept', departmentViewHandler as never);
  app.get('/departments/all', departmentsAllHandler as never);
  app.get('/departments/operation', departmentsOperationHandler as never);
  app.get('/departments/lines', departmentLinesHandler as never);
  app.get('/logistics/pnl', logisticsPnlHandler as never);
  app.get('/accounting/reports/pnl', pnlReport as never);
  app.put('/departments/rate', saveDepartmentRateHandler as never);
  app.put('/departments/rebates', saveSupplierRebatesHandler as never);
  app.get('/forecast/departments', forecastDepartmentsHandler as never);
  app.get('/forecast/actual-departments', forecastActualDepartmentsHandler as never);
  app.get('/forecast/figures', forecastFiguresHandler as never);
  app.get('/forecast', forecastGetHandler as never);
  app.put('/forecast', forecastPutHandler as never);
  const get = async (path: string) => { const r = await app.request(path, undefined, env); return { status: r.status, body: await r.json() as any }; };
  const putAt = async (path: string, body: unknown) => {
    const r = await app.request(path, { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
    return { status: r.status, body: await r.json() as any };
  };
  const put = (body: unknown) => putAt('/departments/rate', body);
  return { get, put, putAt };
}
const SEP = '?from=2026-09-01&to=2026-09-30';
const SEP_AND = SEP.replace('?', '&');
const BLOCKS = ['tradingIncome', 'costOfSales', 'otherIncome', 'expenses', 'taxation'] as const;
const TOTAL_KEYS = ['tradingIncomeSen', 'costOfSalesSen', 'grossProfitSen', 'otherIncomeSen', 'expensesSen', 'profitBeforeTaxSen', 'taxationSen', 'netProfitSen'] as const;
const nodes = (ns: any[]): any[] => ns.flatMap((n: any) => [n, ...nodes(n.children ?? [])]);
const leaf = (ns: any[], code: string): any => nodes(ns).find((n: any) => n.kind === 'account' && n.code === code);
const byCode = (pairs: Array<[string, number]>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [code, sen] of pairs) out[code] = (out[code] ?? 0) + sen;
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== 0));
};
/** All's Total is the Overall P&L of the same range, account by account and in its totals. */
const expectTotalIsOverall = (all: any, overall: any) => {
  for (const block of BLOCKS) {
    const total = byCode(nodes(all.blocks[block]).filter((n: any) => n.kind === 'account').map((n: any) => [n.code, n.cells?.total ?? 0]));
    expect(total, block).toEqual(byCode(overall[block].map((l: any) => [l.code, l.amountSen])));
  }
  for (const k of TOTAL_KEYS) expect(all.totals.total[k], k).toBe(overall.totals[k]);
  expect(all.totals.total.betweenSen).toBe(0);
};
const netOf = (page: any): number => page.perMonth.reduce((a: number, m: any) => a + m.netSen, 0);
const estSum = (e: any): number => Object.values(e ?? {}).reduce((a: number, byMonth: any) => a + Object.values(byMonth).reduce((x: number, y: any) => x + Number(y), 0), 0);
/* 2990's plan: its Showroom sells and reads its books, everything else folds into it. */
const SHOP_PLAN = { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom', operation: 'showroom', logistics: 'showroom' } };

describe('GET /departments/all — the Overall P&L\'s rows, a column per department (owner 2026-12-03)', () => {
  test('Performance (no basis named): the Exhibition on its orders pays G&A and Operation, Operation passes 3% to Logistics; the charges come out even; every page shows its column\'s profit', async () => {
    const h = harness(world());
    const { status, body } = await h.get(`/departments/all${SEP}`);
    expect(status).toBe(200);
    expect(body.basis).toBe('performance');
    expect(body.departments.map((x: any) => [x.key, x.view])).toEqual([['exhibition', 'dept'], ['operation', 'operation'], ['logistics', 'logistics'], ['ga', 'ga']]);
    expect(body.branches).toEqual([]);
    expect(body.rates).toEqual({ gaBp: 800, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp: 0 });
    expect(body.columns).toEqual([
      { key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'logistics', label: 'Logistics' },
      { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' },
    ]);
    /* The order's 2,500,000 (not the books' 5,000,000): 8% to G&A, 7% to Operation. */
    expect(body.totals.exhibition).toEqual({
      tradingIncomeSen: 2_500_000, costOfSalesSen: 1_000_000, grossProfitSen: 1_500_000, otherIncomeSen: 0, expensesSen: 420_000,
      betweenSen: -375_000, profitBeforeTaxSen: 705_000, taxationSen: 0, netProfitSen: 705_000,
    });
    expect(body.between.map((n: any) => [n.id, n.cells])).toEqual([
      ['charge:ga', { exhibition: -200_000, ga: 200_000 }],
      ['charge:operation', { exhibition: -175_000, operation: 175_000 }],
      ['charge:logistics', { operation: -75_000, logistics: 75_000 }],
    ]);
    /* Operation: what Finance billed as OPERATION CHARGES, the warehouse and its teams; Logistics: the LOGISTICS CHARGES
       billed, the helpers and the outsourced transport; G&A: the SUNDRY income, the HQ teams, the director, the printing,
       the showroom (Houzs's folds into G&A) and the account executive's job ad. */
    expect(body.totals.operation).toMatchObject({ otherIncomeSen: 70_000, expensesSen: 576_000, betweenSen: 100_000, netProfitSen: 70_000 - 576_000 + 100_000 });
    expect(body.totals.logistics).toMatchObject({ otherIncomeSen: 40_000, expensesSen: 200_000, betweenSen: 75_000, netProfitSen: 40_000 - 200_000 + 75_000 });
    expect(body.totals.ga).toMatchObject({ otherIncomeSen: 1_000, expensesSen: 507_500, betweenSen: 200_000, netProfitSen: 1_000 - 507_500 + 200_000 });
    expect(body.totals.none).toMatchObject({ expensesSen: 20_000, betweenSen: 0, netProfitSen: -20_000 });
    expect(body.totals.total).toMatchObject({ tradingIncomeSen: 2_500_000, expensesSen: 1_723_500, betweenSen: 0 });
    for (const k of TOTAL_KEYS) expect(body.totals.total[k], k).toBe(body.columns.reduce((a: number, c: any) => a + body.totals[c.key][k], 0));
    for (const n of body.between) expect(n.cells.total, n.id).toBeUndefined();
    for (const d of ['exhibition', 'operation', 'logistics', 'ga']) {
      expect(netOf((await h.get(`/departments/dept?d=${d}${SEP_AND}`)).body), d).toBe(body.totals[d].netProfitSen);
    }
    expect(body.unassigned).toEqual({ label: 'No department yet', lines: [{ code: '900-U014', name: '900-U014', amountSen: 20_000 }] });
    expect(body.base).toEqual({ '2026-09': 2_500_000 });
  });

  test("Actual: the selling department's sales as booked; the Total is the Overall P&L, account by account", async () => {
    const h = harness(world());
    const { body } = await h.get(`/departments/all?dbasis=actual${SEP_AND}`);
    expect(body.basis).toBe('actual');
    expect(body.totals.exhibition).toMatchObject({ tradingIncomeSen: 5_000_000, expensesSen: 420_000, betweenSen: -(400_000 + 350_000) });
    expect(body.totals.ga).toMatchObject({ expensesSen: 507_500, betweenSen: 400_000 });
    expect(body.totals.operation).toMatchObject({ otherIncomeSen: 70_000, betweenSen: 350_000 - 150_000 });
    expect(leaf(body.blocks.expenses, '900-S100').cells).toEqual({ exhibition: 20_000, operation: 120_000, logistics: 50_000, ga: 80_000, total: 270_000 });
    expectTotalIsOverall(body, (await h.get('/accounting/reports/pnl?from=2026-09-01&to=2026-09-30')).body);
    for (const d of ['exhibition', 'operation', 'logistics', 'ga']) {
      const own = (await h.get(`/departments/dept?d=${d}&dbasis=actual${SEP_AND}`)).body;
      expect(own.orders).toBeNull();
      expect(netOf(own), d).toBe(body.totals[d].netProfitSen);
    }
    expect((await h.get(`/departments/all?dbasis=books${SEP_AND}`)).body.error).toBe('bad_basis');
  });

  test("a shop's departments: the Showroom sells and pays G&A only, on its orders or as booked", async () => {
    const h = harness(world({ acc_department_settings: [{ company_id: CO, ga_share_bp: 800, plan: SHOP_PLAN }] }), undefined, NO_PROJECTS);
    const { body } = await h.get(`/departments/all${SEP}`);
    expect(body.departments.map((x: any) => [x.key, x.view])).toEqual([['showroom', 'dept'], ['ga', 'ga']]);
    expect(body.columns.map((x: any) => x.key)).toEqual(['showroom', 'ga', 'none']);
    expect(body.totals.showroom).toMatchObject({ tradingIncomeSen: 2_500_000, betweenSen: -200_000 });
    expect(body.between.map((n: any) => [n.id, n.cells])).toEqual([['charge:ga', { showroom: -200_000, ga: 200_000 }]]);
    const own = (await h.get(`/departments/dept?d=showroom${SEP_AND}`)).body;
    expect(own.between.map((n: any) => n.id)).toEqual(['charge:ga']);
    expect(netOf(own)).toBe(body.totals.showroom.netProfitSen);
    expect((await openAll(h.get, '/departments/lines', body, SEP_AND)).wrong).toEqual([]);
    const actual = (await h.get(`/departments/all?dbasis=actual${SEP_AND}`)).body;
    expect(actual.totals.showroom).toMatchObject({ tradingIncomeSen: 5_000_000, betweenSen: -400_000 });
    expectTotalIsOverall(actual, (await h.get('/accounting/reports/pnl?from=2026-09-01&to=2026-09-30')).body);
  });

  test("the statements' right only", async () => {
    expect((await harness(world(), ['scm.access']).get(`/departments/all${SEP}`)).status).toBe(403);
  });
});

describe('Setup & dismantle and merchandise (owner 2026-11-25: 1% for the setup and dismantle transport, never the booth setup)', () => {
  /* Houzs keeps its charge accounts: merchandise 2% in place of the terminal charges, the fair transport for Setup & dismantle. */
  const fairs = (more: { accounts: Row[]; ledger: Row[] } | null) => world({
    accounts: [
      ...ACCOUNTS.map((r) => ({ ...r })),
      account('503-0000', 'SERVICE INCOME', 'SALES'),
      account('900-T009', 'TERMINAL INTEREST CHARGES', 'EXPENSES', { department_row: 'exhibition' }),
      account('900-T031', 'TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)', 'EXPENSES', { department_row: 'exhibition' }),
      ...(more?.accounts ?? []),
    ],
    v_gl_entries: [
      ...LEDGER.map((r) => ({ ...r })),
      gl('503-0000', 0, 200_000, { account_type: 'INCOME' }),
      gl('900-T009', 7_000, 0, { account_name: 'TERMINAL INTEREST CHARGES' }),
      gl('900-T031', 30_000, 0, { notes: 'LORRY TO KL FAIR - SETUP' }),
      ...(more?.ledger ?? []),
    ],
    acc_department_settings: [{
      company_id: CO, ga_share_bp: 500, operation_income_bp: 700, plan: HOUZS_PLAN,
      charges: { merchandiseBp: 200, merchandise: ['900-T009'], setupDismantle: ['900-T030', '900-T031'] },
    }],
    acc_item_group_accounts: [
      { company_id: CO, group_code: 'BEDFRAME', sales_account: '501-0000', sales_return_account: '510-0000' },
      { company_id: CO, group_code: 'SERVICE', sales_account: '503-0000', sales_return_account: '510-0000' },
    ],
    mfg_sales_order_items: [
      { company_id: CO, doc_no: 'HC-SO-1', item_group: 'BEDFRAME', item_code: 'BF-1', qty: 1, total_sen: 2_500_000, unit_cost_sen: 1_000_000, line_cost_sen: 1_000_000, cancelled: false },
      { company_id: CO, doc_no: 'HC-SO-1', item_group: 'SERVICE', item_code: 'SVC-DELIVERY', qty: 1, total_sen: 100_000, unit_cost_sen: 0, line_cost_sen: 0, cancelled: false },
    ],
  });

  test('Performance: the rates of the sales excluding service; merchandise in place of the terminal charges; the fair transport Setup & dismantle\'s', async () => {
    const h = harness(fairs(null));
    expect((await h.get('/departments/plan')).body.branches).toEqual([{ key: 'setupDismantle', label: 'Setup & dismantle', under: 'logistics' }]);
    const d = (await h.get(`/departments/dept?d=exhibition${SEP_AND}`)).body;
    expect(d.perMonth[0]).toMatchObject({ salesSen: 2_600_000, baseSen: 2_500_000, betweenSen: -(125_000 + 175_000 + 25_000) });
    expect(d.between.map((n: any) => [n.id, n.amountSen])).toEqual([['charge:ga', -125_000], ['charge:operation', -175_000], ['charge:setupDismantle', -25_000]]);
    const merch = leaf(d.tree.expenses, '900-T009');
    expect(merch.amountSen).toBe(50_000);
    expect(merch.label).toBe('Merchandise — 2% of sales excluding service, in place of 900-T009 TERMINAL INTEREST CHARGES (RM 70.00 booked)');
    expect(leaf(d.tree.expenses, '900-T031')).toBeUndefined();
    /* Merchandise opens its months at the rate; the fair transport is no longer the Exhibition's. */
    const m = (await h.get(`/departments/lines?view=dept&d=exhibition&block=expenses&keys=900-T009,900-T031${SEP_AND}`)).body;
    expect(m.lines.map((l: any) => [l.source, l.accountCode, l.sen])).toEqual([['rate', '900-T009', 50_000]]);
    /* Setup & dismantle: the fair transport as booked against its 1% (no in-house trip here: the fairs are not reachable). */
    const sd = (await h.get(`/departments/dept?d=setupDismantle${SEP_AND}`)).body;
    expect(sd.label).toBe('Setup & dismantle');
    expect(leaf(sd.tree.expenses, '900-T031').cells).toEqual({ '2026-09': 30_000 });
    expect(sd.between.map((n: any) => [n.id, n.amountSen])).toEqual([['charge:setupDismantle', 25_000]]);
    expect(sd.perMonth[0].netSen).toBe(-5_000);
    expect(sd.logisticsProblem).toBe('the fairs are not reachable from here');
    const t031 = (await h.get(`/departments/lines?view=dept&d=setupDismantle&block=expenses&keys=900-T031${SEP_AND}`)).body;
    expect(t031.lines.map((l: any) => [l.text, l.sen])).toEqual([['LORRY TO KL FAIR - SETUP', 30_000]]);
    expect((await h.get(`/departments/lines?view=dept&d=setupDismantle&block=expenses&keys=900-B003${SEP_AND}`)).body.error).toBe('bad_keys');
    const all = (await h.get(`/departments/all${SEP}`)).body;
    expect(all.columns.map((c: any) => c.key)).toEqual(['exhibition', 'operation', 'logistics', 'setupDismantle', 'ga', 'none']);
    expect(leaf(all.blocks.expenses, '900-T031').cells).toEqual({ setupDismantle: 30_000, total: 30_000 });
    expect(all.totals.setupDismantle).toMatchObject({ expensesSen: 30_000, betweenSen: 25_000, netProfitSen: -5_000 });
    expect(all.totals.total.betweenSen).toBe(0);
    expect(all.logisticsProblem).toBe('the fairs are not reachable from here');
    expect((await openAll(h.get, '/departments/lines', all, SEP_AND)).wrong).toEqual([]);
  });

  test("on orders merchandise's rate stands where it sells alone: what another department bears of an account it replaces stays on All, and opens", async () => {
    const sb = fairs(null);
    sb.tables.acc_department_settings[0]!.charges = { merchandiseBp: 200, merchandise: ['900-S100', '900-T009'], setupDismantle: ['900-T031'] };
    const h = harness(sb);
    const all = (await h.get(`/departments/all${SEP}`)).body;
    expect(leaf(all.blocks.expenses, '900-S100').cells).toMatchObject({ exhibition: 50_000, ga: 80_000 });
    expect((await openAll(h.get, '/departments/lines', all, SEP_AND)).wrong).toEqual([]);
  });

  test('Actual: the terminal charges as booked, the service income out of the base; the Total is the Overall P&L', async () => {
    const h = harness(fairs(null));
    const d = (await h.get(`/departments/dept?d=exhibition&dbasis=actual${SEP_AND}`)).body;
    expect(d.perMonth[0]).toMatchObject({ salesSen: 5_200_000, baseSen: 5_000_000, betweenSen: -(250_000 + 350_000 + 50_000), expensesSen: 400_000 + 20_000 + 7_000 });
    expect(leaf(d.tree.expenses, '900-T009').amountSen).toBe(7_000);
    const lines = (await h.get(`/departments/lines?view=dept&d=exhibition&block=expenses&dbasis=actual&keys=900-T009${SEP_AND}`)).body;
    expect(lines.lines.map((l: any) => [l.source, l.sen])).toEqual([['ledger', 7_000]]);
    const ga = (await h.get(`/departments/dept?d=ga&dbasis=actual${SEP_AND}`)).body;
    expect(ga.perMonth[0]).toMatchObject({ baseSen: 5_000_000, betweenSen: 250_000 });
    expect(ga.betweenRows.map((r: any) => [r.id, r.payer, r.payee, r.bp])).toEqual([['charge:ga', 'exhibition', 'ga', 500]]);
    expectTotalIsOverall((await h.get(`/departments/all?dbasis=actual${SEP_AND}`)).body, (await h.get('/accounting/reports/pnl?from=2026-09-01&to=2026-09-30')).body);
  });

  test("a bill for setup and dismantle is Setup & dismantle's other income, its line opens there and nowhere else (owner 2026-12-08: 「放 Setup & dismantle」)", async () => {
    const h = harness(fairs({
      accounts: [account('590-0000', 'TRANSPORT INCOME', 'OTHER INCOMES')],
      ledger: [gl('590-0000', 0, 15_000, { account_type: 'INCOME', notes: "FAIR SETUP & DISMANTLE SEP'26" })],
    }));
    const sd = (await h.get(`/departments/dept?d=setupDismantle&dbasis=actual${SEP_AND}`)).body;
    expect(leaf(sd.tree.otherIncome, '590-0000').cells).toEqual({ '2026-09': 15_000 });
    const opened = (d: string) => h.get(`/departments/lines?view=dept&d=${d}&block=otherIncome&dbasis=actual&keys=590-0000${SEP_AND}`);
    expect((await opened('setupDismantle')).body.lines.map((l: any) => [l.text, l.dept, l.sen])).toEqual([["FAIR SETUP & DISMANTLE SEP'26", 'setupDismantle', 15_000]]);
    for (const d of ['logistics', 'ga']) expect((await opened(d)).body.lines, d).toEqual([]);
    const all = (await h.get(`/departments/all?dbasis=actual${SEP_AND}`)).body;
    expect(leaf(all.blocks.otherIncome, '590-0000').cells).toEqual({ setupDismantle: 15_000, total: 15_000 });
    expectTotalIsOverall(all, (await h.get('/accounting/reports/pnl?from=2026-09-01&to=2026-09-30')).body);
  });

  test('a company with no Setup & dismantle has no such page', async () => {
    const h = harness(world());
    expect((await h.get(`/departments/dept?d=setupDismantle${SEP_AND}`)).body.error).toBe('bad_department');
  });
});

describe('nothing is spread in the Department P&L (owner 2026-12-03); the Logistics cost report keeps its spreads', () => {
  const spread = () => world({
    accounts: [
      ...ACCOUNTS.map((r) => ({ ...r })),
      account('900-X010', 'ROAD TAX & INSURANCE - LORRY', 'EXPENSES', { logistics_row: 'roadtax' }),
      account('900-X001', 'INSURANCE WAREHOUSE', 'EXPENSES', { department_row: 'op_insurance_kl' }),
    ],
    v_gl_entries: [
      ...LEDGER.map((r) => ({ ...r })),
      gl('900-X010', 1_200_000, 0, { entry_date: '2026-09-10' }),
      gl('900-X001', 240_000, 0, { entry_date: '2026-08-15' }),
    ],
  });

  test("a lorry's road tax counts in the month booked on Logistics' page and on All; the cost report spreads it over 12 months", async () => {
    const h = harness(spread());
    const both = '&from=2026-09-01&to=2026-10-31';
    const page = (await h.get(`/departments/dept?d=logistics&dbasis=actual${both}`)).body;
    expect(leaf(page.tree.expenses, '900-X010').cells).toEqual({ '2026-09': 1_200_000 });
    const all = (await h.get(`/departments/all?dbasis=actual${both}`)).body;
    expect(leaf(all.blocks.expenses, '900-X010').cells).toEqual({ logistics: 1_200_000, total: 1_200_000 });
    const report = (await h.get('/logistics/pnl?from=2026-10-01&to=2026-10-31')).body;
    expect(report.rows.find((r: any) => r.key === 'roadtax').totalSen).toBe(100_000);
  });

  test("the Operation sheet: the warehouse insurance in the month booked, August's bill not September's", async () => {
    const h = harness(spread());
    expect((await h.get(`/departments/operation${SEP}`)).body.perMonth[0].rows.insurance).toEqual({ PG: 0, KL: 0, EM: 0 });
    expect((await h.get('/departments/operation?from=2026-08-01&to=2026-08-31')).body.perMonth[0].rows.insurance).toEqual({ PG: 0, KL: 240_000, EM: 0 });
  });
});

describe('GET /departments/plan and /departments/dept — the company\'s departments, one at a time', () => {
  test("the Exhibition P&L in Performance: the Performance P&L's sales and cost, less what Exhibition booked and what it pays, month by month", async () => {
    const h = harness(world());
    const plan = await h.get('/departments/plan');
    expect(plan.body.departments.map((x: any) => x.label)).toEqual(['Exhibition', 'Operation', 'Logistics', 'G&A']);
    const { status, body } = await h.get(`/departments/dept?d=exhibition&from=2026-09-01&to=2026-09-30`);
    expect(status).toBe(200);
    expect(body.label).toBe('Exhibition');
    expect(body.selling).toBe('exhibition');
    expect(body.basis).toBe('performance');
    expect(body.orders).toEqual({ counted: 1, notDelivered: 1 });
    expect(body.perMonth).toEqual([{
      month: '2026-09', salesSen: 2_500_000, costOfSalesSen: 1_000_000, grossSen: 1_500_000, otherIncomeSen: 0,
      expensesSen: 400_000 + 20_000, taxationSen: 0, betweenSen: -(200_000 + 175_000), baseSen: 2_500_000, netSen: 1_500_000 - 420_000 - 375_000,
    }]);
    expect(body.between.map((n: any) => [n.id, n.amountSen])).toEqual([['charge:ga', -200_000], ['charge:operation', -175_000]]);
    expect(body.betweenRows.map((r: any) => r.id)).toEqual(['charge:ga', 'charge:operation']);
    expect(body.tree.tradingIncome.map((n: any) => [n.key, n.label, n.amountSen])).toEqual([['order:bedframe', 'Bedframe', 2_500_000]]);
    expect(body.tree.costOfSales.map((n: any) => [n.key, n.amountSen])).toEqual([['order:bedframe', 1_000_000]]);
    expect((await h.get(`/departments/dept?d=showroom${SEP_AND}`)).body.error).toBe('bad_department');
    expect((await h.get(`/departments/dept?d=none${SEP_AND}`)).body.error).toBe('bad_department');
  });

  test("Operation's and Logistics' pages: their part of the books, what they are paid and what Operation passes on", async () => {
    const h = harness(world());
    const op = (await h.get(`/departments/dept?d=operation${SEP_AND}`)).body;
    expect(nodes(op.tree.otherIncome).filter((n: any) => n.kind === 'account').map((n: any) => [n.code, n.amountSen])).toEqual([['599-0000', 70_000]]);
    expect(op.between.map((n: any) => [n.id, n.amountSen])).toEqual([['charge:operation', 175_000], ['charge:logistics', -75_000]]);
    expect(op.perMonth[0]).toMatchObject({ otherIncomeSen: 70_000, expensesSen: 576_000, betweenSen: 100_000, netSen: -406_000 });
    const lg = (await h.get(`/departments/dept?d=logistics${SEP_AND}`)).body;
    expect(leaf(lg.tree.expenses, '900-T005').amountSen).toBe(150_000);
    expect(lg.perMonth[0]).toMatchObject({ otherIncomeSen: 40_000, expensesSen: 200_000, betweenSen: 75_000, netSen: -85_000 });
  });

  test("the commission: the month's bills in place of the release, what else is booked on it kept; its lines are the bill and the rest", async () => {
    const h = harness(world({
      accounts: [
        ...ACCOUNTS.map((r) => ({ ...r })),
        account('900-C003', 'COMMISSION ( EVENT )', 'EXPENSES', { department_row: 'sales' }),
        account('360-0050', 'PREPAYMENT COMMISSION', 'CURRENT ASSETS', { account_type: 'ASSET' }),
      ],
      v_gl_entries: [
        ...LEDGER.map((r) => ({ ...r })),
        /* September's commission bill, booked in October; the release of September and its leg on the prepayment; an overriding booked straight. */
        gl('360-0050', 1_500_000, 0, { account_type: 'ASSET', notes: "REVENUE TEAM PAYROLL TO COLLECT BACK - SEP'26", entry_date: '2026-10-15', source_type: 'API', source_doc_no: 'HC-API-1' }),
        gl('900-C003', 600_000, 0, { entry_date: '2026-09-30', source_type: 'COMMREL', notes: 'COMMISSION RELEASE - SEP 2026' }),
        gl('360-0050', 0, 600_000, { account_type: 'ASSET', entry_date: '2026-09-30', source_type: 'COMMREL' }),
        gl('900-C003', 30_000, 0, { entry_date: '2026-09-20', notes: 'OVERRIDING - SEP' }),
      ],
    }));
    const body = (await h.get(`/departments/dept?d=exhibition${SEP_AND}`)).body;
    const c003 = leaf(body.tree.expenses, '900-C003');
    expect(c003.amountSen).toBe(30_000 + 1_500_000);
    expect(c003.label).toBe('900-C003 COMMISSION ( EVENT ) — the commission bills for Sep 2026, in place of the monthly release');
    expect(body.perMonth[0].expensesSen).toBe(420_000 + 1_530_000);
    const lines = (await h.get(`/departments/lines?view=dept&d=exhibition&block=expenses&keys=900-C003${SEP_AND}`)).body;
    expect(lines.lines.map((l: any) => [l.source, l.accountCode, l.text, l.sen])).toEqual([
      ['ledger', '900-C003', 'OVERRIDING - SEP', 30_000],
      ['bill', '360-0050', "REVENUE TEAM PAYROLL TO COLLECT BACK - SEP'26", 1_500_000],
    ]);
    expect(lines.totalSen).toBe(c003.amountSen);
    const all = (await h.get(`/departments/all${SEP}`)).body;
    expect(leaf(all.blocks.expenses, '900-C003').cells).toEqual({ exhibition: 1_530_000, total: 1_530_000 });
    expect((await openAll(h.get, '/departments/lines', all, SEP_AND)).wrong).toEqual([]);
  });

  test('a company with no Operation department has no Operation sheet', async () => {
    const shop = world({ acc_department_settings: [{ company_id: CO, plan: { departments: ['showroom', 'ga'], selling: 'showroom', folds: { operation: 'showroom' } } }] });
    const res = await harness(shop).get(`/departments/operation${SEP}`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('bad_department');
  });
});

describe('GET /departments/operation — the Operation sheet', () => {
  test("an income account given to Operation, and a salary advance on one, are Operation's other income — no cost row on the sheet moves (owner 2026-12-10)", async () => {
    const before = (await harness(world()).get(`/departments/operation${SEP}`)).body.perMonth[0].rows;
    const h = harness(world({
      accounts: [
        ...ACCOUNTS, account('599-0001', 'SALARY / LABOUR INCOME', 'OTHER INCOMES'), account('598-0000', 'SCRAP SALES', 'OTHER INCOMES', { department_row: 'operation' }),
      ].map((r) => ({ ...r })),
      v_gl_entries: [
        ...LEDGER,
        gl('599-0001', 170_000, 0, { account_type: 'INCOME', notes: 'ADVANCE & SALARY - SEP' }),
        gl('598-0000', 0, 25_000, { account_type: 'INCOME', notes: 'SCRAP CARTONS' }),
      ].map((r) => ({ ...r })),
    }));
    expect((await h.get(`/departments/operation${SEP}`)).body.perMonth[0].rows).toEqual(before);
    const op = await h.get(`/departments/dept?d=operation${SEP_AND}`);
    expect(op.status).toBe(200);
    expect(leaf(op.body.tree.otherIncome, '599-0001').cells).toEqual({ '2026-09': -170_000 });
    expect(leaf(op.body.tree.otherIncome, '598-0000').cells).toEqual({ '2026-09': 25_000 });
    const ga = await h.get(`/departments/dept?d=ga${SEP_AND}`);
    expect(leaf(ga.body.tree.otherIncome, '599-0001')).toBeUndefined();
    expect(leaf(ga.body.tree.otherIncome, '598-0000')).toBeUndefined();
  });

  test('September by region from the books', async () => {
    const { status, body } = await harness(world()).get(`/departments/operation${SEP}`);
    expect(status).toBe(200);
    expect(body.months).toEqual(['2026-09']);
    expect(body.regions.map((r: any) => r.code)).toEqual(['PG', 'KL', 'EM']);
    const rows = body.perMonth[0].rows;
    expect(rows.do_value).toEqual({ PG: 1_000_000, KL: 3_000_000, EM: 0 });
    expect(rows.do_income).toEqual({ PG: 70_000, KL: 210_000, EM: 0 });
    expect(rows.logistic_expense).toEqual({ PG: -30_000, KL: -90_000, EM: 0 });
    expect(rows.income_2990).toEqual({ PG: 0, KL: 70_000, EM: 0 });
    expect(rows.rental).toEqual({ PG: 180_000, KL: 270_000, EM: 0 });
    /* Shared by the DO value 1 : 3; the storekeeper line names Penang. */
    expect(rows.manpower_operation).toEqual({ PG: 22_500, KL: 67_500, EM: 0 });
    expect(rows.manpower_storekeeper).toEqual({ PG: 30_000, KL: 0, EM: 0 });
    /* The warehouse assistant's job ad: the sheet's job-ads row, in KL. */
    expect(rows.recruitment).toEqual({ PG: 0, KL: 6_000, EM: 0 });
    expect(rows.total_expense).toEqual({ PG: 180_000 + 22_500 + 30_000, KL: 270_000 + 67_500 + 6_000, EM: 0 });
    expect(body.rows.find((r: any) => r.key === 'do_income').label).toBe('7% Income from Delivery Order');
    expect(body.rows.find((r: any) => r.key === 'manpower_storekeeper').label).toBe('Warehouse Manpower - Storekeeper');
    expect(body.rows.find((r: any) => r.key === 'rental').label).toBe('Rental Warehouse');
    expect(body.logisticsIncomeBp).toBe(300);
    expect(body.logisticsProblem).toBe('the fairs are not reachable from here');
    expect(body.income.map((l: any) => [l.billNo, l.month, l.key])).toEqual([['HC-ODB-2610-001', '2026-09', 'income_2990']]);
  });
});

describe("G&A's page — what it booked, its HQ teams on rows of their own, against its share", () => {
  test("the HQ team's pay on its own row where the payroll account sits; the page adds up to G&A's column on All", async () => {
    const h = harness(world());
    const { status, body } = await h.get(`/departments/dept?d=ga${SEP_AND}`);
    expect(status).toBe(200);
    expect(body.label).toBe('G&A');
    /* Finance's team line, the director's pay, the printing, the showroom (Houzs's folds into G&A) and the
       account executive's job ad — not the warehouse, the drivers, the warehouse ad or the selling staff. */
    expect(body.perMonth[0]).toMatchObject({ otherIncomeSen: 1_000, expensesSen: 80_000 + 200_000 + 5_000 + 220_000 + 2_500, betweenSen: 200_000, baseSen: 2_500_000 });
    expect(body.perMonth[0].netSen).toBe(1_000 - 507_500 + 200_000);
    const team = nodes(body.tree.expenses).find((n: any) => n.key === 'team:FINANCE');
    expect([team.code, team.amountSen]).toEqual(['900-S100', 80_000]);
    expect(nodes(body.tree.expenses).find((n: any) => n.kind === 'account' && n.key === '900-S100')).toBeUndefined();
    expect(body.teams.map((t: any) => t.team)).toEqual(['FINANCE']);
    const all = (await h.get(`/departments/all${SEP}`)).body;
    expect(leaf(all.blocks.expenses, '900-S100').cells.ga).toBe(80_000);
    expect(netOf(body)).toBe(all.totals.ga.netProfitSen);
  });
});

describe('GET /departments/lines — the lines behind a figure add up to it', () => {
  const leaves = (n: any): string[] => (n.kind === 'account' ? [n.key ?? n.code] : (n.children ?? []).flatMap(leaves));
  const keysOf = (n: any) => encodeURIComponent(leaves(n).join(','));
  /* Houzs's books start on 1 September with opening stock; the ledger's own stock line is the P&L's to set aside. */
  const booked = (over: Record<string, Row[]> = {}) => world({
    acc_company_settings: [{ company_id: CO, books_start_date: '2026-09-01', opening_stock: { customer: 300_000 } }],
    v_gl_entries: [
      ...LEDGER.map((r) => ({ ...r })),
      gl('600-0001', 77_777, 0, { entry_date: '2026-09-30', notes: 'MONTH CLOSE' }),
      gl('900-P001', 123_456, 0, { company_id: 2, line_id: 'other-co' }),
      gl('900-P001', 1_500, 0, { entry_date: '2026-10-12' }),
      gl('900-S100', 60_000, 0, { notes: "IT SALARY - OCT'26", entry_date: '2026-10-31' }),
    ],
    ...over,
  });
  const shop = () => booked({ acc_department_settings: [{ company_id: CO, ga_share_bp: 800, plan: SHOP_PLAN }] });
  const both = '&from=2026-09-01&to=2026-10-31';
  const months = ['2026-09', '2026-10'];
  const range = (m: string | null) => (m ? `&from=${m}-01&to=${m === '2026-09' ? '2026-09-30' : '2026-10-31'}` : both);
  const cellOf = (n: any, m: string | null) => (m ? (n.cells?.[m] ?? 0) : months.reduce((x, k) => x + (n.cells?.[k] ?? 0), 0));

  test('a department as booked (the Showroom): every account, category and block, each month and the Total', async () => {
    const h = harness(shop(), undefined, NO_PROJECTS);
    const dept = (await h.get(`/departments/dept?d=showroom&dbasis=actual${both}`)).body;
    expect(dept.basis).toBe('actual');
    let checked = 0;
    for (const block of BLOCKS) {
      for (const n of nodes(dept.tree[block])) {
        for (const m of [...months, null]) {
          const res = await h.get(`/departments/lines?view=dept&d=showroom&dbasis=actual&block=${block}&keys=${keysOf(n)}${range(m)}`);
          expect(res.status).toBe(200);
          expect(res.body.totalSen, `${block} ${n.id} ${m ?? 'Total'}`).toBe(cellOf(n, m));
          expect(res.body.lines.reduce((x: number, l: any) => x + l.sen, 0)).toBe(cellOf(n, m));
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
    /* Opening stock is the books' own, not the ledger's month-close line on the same account. */
    const stock = await h.get(`/departments/lines?view=dept&d=showroom&dbasis=actual&block=costOfSales&keys=600-0001${SEP_AND}`);
    expect(stock.body.lines.map((l: any) => [l.source, l.sen, l.dept])).toEqual([['stock_opening', 300_000, 'showroom']]);
  });

  test("All in Actual over two months: every figure of every column and of the Total opens to its lines, the stock the range's; the Total is the Overall P&L", async () => {
    const h = harness(booked());
    const all = (await h.get(`/departments/all?dbasis=actual${both}`)).body;
    expectTotalIsOverall(all, (await h.get(`/accounting/reports/pnl?${both.slice(1)}`)).body);
    const { opened, wrong } = await openAll(h.get, '/departments/lines', all, both);
    expect(wrong).toEqual([]);
    expect(opened).toBeGreaterThan(20);
    const opening = await h.get(`/departments/lines?view=all&d=all&dbasis=actual&block=costOfSales&keys=600-0001${both}`);
    expect(opening.body.lines.map((l: any) => [l.source, l.month, l.sen])).toEqual([['stock_opening', '2026-09', 300_000]]);
    for (const d of ['exhibition', 'operation', 'logistics', 'ga']) {
      expect(netOf((await h.get(`/departments/dept?d=${d}&dbasis=actual${both}`)).body), d).toBe(all.totals[d].netProfitSen);
    }
  });

  test("the Exhibition on its orders and G&A's page: each month's figure and the Total, row by row", async () => {
    const h = harness(booked());
    const dept = (await h.get(`/departments/dept?d=exhibition${both}`)).body;
    for (const block of BLOCKS) {
      for (const n of nodes(dept.tree[block])) {
        for (const m of [...months, null]) {
          const res = await h.get(`/departments/lines?view=dept&d=exhibition&block=${block}&keys=${keysOf(n)}${range(m)}`);
          expect(res.body.totalSen, `${block} ${n.id} ${m ?? 'Total'}`).toBe(cellOf(n, m));
        }
      }
    }
    /* The payroll account's Exhibition figure: the line naming no team, nothing else. */
    const pay = await h.get(`/departments/lines?view=dept&d=exhibition&block=expenses&keys=900-S100${SEP_AND}`);
    expect(pay.body.lines.map((l: any) => [l.text, l.sen, l.dept])).toEqual([["GROSS SALARY - SEP'26", 20_000, 'exhibition']]);
    const ga = (await h.get(`/departments/dept?d=ga${both}`)).body;
    let checked = 0;
    for (const block of BLOCKS) {
      for (const n of nodes(ga.tree[block])) {
        for (const m of [...months, null]) {
          const res = await h.get(`/departments/lines?view=ga&block=${block}&keys=${keysOf(n)}${range(m)}`);
          expect(res.body.totalSen, `G&A ${block} ${n.id} ${m ?? 'Total'}`).toBe(cellOf(n, m));
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(10);
    const it = await h.get(`/departments/lines?view=ga&block=expenses&keys=team:IT${both}`);
    expect(it.body.lines.map((l: any) => [l.team, l.text, l.sen])).toEqual([['IT', "IT SALARY - OCT'26", 60_000]]);
  });

  test("on orders, sales and cost of sales open their orders, one line each, and every figure of All opens (owner 2026-12-30: 「我说的点不开是点不开看detail ledger」)", async () => {
    const order = (doc_no: string, so_date: string, status: string, debtor_name: string, over: Row = {}): Row => ({ company_id: CO, doc_no, so_date, status, debtor_name, delivery_fee_sen: 0, ...over });
    const item = (doc_no: string, item_group: string, total_sen: number, line_cost_sen: number, over: Row = {}): Row => (
      { company_id: CO, doc_no, item_group, item_code: `${item_group}-1`, qty: 1, total_sen, unit_cost_sen: line_cost_sen, line_cost_sen, cancelled: false, ...over });
    const h = harness(booked({
      mfg_sales_orders: [
        order('HC-SO-1', '2026-09-05', 'CONFIRMED', 'BUYER ONE'), order('HC-SO-2', '2026-09-28', 'DELIVERED', 'BUYER TWO', { delivery_fee_sen: 15_000 }), order('HC-SO-3', '2026-10-02', 'ON_HOLD', 'BUYER THREE'),
        order('HC-SO-4', '2026-09-06', 'DRAFT', 'NOT YET'), order('HC-SO-5', '2026-09-07', 'CANCELLED', 'NO MORE'), order('SO-X', '2026-09-08', 'CONFIRMED', "ANOTHER COMPANY'S", { company_id: 2 }),
      ],
      mfg_sales_order_items: [
        item('HC-SO-1', 'BEDFRAME', 2_500_000, 1_000_000), item('HC-SO-2', 'MATTRESS', 800_000, 300_000), item('HC-SO-2', 'SOFA', 999_000, 400_000, { cancelled: true }),
        item('HC-SO-3', 'ACCESSORY', 40_000, 12_000), item('HC-SO-3', 'MATTRESS', 60_000, 0), item('HC-SO-3', 'BEDFRAME', 0, 7_000),
        item('HC-SO-4', 'SOFA', 700_000, 1), item('HC-SO-5', 'SOFA', 600_000, 1), item('SO-X', 'SOFA', 500_000, 1, { company_id: 2 }),
      ],
    }));
    const ask = async (query: string) => (await h.get(`/departments/lines?${query}${both}`)).body;
    const every = 'order:bedframe,order:mattress,order:accessory,order:service';
    const sales = await ask(`view=dept&d=exhibition&block=tradingIncome&keys=${every}`);
    expect(sales.lines.map((l: any) => [l.id, l.day, l.month, l.doc, l.text, l.sen])).toEqual([
      ['order:HC-SO-1', '2026-09-05', '2026-09', 'HC-SO-1', 'BUYER ONE', 2_500_000],
      ['order:HC-SO-2', '2026-09-28', '2026-09', 'HC-SO-2', 'BUYER TWO', 815_000],
      ['order:HC-SO-3', '2026-10-02', '2026-10', 'HC-SO-3', 'BUYER THREE', 100_000],
    ]);
    expect(sales.lines[0]).toMatchObject({ source: 'order', accountCode: '', accountName: null, ref: null, dept: 'exhibition', document: { kind: 'SO', id: 'HC-SO-1', number: 'HC-SO-1' } });
    const cost = await ask(`view=dept&d=exhibition&block=costOfSales&keys=${every}`);
    expect(cost.lines.map((l: any) => [l.doc, l.sen])).toEqual([['HC-SO-1', 1_000_000], ['HC-SO-2', 300_000], ['HC-SO-3', 19_000]]);
    expect((await ask('view=dept&d=exhibition&block=tradingIncome&keys=order:service')).lines.map((l: any) => [l.doc, l.sen])).toEqual([['HC-SO-2', 15_000]]);
    expect((await ask('view=dept&d=exhibition&block=costOfSales&keys=order:mattress')).lines.map((l: any) => [l.doc, l.sen])).toEqual([['HC-SO-2', 300_000]]);

    const all = (await h.get(`/departments/all?dbasis=performance${both}`)).body;
    expect(all.totals.total).toMatchObject({ tradingIncomeSen: 3_415_000, costOfSalesSen: 1_319_000 });
    const { opened, wrong } = await openAll(h.get, '/departments/lines', all, both);
    expect(wrong).toEqual([]);
    expect(opened).toBeGreaterThan(30);

    /* What the orders replace opens nothing in the selling department; nothing else has orders behind it. */
    for (const query of [
      'view=dept&d=exhibition&block=tradingIncome&keys=501-0000', 'view=all&d=all&block=tradingIncome&keys=501-0000', 'view=ga&block=tradingIncome&keys=order:bedframe',
      'view=dept&d=exhibition&dbasis=actual&block=tradingIncome&keys=order:bedframe', 'view=dept&d=exhibition&block=expenses&keys=order:bedframe',
    ]) expect(await ask(query), query).toMatchObject({ lines: [], totalSen: 0 });
  });

  test("with lines the layout has in other blocks (owner 2026-12-28: 「P&L 也要能随便拖， total sub total会自动算」): every row still opens to lines that add up to it, and no profit moves", async () => {
    const at = (code: string) => ({ kind: 'account', code });
    const group = (id: string, codes: string[]) => ({ kind: 'category', id, label: id, children: codes.map(at) });
    const moved = [{ report: 'pnl', updated_at: '2026-12-29T02:00:00Z', updated_by: 'T', tree: { version: 1, blocks: {
      tradingIncome: [at('501-0000'), group('less', ['900-R009'])],
      costOfSales: [group('deliver', ['600-0001', '900-R004', '900-T005', '599-0000'])],
      otherIncome: [group('people', ['900-S100', '900-B003'])],
      expenses: [at('900-P001')],
      taxation: [at('900-D100')],
    } } }];
    const opens = async (h: ReturnType<typeof harness>, tree: any, query: string, cells: Array<[string, (n: any) => number]>): Promise<number> => {
      let checked = 0;
      for (const block of BLOCKS) {
        for (const n of nodes(tree[block])) {
          for (const [rest, cell] of cells) {
            const res = await h.get(`/departments/lines?${query}&block=${block}&keys=${keysOf(n)}${rest}`);
            expect(res.body.totalSen, `${query} ${block} ${n.id}${rest}`).toBe(cell(n));
            checked += 1;
          }
        }
      }
      return checked;
    };
    const byMonth = [...months, null].map((m): [string, (n: any) => number] => [range(m), (n) => cellOf(n, m)]);
    const [on, off] = [harness(booked({ acc_report_layouts: moved })), harness(booked())];

    const all = `/departments/all?dbasis=actual${both}`;
    const [laid, plain] = [(await on.get(all)).body, (await off.get(all)).body];
    const columns = [...laid.columns.map((c: any) => c.key), 'total'];
    for (const col of columns) expect(laid.totals[col].netProfitSen, col).toBe(plain.totals[col].netProfitSen);
    const overall = (await on.get(`/accounting/reports/pnl?${both.slice(1)}`)).body;
    for (const k of TOTAL_KEYS) expect(laid.totals.total[k], k).toBe(overall.totals[k]);
    expect(laid.totals.total.grossProfitSen).toBe(plain.totals.total.grossProfitSen - 220_000 - 180_000 - 150_000 + 111_000);
    expect(leaf(laid.blocks.costOfSales, '599-0000')).toMatchObject({ home: 'otherIncome', amountSen: -111_000 });
    const byColumn = columns.map((col: string): [string, (n: any) => number] => [`&d=${col === 'total' ? 'all' : col}${both}`, (n) => n.cells?.[col] ?? 0]);
    expect(await opens(on, laid.blocks, 'view=all&dbasis=actual', byColumn)).toBeGreaterThan(20);

    for (const [d, view] of [['exhibition', 'view=dept&d=exhibition'], ['operation', 'view=dept&d=operation'], ['ga', 'view=ga']] as const) {
      for (const basis of ['actual', 'performance']) {
        const page = `/departments/dept?d=${d}&dbasis=${basis}${both}`;
        const [mine, was] = [(await on.get(page)).body, (await off.get(page)).body];
        expect(mine.perMonth.map((m: any) => [m.netSen, m.baseSen]), `${d} ${basis}`).toEqual(was.perMonth.map((m: any) => [m.netSen, m.baseSen]));
        expect(await opens(on, mine.tree, `${view}&dbasis=${basis}`, byMonth)).toBeGreaterThan(5);
      }
    }
    const ga = (await on.get(`/departments/dept?d=ga${both}`)).body;
    expect(nodes(ga.tree.otherIncome).find((n: any) => n.key === 'team:FINANCE')).toMatchObject({ home: 'expenses', amountSen: -80_000 });
    for (const basis of ['actual', 'performance']) {
      const page = (await on.get(`/departments/all?dbasis=${basis}${both}`)).body;
      expect((await openAll(on.get, '/departments/lines', page, both)).wrong, basis).toEqual([]);
    }
  });

  test("a line names its journal and the document that is filed under, with the page that opens (owner 2026-12-29: 看detail 要可以看到pi或pv reference)", async () => {
    const h = harness(booked({
      accounts: [
        ...ACCOUNTS, account('900-C003', 'COMMISSION ( EVENT )', 'EXPENSES', { department_row: 'sales' }),
        account('360-0050', 'PREPAYMENT COMMISSION', 'CURRENT ASSETS', { account_type: 'ASSET' }),
      ].map((r) => ({ ...r })),
      v_gl_entries: [
        gl('900-P001', 11_000, 0, { je_no: 'JE-B', source_type: 'API', source_doc_no: 'HC-API-1', notes: 'LETTERHEADS' }),
        gl('900-P001', 12_000, 0, { je_no: 'JE-B', source_type: 'API', source_doc_no: 'HC-API-1', notes: 'NAME CARDS' }),
        gl('900-P001', 13_000, 0, { je_no: 'JE-V', source_type: 'PV', source_doc_no: 'HC-PV-1', entry_date: '2026-09-16' }),
        gl('900-P001', 14_000, 0, { je_no: 'JE-N', source_type: 'SCN', source_doc_no: 'HC-SCN-1', entry_date: '2026-09-17' }),
        gl('900-P001', 15_000, 0, { je_no: 'JE-M', source_type: 'MANUAL', source_doc_no: null, entry_date: '2026-09-18' }),
        gl('360-0050', 90_000, 0, { je_no: 'JE-C', account_type: 'ASSET', source_type: 'API', source_doc_no: 'HC-API-2', entry_date: '2026-10-15', notes: "PAYROLL TO COLLECT BACK - SEP'26" }),
      ],
      ap_invoices: [{ id: 'api-1', company_id: CO, invoice_number: 'HC-API-1' }, { id: 'api-2', company_id: CO, invoice_number: 'HC-API-2' }],
      payment_vouchers: [{ id: 'pv-1', company_id: CO, pv_number: 'HC-PV-1', payee_name: 'A PRINTER' }],
      acc_credit_notes: [{ id: 'scn-1', company_id: CO, note_number: 'HC-SCN-1' }],
    }));
    const doc = (kind: string, id: string, number: string) => ({ kind, id, number });
    const ga = await h.get(`/departments/lines?view=ga&dbasis=actual&block=expenses&keys=900-P001${SEP_AND}`);
    expect(ga.body.lines.map((l: any) => [l.sen, l.ref, l.doc, l.document])).toEqual([
      [11_000, 'JE-B', 'HC-API-1', doc('API', 'api-1', 'HC-API-1')], [12_000, 'JE-B', 'HC-API-1', doc('API', 'api-1', 'HC-API-1')],
      [13_000, 'JE-V', 'HC-PV-1', doc('PV', 'pv-1', 'HC-PV-1')], [14_000, 'JE-N', 'HC-SCN-1', doc('SUPPLIER_NOTE', 'scn-1', 'HC-SCN-1')], [15_000, 'JE-M', null, null],
    ]);
    const bill = await h.get(`/departments/lines?view=dept&d=exhibition&dbasis=performance&block=expenses&keys=900-C003${SEP_AND}`);
    expect(bill.body.lines.map((l: any) => [l.source, l.ref, l.doc, l.document])).toEqual([['bill', 'JE-C', 'HC-API-2', doc('API', 'api-2', 'HC-API-2')]]);
  });

  test("only the company's own lines", async () => {
    const h = harness(booked());
    const res = await h.get(`/departments/lines?view=ga&block=expenses&keys=900-P001${SEP_AND}`);
    expect(res.body.lines.map((l: any) => l.id)).not.toContain('other-co');
    expect(res.body.totalSen).toBe(5_000);
    const own = await h.get(`/departments/lines?view=dept&d=ga&block=expenses&keys=900-P001${SEP_AND}`);
    expect(own.body.totalSen).toBe(5_000);
  });

  test('the statements\' right only; a view, a block, a department and accounts that make sense', async () => {
    expect((await harness(world(), ['scm.access']).get(`/departments/lines?view=ga&block=expenses&keys=900-P001${SEP_AND}`)).status).toBe(403);
    const h = harness(world());
    const q = SEP_AND;
    expect((await h.get(`/departments/lines?view=operation&block=expenses&keys=900-P001${q}`)).body.error).toBe('bad_view');
    expect((await h.get(`/departments/lines?view=ga&block=expenses&dbasis=orders&keys=900-P001${q}`)).body.error).toBe('bad_basis');
    expect((await h.get(`/departments/lines?view=ga&block=expenses${q}`)).body.error).toBe('bad_keys');
    expect((await h.get(`/departments/lines?view=dept&d=ga&block=assets&keys=900-P001${q}`)).body.error).toBe('bad_block');
    expect((await h.get(`/departments/lines?view=dept&d=showroom&block=expenses&keys=900-P001${q}`)).body.error).toBe('bad_department');
    expect((await h.get(`/departments/lines?view=dept&d=logisticsx&block=expenses&keys=900-P001${q}`)).body.error).toBe('bad_department');
    /* All's Total and the no-department column open only from All. */
    expect((await h.get(`/departments/lines?view=dept&d=all&block=expenses&keys=900-P001${q}`)).body.error).toBe('bad_department');
    expect((await h.get(`/departments/lines?view=dept&d=none&block=expenses&keys=900-U014${q}`)).body.error).toBe('bad_department');
    expect((await h.get(`/departments/lines?view=all&d=all&block=expenses&keys=900-P001${q}`)).body.totalSen).toBe(5_000);
    expect((await h.get(`/departments/lines?view=all&d=none&block=expenses&keys=900-U014${q}`)).body.totalSen).toBe(20_000);
  });

  test('the Operation sheet: its rows are its lines added up, each line saying where it comes from', async () => {
    const { body } = await harness(world()).get(`/departments/operation${SEP}`);
    const results = new Set(['gross', 'total_expense', 'net', 'net_after']);
    for (const r of body.rows.filter((x: any) => !results.has(x.key))) {
      for (const region of ['PG', 'KL', 'EM']) {
        const sum = body.lines.filter((l: any) => l.row === r.key).reduce((x: number, l: any) => x + l.cells[region], 0);
        expect(sum, `${r.key} ${region}`).toBe(body.perMonth[0].rows[r.key][region]);
      }
    }
    expect(body.lines.filter((l: any) => l.row === 'recruitment').map((l: any) => [l.accountCode, l.text, l.cells.KL])).toEqual([['900-A004', 'WAREHOUSE ASSISTANT - AUG26', 6_000]]);
    expect(body.lines.filter((l: any) => l.row === 'income_2990').map((l: any) => [l.ref, l.party])).toEqual([['HC-ODB-2610-001', '2990 HOME SDN BHD']]);
  });
});

describe("Finance's rates", () => {
  test('the money right only; a percentage from 0 to 100; saved and read back', async () => {
    const sb = world();
    expect((await harness(sb, ['scm.access']).put({ dept: 'ga', pct: 10 })).status).toBe(403);
    const h = harness(sb);
    expect((await h.put({ dept: 'sales', pct: 10 })).body.error).toBe('bad_dept');
    expect((await h.put({ dept: 'ga', pct: 101 })).body.error).toBe('bad_pct');
    expect((await h.put({ dept: 'ga', pct: '10' })).body.error).toBe('bad_pct');
    expect((await h.put({ dept: 'ga', pct: 10 })).body).toEqual({ ok: true, dept: 'ga', bp: 1_000 });
    expect((await h.put({ dept: 'operation', pct: 6.5 })).body).toEqual({ ok: true, dept: 'operation', bp: 650 });
    expect((await h.get(`/departments/dept?d=ga${SEP_AND}`)).body.perMonth[0].betweenSen).toBe(250_000);
    const op = await h.get(`/departments/operation${SEP}`);
    expect(op.body.perMonth[0].rows.do_income).toEqual({ PG: 65_000, KL: 195_000, EM: 0 });
    expect(op.body.rows.find((r: any) => r.key === 'do_income').label).toBe('6.5% Income from Delivery Order');
    /* Merchandise's rate sits with its accounts: saving it keeps them. */
    expect((await h.put({ dept: 'merchandise', pct: 2.5 })).body).toEqual({ ok: true, dept: 'merchandise', bp: 250 });
    expect((await h.get(`/departments/dept?d=exhibition${SEP_AND}`)).body.rates.merchandiseBp).toBe(250);
  });

  test("merchandise's rate keeps the accounts it stands in for", async () => {
    const sb = world({ acc_department_settings: [{ company_id: CO, plan: HOUZS_PLAN, charges: { merchandiseBp: 200, merchandise: ['900-T009'], setupDismantle: ['900-T031'] } }] });
    const h = harness(sb);
    expect((await h.put({ dept: 'merchandise', pct: 3 })).body.bp).toBe(300);
    const plan = (await h.get('/departments/plan')).body;
    expect(plan.branches.map((b: any) => b.key)).toEqual(['setupDismantle']);
    expect((await h.get(`/departments/all${SEP}`)).body.rates.merchandiseBp).toBe(300);
  });

  /* Owner 2026-12-29: 「应该是用percentage的16%， above 400k 14%」, for a company with no Operation department. */
  describe('operating and logistics', () => {
    const settings = () => [{ company_id: CO, performance_opex_rate_bp: 1_600, performance_opex_account: '900-O001', performance_opex_also: ['900-T004'], books_start_date: '2026-01-01' }];
    const shop = (tables: { acc_company_settings: Row[] }) => harness(world({ ...tables, acc_department_settings: [{ company_id: CO, ga_share_bp: 800, plan: SHOP_PLAN }] }), undefined, NO_PROJECTS);
    const operatingOf = async (h: ReturnType<typeof harness>) => (await h.get(`/departments/dept?d=showroom${SEP_AND}`)).body.operating;

    test('the two rates saved and read back, the accounts and the rest of the row kept; the second one taken off', async () => {
      const tables = { acc_company_settings: settings() as Row[] };
      const h = shop(tables);
      expect(await operatingOf(h)).toEqual({ rateBp: 1_600, above: null, accounts: ['900-O001', '900-T004'] });
      expect((await h.put({ dept: 'operating', pct: 15.55, above: { sen: 30_000_000, pct: 13.1 } })).body).toEqual({ ok: true, dept: 'operating', bp: 1_555, above: { sen: 30_000_000, bp: 1_310 } });
      expect(tables.acc_company_settings).toEqual([expect.objectContaining({
        ...settings()[0], performance_opex_rate_bp: 1_555, performance_opex_above_sen: 30_000_000, performance_opex_above_rate_bp: 1_310, updated_by: 'Finance',
      })]);
      expect(await operatingOf(h)).toEqual({ rateBp: 1_555, above: { sen: 30_000_000, bp: 1_310 }, accounts: ['900-O001', '900-T004'] });
      expect((await h.put({ dept: 'operating', pct: 0, above: null })).body).toEqual({ ok: true, dept: 'operating', bp: 0, above: null });
      expect(tables.acc_company_settings[0]).toMatchObject({ performance_opex_rate_bp: 0, performance_opex_above_sen: null, performance_opex_above_rate_bp: null });
    });

    test('the money right only; both rates checked, the second one never guessed; not for a company with an Operation department', async () => {
      const tables = { acc_company_settings: settings() as Row[] };
      const h = shop(tables);
      const refused = async (body: object) => { const r = await h.put({ dept: 'operating', ...body }); return [r.status, r.body.error]; };
      for (const pct of [101, -1, 16.005, '16', null]) expect(await refused({ pct, above: null }), String(pct)).toEqual([400, 'bad_pct']);
      const second = [undefined, 14, {}, { sen: 40_000_000 }, { pct: 14 }, { sen: 0, pct: 14 }, { sen: 1.5, pct: 14 }, { sen: '40000000', pct: 14 }, { sen: 40_000_000, pct: 101 }];
      for (const above of second) expect(await refused({ pct: 16, above }), JSON.stringify(above)).toEqual([400, 'bad_above']);
      expect(tables.acc_company_settings).toEqual(settings());
      expect((await harness(world(), ['scm.access']).put({ dept: 'operating', pct: 16, above: null })).status).toBe(403);
      const houzs = harness(world({ acc_company_settings: settings() }));
      expect((await houzs.put({ dept: 'operating', pct: 16, above: null })).body.error).toBe('bad_dept');
      const pages = await Promise.all(['exhibition', 'operation', 'logistics', 'ga'].map(async (d) => (await houzs.get(`/departments/dept?d=${d}${SEP_AND}`)).body.operating));
      expect([...pages, (await houzs.get(`/departments/all${SEP}`)).body.operating]).toEqual(Array(5).fill(null));
    });

    test('any rate of two decimals is taken: 0.07, 1.1 and 2.01 are no whole number of hundredths to a computer', async () => {
      const h = harness(world());
      for (const [pct, bp] of [[0.07, 7], [1.1, 110], [2.01, 201], [99.99, 9_999]]) expect((await h.put({ dept: 'ga', pct })).body, String(pct)).toEqual({ ok: true, dept: 'ga', bp });
      expect((await h.put({ dept: 'ga', pct: 1.105 })).body.error).toBe('bad_pct');
    });
  });

  test('a From after the To, or more than 24 months, is refused', async () => {
    const h = harness(world());
    expect((await h.get('/departments/dept?d=ga&from=2026-09-30&to=2026-09-01')).status).toBe(400);
    expect((await h.get('/departments/operation?from=2024-01-01&to=2026-09-30')).status).toBe(400);
  });
});

describe('a supplier\'s rebates, estimated in the Exhibition\'s Performance P&L (owner 2026-11-27: 「做设定框」)', () => {
  /* A made-up supplier and its made-up terms: a sponsor rebate of 12% leaving out ALPHA and
     accessories, a sales rebate of 2% / 4% / 6% from RM 80,000 / 160,000 / 240,000 on the
     purchases less the display sets, a 40% display discount. */
  const RULE = {
    supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, namedWords: ['ALPHA'], accessoryWords: ['PILLOW'],
    salesTiers: [{ fromSen: 8_000_000, bp: 200 }, { fromSen: 16_000_000, bp: 400 }, { fromSen: 24_000_000, bp: 600 }], displayDiscountBp: 4000,
  };
  const pi = (id: string, invoice_date: string, status: string, over: Row = {}): Row => ({
    id, company_id: CO, supplier_id: 'sup-r', invoice_number: `PI-${id}`, invoice_date, status, ...over,
  });
  const pii = (id: string, purchase_invoice_id: string, item_code: string, material_name: string, line_total_sen: number, over: Row = {}): Row => ({
    id, company_id: CO, purchase_invoice_id, item_code, material_name, description: null, line_total_sen, ...over,
  });
  const scn = (id: string, status: string, reason: string, total_sen: number): Row => ({
    id, company_id: CO, kind: 'SCN', status, supplier_id: 'sup-r', note_number: `SCN-${id}`, note_date: '2026-09-25', total_sen, reason,
  });
  const po = (id: string, po_date: string, status: string, over: Row = {}): Row => ({
    id, company_id: CO, supplier_id: 'sup-r', po_number: `HC-PO-${id}`, po_date, status, ...over,
  });
  const poi = (id: string, purchase_order_id: string, qty: number, unit_price_sen: number, discount_sen: number, over: Row = {}): Row => ({
    id, company_id: CO, purchase_order_id, item_code: 'RC-MAT-K', material_name: 'RC MATTRESS K', qty, unit_price_sen, discount_sen, ...over,
  });
  const rebates = (rules: unknown) => world({
    acc_department_settings: [{ company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: HOUZS_PLAN, supplier_rebates: rules }],
    suppliers: [
      { id: 'sup-r', company_id: CO, code: '400-R001', name: 'REBATE CO' },
      { id: 'sup-elsewhere', company_id: 2, code: '400-R009', name: 'ANOTHER COMPANY\'S' },
    ],
    purchase_invoices: [
      pi('p1', '2026-09-05', 'POSTED'),
      pi('p2', '2026-09-20', 'CANCELLED'),
      pi('p3', '2026-09-21', 'DRAFT'),
      pi('p4', '2026-10-02', 'PAID'),
      pi('px', '2026-09-05', 'POSTED', { company_id: 2, supplier_id: 'sup-elsewhere' }),
    ],
    purchase_invoice_items: [
      pii('i1', 'p1', 'RC-MAT-K', 'RC MATTRESS K', 30_000_000),
      pii('i2', 'p1', 'RC-ALPHA-Q', 'RC ALPHA MATTRESS Q', 5_000_000),
      pii('i3', 'p1', 'RC-PIL', 'RC COOL CUSHION', 2_000_000),
      pii('i4', 'p2', 'RC-MAT-K', 'RC MATTRESS K', 9_000_000),
      pii('i5', 'p3', 'RC-MAT-K', 'RC MATTRESS K', 8_000_000),
      pii('i6', 'p4', 'RC-MAT-K', 'RC MATTRESS K', 6_000_000),
      pii('ix', 'px', 'RC-MAT-K', 'RC MATTRESS K', 7_000_000, { company_id: 2 }),
    ],
    mfg_products: [
      { company_id: CO, code: 'RC-MAT-K', category: 'MATTRESS' },
      { company_id: CO, code: 'RC-ALPHA-Q', category: 'MATTRESS' },
      { company_id: CO, code: 'RC-PIL', category: 'ACCESSORY' },
    ],
    ap_invoices: [{ id: 'a1', company_id: CO, supplier_id: 'sup-r', invoice_number: 'API-1', invoice_date: '2026-09-12', status: 'PAID' }],
    ap_invoice_lines: [
      { id: 'al1', company_id: CO, invoice_id: 'a1', description: 'RC SOFT PILLOW', amount_sen: 1_000_000 },
      { id: 'al2', company_id: CO, invoice_id: 'a1', description: 'RC MATTRESS SS', amount_sen: 4_000_000 },
    ],
    acc_credit_notes: [
      scn('n1', 'POSTED', 'DISPLAY DISCOUNT - SEP', 1_000_000),
      scn('n2', 'DRAFT', 'DISPLAY DISCOUNT - SEP', 500_000),
      scn('n3', 'POSTED', 'SALES REBATE - SEP', 3_000_000),
    ],
    purchase_orders: [
      po('o1', '2026-09-08', 'RECEIVED'),
      po('o2', '2026-09-15', 'CANCELLED'),
      po('o3', '2026-09-16', 'DRAFT'),
      po('o4', '2026-10-03', 'SUBMITTED'),
      po('ox', '2026-09-08', 'RECEIVED', { company_id: 2, supplier_id: 'sup-elsewhere' }),
    ],
    purchase_order_items: [
      poi('d1', 'o1', 1, 2_000_000, 800_000),
      poi('d2', 'o1', 1, 1_000_000, 399_950),
      poi('d3', 'o1', 2, 500_000, 100_000),
      poi('d4', 'o1', 1, 900_000, 0),
      poi('d5', 'o2', 1, 2_000_000, 800_000),
      poi('d6', 'o3', 1, 2_000_000, 800_000),
      poi('d7', 'o4', 1, 2_000_000, 800_000),
      poi('dx', 'ox', 1, 2_000_000, 800_000, { company_id: 2 }),
    ],
  });
  /* September: bills RM 420,000 (the posted invoice's RM 370,000, the AP invoice's RM 50,000; the
     cancelled, the draft, October's and another company's left out); ALPHA RM 50,000 and
     accessories RM 30,000 (the product's category, the AP line's PILLOW) off the sponsor's
     base = RM 340,000 → 12% = RM 40,800; the posted display note RM 10,000 ÷ 40% = display
     sets RM 25,000 off the sales base = RM 395,000, past RM 240,000 → 6% = RM 23,700.
     The display discount on September's POs (owner 2026-11-28: the PO's own discount): the
     received PO's two lines at 40% off — RM 8,000 and RM 3,999.50, a sen-rounded 40% — and
     not its 10% line, its undiscounted line, the cancelled or the draft PO, October's or
     another company's = RM 11,999.50. */
  const SPONSOR = 4_080_000;
  const SALES = 2_370_000;
  const DISPLAY = 1_199_950;
  const figure = (tree: any, id: string) => nodes(tree.otherIncome).find((n: any) => n.id === id);
  test('Performance: the estimates under the Exhibition\'s other income, and the rules it keeps; Actual and a company without rules have none', async () => {
    const h = harness(rebates([RULE]));
    const perf = await h.get(`/departments/dept?d=exhibition&dbasis=performance${SEP_AND}`);
    expect(perf.status).toBe(200);
    expect(figure(perf.body.tree, 'rebate:400-R001:sponsor')).toMatchObject({ cells: { '2026-09': SPONSOR }, label: expect.stringContaining('REBATE CO sponsor rebate (estimate)') });
    expect(figure(perf.body.tree, 'rebate:400-R001:sales')).toMatchObject({ cells: { '2026-09': SALES } });
    expect(figure(perf.body.tree, 'rebate:400-R001:display')).toMatchObject({
      cells: { '2026-09': DISPLAY }, label: "REBATE CO display discount (estimate) — 40% off the display sets on the month's POs",
    });
    expect(perf.body.rebateRules).toEqual([RULE]);
    const none = await harness(world()).get(`/departments/dept?d=exhibition&dbasis=performance${SEP_AND}`);
    expect(none.body.rebateRules).toEqual([]);
    expect(perf.body.perMonth[0].otherIncomeSen - none.body.perMonth[0].otherIncomeSen).toBe(SPONSOR + SALES + DISPLAY);
    expect(perf.body.perMonth[0].netSen - none.body.perMonth[0].netSen).toBe(SPONSOR + SALES + DISPLAY);
    expect(figure(none.body.tree, 'rebate:400-R001:sponsor')).toBeUndefined();
    const actual = await h.get(`/departments/dept?d=exhibition&dbasis=actual${SEP_AND}`);
    for (const kind of ['sponsor', 'sales', 'display']) expect(figure(actual.body.tree, `rebate:400-R001:${kind}`)).toBeUndefined();
  });

  test('All: the Exhibition\'s column carries them; the other departments do not', async () => {
    const h = harness(rebates([RULE]));
    const withRules = await h.get(`/departments/all?dbasis=performance${SEP_AND}`);
    expect((await openAll(h.get, '/departments/lines', withRules.body, SEP_AND)).wrong).toEqual([]);
    const without = await harness(world()).get(`/departments/all?dbasis=performance${SEP_AND}`);
    expect(withRules.status).toBe(200);
    expect(figure(withRules.body.blocks, 'rebate:400-R001:sponsor').cells).toEqual({ exhibition: SPONSOR, total: SPONSOR });
    expect(withRules.body.totals.exhibition.otherIncomeSen - without.body.totals.exhibition.otherIncomeSen).toBe(SPONSOR + SALES + DISPLAY);
    expect(withRules.body.totals.ga).toEqual(without.body.totals.ga);
    expect(withRules.body.totals.total.netProfitSen - without.body.totals.total.netProfitSen).toBe(SPONSOR + SALES + DISPLAY);
  });

  test('the P&L\'s layout places them as it does an account; one it does not place is under Unassigned; the figures are the same (owner 2026-12-28)', async () => {
    const ids = { sponsor: 'rebate:400-R001:sponsor', sales: 'rebate:400-R001:sales', display: 'rebate:400-R001:display' };
    const placed = rebates([RULE]);
    placed.tables.acc_report_layouts.push({ report: 'pnl', updated_at: '2026-09-14T10:00:00Z', updated_by: 'T', tree: { version: 1, blocks: {
      tradingIncome: [], costOfSales: [], expenses: [], taxation: [],
      otherIncome: [{ kind: 'category', id: 'cat:reb', label: 'Supplier rebates', children: [{ kind: 'account', code: ids.sales }, { kind: 'account', code: ids.sponsor }] }],
    } } });
    const shapeOf = (ns: any[]): unknown[] => ns.map((n) => (n.children.length > 0 ? { [n.label]: shapeOf(n.children) } : n.key));
    for (const [path, treeOf, at] of [
      [`/departments/dept?d=exhibition&dbasis=performance${SEP_AND}`, (b: any) => b.tree, '2026-09'],
      [`/departments/all?dbasis=performance${SEP_AND}`, (b: any) => b.blocks, 'total'],
    ] as const) {
      const [on, off] = [await harness(placed).get(path), await harness(rebates([RULE])).get(path)];
      expect(on.body.layoutAsOf, path).toBe('2026-09-14T10:00:00Z');
      const [group, spare] = treeOf(on.body).otherIncome;
      expect(shapeOf([group]), path).toEqual([{ 'Supplier rebates': [ids.sales, ids.sponsor] }]);
      expect(group.cells[at], path).toBe(SALES + SPONSOR);
      expect(shapeOf([spare]), path).toEqual([{ Unassigned: [...(at === 'total' ? ['599-0000'] : []), ids.display] }]);
      expect(shapeOf(treeOf(off.body).otherIncome.slice(-1)), path).toEqual([{ Unassigned: [ids.sponsor, ids.sales, ids.display] }]);
      expect(at === 'total' ? on.body.totals : on.body.perMonth, path).toEqual(at === 'total' ? off.body.totals : off.body.perMonth);
    }
  });

  test('a figure opened: the rebates\' working month by month, the display discount PO line by PO line, adding up to it', async () => {
    const h = harness(rebates([RULE]));
    const r = await h.get(`/departments/lines?view=dept&dbasis=performance&block=otherIncome&d=exhibition${SEP_AND}&keys=rebate:400-R001:sponsor,rebate:400-R001:sales,rebate:400-R001:display`);
    expect(r.status).toBe(200);
    expect(r.body.totalSen).toBe(SPONSOR + SALES + DISPLAY);
    expect(r.body.lines.map((l: any) => [l.id, l.accountCode, l.accountName, l.source, l.sen])).toEqual([
      ['rebate:400-R001:sales:2026-09', '400-R001', 'REBATE CO sales rebate (estimate)', 'rate', SALES],
      ['rebate:400-R001:sponsor:2026-09', '400-R001', 'REBATE CO sponsor rebate (estimate)', 'rate', SPONSOR],
      ['rebate:400-R001:display:d1', '400-R001', 'REBATE CO display discount (estimate)', 'rate', 800_000],
      ['rebate:400-R001:display:d2', '400-R001', 'REBATE CO display discount (estimate)', 'rate', 399_950],
    ]);
    const sponsor = r.body.lines.find((l: any) => l.id === 'rebate:400-R001:sponsor:2026-09');
    expect(sponsor.text).toBe("12% of RM 340,000.00: the month's REBATE CO bills RM 420,000.00, less ALPHA RM 50,000.00 and accessories RM 30,000.00");
    expect(r.body.lines.find((l: any) => l.id === 'rebate:400-R001:display:d1')).toMatchObject({
      day: '2026-09-08', month: '2026-09', ref: null, doc: 'HC-PO-o1', document: null, text: 'RC-MAT-K RC MATTRESS K: 40% off RM 20,000.00',
    });
    const one = await h.get(`/departments/lines?view=dept&dbasis=performance&block=otherIncome&d=exhibition${SEP_AND}&keys=rebate:400-R001:sales`);
    expect(one.body.totalSen).toBe(SALES);
    const display = await h.get(`/departments/lines?view=dept&dbasis=performance&block=otherIncome&d=exhibition${SEP_AND}&keys=rebate:400-R001:display`);
    expect(display.body.totalSen).toBe(DISPLAY);
    const onAll = await h.get(`/departments/lines?view=all&dbasis=performance&block=otherIncome&d=exhibition${SEP_AND}&keys=rebate:400-R001:sales`);
    expect(onAll.body.totalSen).toBe(SALES);
  });

  test('PUT /departments/rebates: Finance\'s right; checked; a supplier must be the company\'s; the list saved whole and read back', async () => {
    const sb = rebates(null);
    expect((await harness(sb, ['scm.access']).putAt('/departments/rebates', { rules: [RULE] })).status).toBe(403);
    const h = harness(sb);
    const bad = await h.putAt('/departments/rebates', { rules: [{ ...RULE, sponsorBp: 0, salesTiers: [], displayDiscountBp: 0 }] });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toBe('400-R001 earns nothing — give a sponsor rebate rate, a sales rebate tier or a display discount.');
    const elsewhere = await h.putAt('/departments/rebates', { rules: [{ ...RULE, supplierCode: '400-R009' }] });
    expect(elsewhere.status).toBe(400);
    expect(elsewhere.body.error).toBe('unknown_supplier');
    const ok = await h.putAt('/departments/rebates', { rules: [{ ...RULE, supplierCode: '400-r001' }] });
    expect(ok.status).toBe(200);
    expect(sb.tables.acc_department_settings[0]!.supplier_rebates).toEqual([RULE]);
    const read = await h.get(`/departments/dept?d=exhibition&dbasis=performance${SEP_AND}`);
    expect(read.body.rebateRules).toEqual([RULE]);
    expect(figure(read.body.tree, 'rebate:400-R001:sponsor').cells).toEqual({ '2026-09': SPONSOR });
    expect((await h.putAt('/departments/rebates', { rules: [] })).status).toBe(200);
    expect(sb.tables.acc_department_settings[0]!.supplier_rebates).toBeNull();
  });

  /* Owner 2026-12-28. July to September sold 600,000.00 of mattresses and sofas at cost: a forecast month of that cost gives
     back September's own estimates, one of half of it half the purchases. */
  test("the Forecast's Performance view: its bills and terms against the mattress & sofa cost of the 3 months, in none of the averages", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-15T04:00:00Z'));
      const sb = rebates([RULE]);
      const sold = (item_group: string, line_cost_sen: number): Row => ({ company_id: CO, doc_no: 'HC-SO-1', item_group, item_code: item_group, qty: 1, total_sen: 2 * line_cost_sen, unit_cost_sen: line_cost_sen, line_cost_sen, cancelled: false });
      sb.tables.mfg_sales_order_items.push(sold('MATTRESS', 50_000_000), sold('SOFA', 10_000_000));
      const { status, body } = await harness(sb, undefined, NO_PROJECTS).get('/forecast/departments');
      expect(status, JSON.stringify(body)).toBe(200);
      const d = body.departments;
      expect(d.rebates).toMatchObject([{ supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: RULE.salesTiers, costBp: 6500 }]);
      expect(d.rebates[0].lines.map((l: any) => [l.id, l.kind])).toEqual([['rebate:400-R001:sponsor', 'sponsor'], ['rebate:400-R001:sales', 'sales'], ['rebate:400-R001:display', 'display']]);
      expect(d.figures).toEqual([]);
      const month = (cost: number) => departmentMonthFigures({}, {}, {}, [], NO_PURCHASES, { month: '2027-01', events: 1, estimated: 0, amounts: { sales: 100_000_000, cogs_matt_sofa: cost } }, new Set(), d, {}).total.figures.map((f) => f.amountSen);
      expect(month(60_000_000)).toEqual([SPONSOR, SALES, DISPLAY]);
      expect(month(30_000_000)).toEqual([SPONSOR / 2, 790_000, DISPLAY / 2]);
    } finally { vi.useRealTimers(); }
  });

  /* The supplier's own credit notes (owner 2026-12-10: 「可以，做吧」): SPONSORSHIP is the selling
     department's in the books; on orders the estimate stands in for what the rule's supplier
     credited, so its notes are not counted a second time. Another supplier's note stays. */
  test("Performance leaves out the other income the rule's supplier's credit notes booked; Actual keeps it, in the selling department", async () => {
    const sb = rebates([RULE]);
    sb.tables.accounts.push(account('591-0000', 'SPONSORSHIP', 'OTHER INCOMES', { department_row: 'sales' }));
    sb.tables.suppliers.push(
      { id: 'sup-o', company_id: CO, code: '400-O001', name: 'OTHER CO' },
      { id: 'sup-r2', company_id: 2, code: '400-R001', name: "ANOTHER COMPANY'S REBATE CO" },
    );
    sb.tables.acc_credit_notes.push(
      { id: 'n4', company_id: CO, kind: 'SCN', status: 'POSTED', supplier_id: 'sup-r', note_number: 'SCN-n4', note_date: '2026-09-28', total_sen: 2_000_000, reason: 'BOOTH RENTAL SPONSOR - SEP', je_no: 'JE-N4' },
      { id: 'n5', company_id: CO, kind: 'SCN', status: 'POSTED', supplier_id: 'sup-o', note_number: 'SCN-n5', note_date: '2026-09-28', total_sen: 300_000, reason: 'SPONSOR - SEP', je_no: 'JE-N5' },
      // another company's note, under the same supplier code and journal number: not this company's
      { id: 'n6', company_id: 2, kind: 'SCN', status: 'POSTED', supplier_id: 'sup-r2', note_number: 'SCN-n6', note_date: '2026-09-28', total_sen: 300_000, reason: 'SPONSOR - SEP', je_no: 'JE-N5' },
    );
    sb.tables.v_gl_entries.push(
      gl('591-0000', 0, 2_000_000, { account_type: 'INCOME', je_no: 'JE-N4', source_type: 'SCN', entry_date: '2026-09-28', notes: 'BOOTH RENTAL SPONSOR - SEP' }),
      gl('591-0000', 0, 300_000, { account_type: 'INCOME', je_no: 'JE-N5', source_type: 'SCN', entry_date: '2026-09-28', notes: 'SPONSOR - SEP' }),
    );
    const h = harness(sb);
    const actual = await h.get(`/departments/dept?d=exhibition&dbasis=actual${SEP_AND}`);
    expect(actual.status).toBe(200);
    expect(leaf(actual.body.tree.otherIncome, '591-0000').cells).toEqual({ '2026-09': 2_300_000 });
    const ga = await h.get(`/departments/dept?d=ga&dbasis=actual${SEP_AND}`);
    expect(leaf(ga.body.tree.otherIncome, '591-0000')).toBeUndefined();

    const perf = await h.get(`/departments/dept?d=exhibition&dbasis=performance${SEP_AND}`);
    expect(perf.status).toBe(200);
    expect(leaf(perf.body.tree.otherIncome, '591-0000').cells).toEqual({ '2026-09': 300_000 });
    expect(figure(perf.body.tree, 'rebate:400-R001:sponsor').cells).toEqual({ '2026-09': SPONSOR });
    const all = await h.get(`/departments/all?dbasis=performance${SEP_AND}`);
    expect(leaf(all.body.blocks.otherIncome, '591-0000').cells).toEqual({ exhibition: 300_000, total: 300_000 });
    expect((await openAll(h.get, '/departments/lines', all.body, SEP_AND)).wrong).toEqual([]);
    const lines = await h.get(`/departments/lines?view=dept&dbasis=performance&block=otherIncome&d=exhibition${SEP_AND}&keys=591-0000`);
    expect(lines.status).toBe(200);
    expect(lines.body.totalSen).toBe(300_000);
    expect(lines.body.lines.map((l: any) => l.ref)).toEqual(['JE-N5']);
    const booked = await h.get(`/departments/lines?view=dept&dbasis=actual&block=otherIncome&d=exhibition${SEP_AND}&keys=591-0000`);
    expect(booked.body.totalSen).toBe(2_300_000);
  });
});

describe("a monthly cost not recorded yet, at last month's amount (owner 2026-12-02: 像hookka这样, then 要，11 月也补; PR #6196)", () => {
  /* Made-up books from August to October, nothing of these costs recorded in November or December but
     the printing's November bill, seen on 2 December: the salary journal's team lines, the director,
     the booth, the Balakong warehouse, a lorry's petrol (two lines in October), the fair transport and
     the commission release. */
  const pay = (month: string, amounts: [number, number, number, number]): Row[] => {
    const tag = { '2026-08': "AUG'26", '2026-09': "SEP'26", '2026-10': "OCT'26" }[month as '2026-08'];
    const day = `${month}-${month === '2026-09' ? '30' : '31'}`;
    return [
      gl('900-S100', amounts[0], 0, { notes: `FINANCE - SALARY - ${tag}`, entry_date: day }),
      gl('900-S100', amounts[1], 0, { notes: `OPERATION HELPER SALARY - ${tag}`, entry_date: day }),
      gl('900-S100', amounts[2], 0, { notes: `WAREHOUSE OPERATIONS SALARY - ${tag}`, entry_date: day }),
      gl('900-S100', amounts[3], 0, { notes: `GROSS SALARY - ${tag}`, entry_date: day }),
    ];
  };
  const monthly = (code: string, sen: [number, number, number], over: Row = {}): Row[] =>
    (['2026-08', '2026-09', '2026-10'] as const).map((m, i) => gl(code, sen[i]!, 0, { entry_date: `${m}-15`, ...over }));
  const release = (month: string, sen: number): Row[] => [
    gl('900-C003', sen, 0, { entry_date: `${month}-28`, source_type: 'COMMREL', notes: `COMMISSION RELEASE - ${month}` }),
    gl('360-0050', 0, sen, { account_type: 'ASSET', entry_date: `${month}-28`, source_type: 'COMMREL' }),
  ];
  const LEDGER_EST: Row[] = [
    ...pay('2026-08', [80_000, 50_000, 90_000, 20_000]),
    ...pay('2026-09', [80_000, 50_000, 90_000, 20_000]),
    ...pay('2026-10', [82_000, 51_000, 93_000, 21_000]),
    ...monthly('900-D100', [200_000, 200_000, 210_000]),
    ...monthly('900-P001', [5_000, 5_000, 5_000]),
    gl('900-P001', 3_000, 0, { entry_date: '2026-11-20' }),
    ...monthly('900-B003', [300_000, 400_000, 450_000]),
    ...monthly('900-R005', [270_000, 270_000, 270_000]),
    gl('900-P006', 15_000, 0, { entry_date: '2026-08-15' }),
    gl('900-P006', 15_000, 0, { entry_date: '2026-09-15' }),
    gl('900-P006', 9_000, 0, { entry_date: '2026-10-10' }),
    gl('900-P006', 7_000, 0, { entry_date: '2026-10-24' }),
    ...monthly('900-T031', [30_000, 30_000, 32_000], { notes: 'LORRY TO FAIR' }),
    ...release('2026-08', 100_000), ...release('2026-09', 120_000), ...release('2026-10', 130_000),
    gl('360-0050', 140_000, 0, { account_type: 'ASSET', notes: "REVENUE TEAM PAYROLL TO COLLECT BACK - NOV'26", entry_date: '2026-12-01', source_type: 'API', source_doc_no: 'HC-API-7' }),
  ];
  const estimating = (extra: Row[] = []) => world({
    accounts: [
      ...ACCOUNTS.map((r) => ({ ...r })),
      account('900-P006', 'PETROL, TOL AND PARKING - LORI', 'EXPENSES', { logistics_row: 'petrol' }),
      account('900-T031', 'TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)', 'EXPENSES', { department_row: 'exhibition' }),
      account('900-C003', 'COMMISSION ( EVENT )', 'EXPENSES', { department_row: 'sales' }),
      account('360-0050', 'PREPAYMENT COMMISSION', 'CURRENT ASSETS', { account_type: 'ASSET' }),
    ],
    v_gl_entries: [...LEDGER_EST, ...extra].map((r) => ({ ...r })),
    acc_department_settings: [{ company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: HOUZS_PLAN, charges: { setupDismantle: ['900-T031'] } }],
  });
  const NOV_DEC = 'from=2026-11-01&to=2026-12-31';
  const BOTH = { '2026-11': 1, '2026-12': 1 };
  const each = (sen: number, months: Record<string, number> = BOTH) => Object.fromEntries(Object.keys(months).map((m) => [m, sen]));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T04:00:00Z'));
  });
  afterEach(() => { vi.useRealTimers(); });
  test("the selling department: its part of the salaries (October's GROSS SALARY line), the booth and the commission, shaded per month", async () => {
    const h = harness(estimating());
    const d = (await h.get(`/departments/dept?d=exhibition&dbasis=actual&${NOV_DEC}`)).body;
    expect(leaf(d.tree.expenses, '900-S100').cells).toEqual(each(21_000));
    expect(leaf(d.tree.expenses, '900-B003').cells).toEqual(each(450_000));
    expect(leaf(d.tree.expenses, '900-C003').cells).toEqual(each(130_000));
    expect(leaf(d.tree.expenses, '900-T031')).toBeUndefined();
    expect(d.perMonth.map((m: any) => m.expensesSen)).toEqual([601_000, 601_000]);
    expect(d.estimated).toEqual({ '900-B003': each(450_000), '900-C003': each(130_000), '900-S100': each(21_000) });
  });

  test("G&A: Finance's team at October's line and the director, both months; the printing keyed in November is November's own and December's estimate", async () => {
    const g = (await harness(estimating()).get(`/departments/dept?d=ga&dbasis=actual&${NOV_DEC}`)).body;
    expect(g.perMonth.map((m: any) => m.expensesSen)).toEqual([82_000 + 210_000 + 3_000, 82_000 + 210_000 + 3_000]);
    expect(g.estimated).toEqual({ 'team:FINANCE': each(82_000), '900-D100': each(210_000), '900-P001': { '2026-12': 3_000 } });
    expect(g.teams).toEqual([]);
  });

  test("an advance keyed in November (owner 2026-12-07: 要，照这样做): every other team keeps October's pay on its own department; the advance stands as booked", async () => {
    const h = harness(estimating([gl('900-S100', 1_500, 0, { notes: 'STAFF ADVANCED PAYMENT', entry_date: '2026-11-06', source_type: 'PV' })]));
    const op = (await h.get(`/departments/dept?d=operation&dbasis=actual&${NOV_DEC}`)).body;
    expect(leaf(op.tree.expenses, '900-S100').cells).toEqual(each(93_000));
    expect(op.estimated['900-S100']).toEqual(each(93_000));
    const lg = (await h.get(`/departments/dept?d=logistics&dbasis=actual&${NOV_DEC}`)).body;
    expect(leaf(lg.tree.expenses, '900-S100').cells).toEqual(each(51_000));
    const g = (await h.get(`/departments/dept?d=ga&dbasis=actual&${NOV_DEC}`)).body;
    expect(g.estimated['team:FINANCE']).toEqual(each(82_000));
    const ex = (await h.get(`/departments/dept?d=exhibition&dbasis=actual&${NOV_DEC}`)).body;
    expect(leaf(ex.tree.expenses, '900-S100').cells['2026-11']).toBe(1_500);
    expect(ex.estimated['900-S100']?.['2026-11']).toBeUndefined();
  });

  test("Operation, Logistics and Setup & dismantle: the warehouse team and rent, the helpers' pay and the petrol, the fair transport", async () => {
    const h = harness(estimating());
    const op = (await h.get(`/departments/dept?d=operation&dbasis=actual&${NOV_DEC}`)).body;
    expect(leaf(op.tree.expenses, '900-S100').cells).toEqual(each(93_000));
    expect(leaf(op.tree.expenses, '900-R005').cells).toEqual(each(270_000));
    expect(op.estimated).toEqual({ '900-S100': each(93_000), '900-R005': each(270_000) });
    const sheet = (await h.get(`/departments/operation?${NOV_DEC}`)).body;
    expect(sheet.perMonth.map((m: any) => m.rows.manpower_operation.KL)).toEqual([93_000, 93_000]);
    expect(sheet.manpower).toEqual([]);
    expect(sheet.lines.filter((l: any) => l.row === 'rental').map((l: any) => [l.src, l.month, l.cells.KL])).toEqual([['estimate', '2026-11', 270_000], ['estimate', '2026-12', 270_000]]);
    const lg = (await h.get(`/departments/dept?d=logistics&dbasis=actual&${NOV_DEC}`)).body;
    expect(leaf(lg.tree.expenses, '900-P006').cells).toEqual(each(16_000));
    expect(leaf(lg.tree.expenses, '900-S100').cells).toEqual(each(51_000));
    expect(lg.estimated).toEqual({ '900-P006': each(16_000), '900-S100': each(51_000) });
    const report = (await h.get('/logistics/pnl?from=2026-11-01&to=2026-11-30')).body;
    expect(report.rows.find((r: any) => r.key === 'petrol').totalSen).toBe(0);
    const sd = (await h.get(`/departments/dept?d=setupDismantle&dbasis=actual&${NOV_DEC}`)).body;
    expect(leaf(sd.tree.expenses, '900-T031').cells).toEqual(each(32_000));
    expect(sd.estimated).toEqual({ '900-T031': each(32_000) });
  });

  test("All agrees with each department's own page, names what is estimated, and its Total is the Overall P&L", async () => {
    const h = harness(estimating());
    const all = (await h.get(`/departments/all?dbasis=actual&${NOV_DEC}`)).body;
    const own: Record<string, number> = {};
    for (const d of ['exhibition', 'operation', 'logistics', 'setupDismantle', 'ga']) {
      own[d] = (await h.get(`/departments/dept?d=${d}&dbasis=actual&${NOV_DEC}`)).body.perMonth.reduce((a: number, m: any) => a + m.expensesSen, 0);
      expect(all.totals[d].expensesSen, d).toBe(own[d]);
    }
    expect(own).toEqual({ exhibition: 1_202_000, operation: 726_000, logistics: 134_000, setupDismantle: 64_000, ga: 590_000 });
    expect(Object.fromEntries(Object.entries(all.estimated).map(([k, e]) => [k, estSum(e)]))).toEqual({
      exhibition: 1_202_000, operation: 726_000, logistics: 134_000, setupDismantle: 64_000, ga: 587_000, total: 2_713_000,
    });
    expect(all.unassigned.lines).toEqual([]);
    expectTotalIsOverall(all, (await h.get('/accounting/reports/pnl?from=2026-11-01&to=2026-12-31')).body);
  });

  test("a figure's lines add up to it, the estimate one line per account (team) and month, never a ledger line", async () => {
    const h = harness(estimating());
    const d = (await h.get('/departments/lines?view=dept&d=exhibition&block=expenses&dbasis=actual&keys=900-S100,900-B003&from=2026-11-01&to=2026-11-30')).body;
    expect(d.lines.map((l: any) => [l.source, l.month, l.day, l.accountCode, l.sen])).toEqual([
      ['estimate', '2026-11', null, '900-B003', 450_000], ['estimate', '2026-11', null, '900-S100', 21_000],
    ]);
    expect(d.totalSen).toBe(471_000);
    const g = (await h.get('/departments/lines?view=ga&block=expenses&dbasis=actual&keys=team:FINANCE,900-P001&from=2026-11-01&to=2026-12-31')).body;
    expect(g.lines.map((l: any) => [l.source, l.month, l.accountCode, l.team, l.sen])).toEqual([
      ['ledger', '2026-11', '900-P001', null, 3_000], ['estimate', '2026-11', '900-S100', 'FINANCE', 82_000],
      ['estimate', '2026-12', '900-P001', null, 3_000], ['estimate', '2026-12', '900-S100', 'FINANCE', 82_000],
    ]);
    expect(g.totalSen).toBe(3_000 + 82_000 + 3_000 + 82_000);
    const sd = (await h.get('/departments/lines?view=dept&d=setupDismantle&block=expenses&dbasis=actual&keys=900-T031&from=2026-12-01&to=2026-12-31')).body;
    expect(sd.lines.map((l: any) => [l.source, l.sen])).toEqual([['estimate', 32_000]]);
  });

  test("on orders the month's commission bills replace the release, an estimated release too", async () => {
    const h = harness(estimating());
    const d = (await h.get(`/departments/dept?d=exhibition&dbasis=performance&${NOV_DEC}`)).body;
    expect(leaf(d.tree.expenses, '900-C003').cells).toEqual({ '2026-11': 140_000 });
    expect(d.estimated['900-C003']).toBeUndefined();
    expect(d.perMonth.map((m: any) => m.expensesSen)).toEqual([21_000 + 450_000 + 140_000, 21_000 + 450_000]);
    const lines = (await h.get(`/departments/lines?view=dept&d=exhibition&block=expenses&keys=900-C003&${NOV_DEC}`)).body;
    expect(lines.lines.map((l: any) => [l.source, l.sen])).toEqual([['bill', 140_000]]);
    const all = (await h.get(`/departments/all?${NOV_DEC}`)).body;
    expect((await openAll(h.get, '/departments/lines', all, `&${NOV_DEC}`)).wrong).toEqual([]);
    expect(all.totals.exhibition.expensesSen).toBe(611_000 + 471_000);
    expect(estSum(all.estimated.exhibition)).toBe((21_000 + 450_000) * 2);
  });

  test("on orders a month no commission bill is keyed for yet (owner 2026-12-08: 「commission还是空的」): its orders' Event Commission stands in, an estimate; a keyed bill wins", async () => {
    releaseRead.now = {
      code: '900-C003', worked: new Map([['2026-11', 130_000], ['2026-12', 90_000]]), standIn: ['2026-11', '2026-12'],
      standInSen: new Map([['2026-11', 150_000], ['2026-12', 90_000]]), posted: new Map(),
    };
    try {
      const h = harness(estimating());
      const d = (await h.get(`/departments/dept?d=exhibition&dbasis=performance&${NOV_DEC}`)).body;
      expect(leaf(d.tree.expenses, '900-C003').cells).toEqual({ '2026-11': 140_000, '2026-12': 90_000 });
      expect(d.estimated['900-C003']).toEqual({ '2026-12': 90_000 });
      expect(d.commissionStandIn).toEqual({ code: '900-C003', months: ['2026-12'] });
      const lines = (await h.get(`/departments/lines?view=dept&d=exhibition&block=expenses&keys=900-C003&${NOV_DEC}`)).body;
      expect(lines.lines.map((l: any) => [l.source, l.month, l.accountCode, l.sen])).toEqual([['bill', '2026-11', '360-0050', 140_000], ['stand_in', '2026-12', '900-C003', 90_000]]);
      expect(lines.lines[1].text).toBe("Estimate, not posted: no commission bill is keyed for Dec 2026 yet, so its orders' Event Commission amounts stand in");
      expect(lines.totalSen).toBe(230_000);
      const all = (await h.get(`/departments/all?${NOV_DEC}`)).body;
      expect(all.totals.exhibition.expensesSen).toBe(611_000 + 471_000 + 90_000);
      expect((await openAll(h.get, '/departments/lines', all, `&${NOV_DEC}`)).wrong).toEqual([]);
      expect(all.estimated.total['900-C003']).toEqual({ '2026-12': 90_000 });
      expect(all.commissionStandIn).toEqual({ code: '900-C003', months: ['2026-12'] });
      expect([d.commissionBills, all.commissionBills]).toEqual([true, true]);
      for (const other of ['d=exhibition&dbasis=actual', 'd=ga&dbasis=performance']) {
        expect((await h.get(`/departments/dept?${other}&${NOV_DEC}`)).body).toMatchObject({ commissionBills: false, commissionStandIn: null });
      }
    } finally {
      releaseRead.now = null;
    }
  });

  test('an older month, or a range without the last two months, shows the books alone', async () => {
    const h = harness(estimating());
    const oct = 'from=2026-10-01&to=2026-10-31';
    expect((await h.get(`/departments/dept?d=exhibition&dbasis=actual&${oct}`)).body.estimated).toEqual({});
    expect((await h.get(`/departments/all?dbasis=actual&${oct}`)).body.estimated).toEqual({});
    expect((await h.get(`/departments/dept?d=logistics&dbasis=actual&${oct}`)).body.estimated).toEqual({});
  });
});

describe("GET /accounting/forecast/departments — the Forecast's 3-month averages are All's columns on orders over the 3 whole months before this one (owner 2026-12-11)", () => {
  /* The fairs stand in for the sales, the booth setup, merchandise (the terminal charges) and the fair transport; the outsourced
     transport is filed under the event page's transport fee, which the fairs carry no line for. */
  const forecastWorld = () => world({
    accounts: [
      ...ACCOUNTS.map((r) => ({ ...r, pms_row: r.account_code === '900-B003' ? 'setup' : r.account_code === '900-T005' ? 'transport_fee' : null })),
      account('503-0000', 'SERVICE INCOME', 'SALES'),
      account('900-T009', 'TERMINAL INTEREST CHARGES', 'EXPENSES', { department_row: 'exhibition' }),
      account('900-T031', 'TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)', 'EXPENSES', { department_row: 'exhibition', pms_row: 'transport_setup_dismantle' }),
    ],
    v_gl_entries: [
      ...LEDGER.map((r) => ({ ...r })),
      gl('503-0000', 0, 200_000, { account_type: 'INCOME' }),
      gl('900-T009', 7_000, 0, { account_name: 'TERMINAL INTEREST CHARGES' }),
      gl('900-T031', 30_000, 0, { notes: 'LORRY TO KL FAIR - SETUP' }),
      gl('900-P001', 999_999, 0, { company_id: 2 }),
    ],
    acc_department_settings: [{
      company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: HOUZS_PLAN,
      charges: { merchandiseBp: 200, merchandise: ['900-T009'], setupDismantle: ['900-T030', '900-T031'] },
    }],
    acc_item_group_accounts: [
      { company_id: CO, group_code: 'BEDFRAME', sales_account: '501-0000', sales_return_account: '510-0000', purchase_account: '601-0000' },
      { company_id: CO, group_code: 'SERVICE', sales_account: '503-0000', sales_return_account: '510-0000', purchase_account: null },
    ],
    mfg_sales_order_items: [
      { company_id: CO, doc_no: 'HC-SO-1', item_group: 'BEDFRAME', item_code: 'BF-1', qty: 1, total_sen: 2_500_000, unit_cost_sen: 1_000_000, line_cost_sen: 1_000_000, cancelled: false },
      { company_id: CO, doc_no: 'HC-SO-1', item_group: 'SERVICE', item_code: 'SVC-DELIVERY', qty: 1, total_sen: 100_000, unit_cost_sen: 0, line_cost_sen: 0, cancelled: false },
    ],
  });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-15T04:00:00Z'));
  });
  afterEach(() => { vi.useRealTimers(); });

  test("each column's lines over July to September over 3, to the sen, without the accounts the fairs stand in for; the rates as charged; where a keyed line goes", async () => {
    const h = harness(forecastWorld(), undefined, NO_PROJECTS);
    const { status, body } = await h.get('/forecast/departments');
    expect(status, JSON.stringify(body)).toBe(200);
    const d = body.departments;
    expect(d.months).toEqual(['2026-07', '2026-08', '2026-09']);
    expect([d.selling, d.setupDismantle]).toEqual(['exhibition', 'setupDismantle']);
    expect(d.columns.map((x: any) => x.key)).toEqual(['exhibition', 'operation', 'logistics', 'setupDismantle', 'ga', 'none']);

    const all = (await h.get('/departments/all?from=2026-07-01&to=2026-09-30')).body;
    const standIns = new Set(['501-0000', '503-0000', '900-B003', '900-T009', '900-T031']);
    const expected: Record<string, Record<string, number>> = {};
    for (const b of BLOCKS) {
      for (const n of nodes(all.blocks[b])) {
        if (n.kind !== 'account' || !n.code || standIns.has(n.code)) continue;
        for (const col of all.columns) {
          const v = n.cells?.[col.key] ?? 0;
          const avg = Math.sign(v) * Math.round(Math.abs(v) / 3);
          if (avg !== 0) (expected[n.code] ??= {})[col.key] = avg;
        }
      }
    }
    expect(Object.keys(expected).length).toBeGreaterThan(5);
    expect(d.lines).toEqual(expected);
    /* Filed under the transport fee: no stand-in, at its average in Logistics. Only the company's own lines. */
    expect(d.lines['900-T005']).toEqual({ logistics: 50_000 });
    expect(d.lines['900-P001']).toEqual({ ga: 1_667 });
    expect(d.lines['900-D100']).toEqual({ ga: 66_667 });

    expect(d.between.map((x: any) => [x.id, x.payer, x.payee, x.bp, x.averageSen])).toEqual([
      ['charge:ga', 'exhibition', 'ga', 800, 0], ['charge:operation', 'exhibition', 'operation', 700, 0],
      ['charge:logistics', 'operation', 'logistics', 300, 0], ['charge:setupDismantle', 'exhibition', 'setupDismantle', 100, 0],
    ]);
    expect([d.homes['900-D100'], d.homes['900-R005'], d.homes['900-U014'], d.homes['900-B003']]).toEqual(['ga', 'operation', 'none', undefined]);
    expect(d.figures).toEqual([]);
    /* What a typed Sales brings along: the orders' bedframe cost and merchandise at its 2%, of the sales excluding service. */
    expect(d.salesShares).toEqual({ cogs_bedframe: 4000, merchandise: 200 });
  });

  test("a company that sells in its showrooms has no Performance view while it has no Showroom project; the statements' right only", async () => {
    const shop = world({ acc_department_settings: [{ company_id: CO, ga_share_bp: 800, plan: SHOP_PLAN }] });
    expect((await harness(shop, undefined, NO_PROJECTS).get('/forecast/departments')).body).toEqual({ departments: null });
    expect((await harness(forecastWorld(), ['scm.access']).get('/forecast/departments')).status).toBe(403);
  });
});

describe("GET /accounting/forecast/actual-departments — the Forecast's Actual is split as All's Actual columns were over the 3 whole months before this one (owner 2026-12-21)", () => {
  const FULL = ['scm.payment_voucher.post', 'scm.payment_voucher.write'];
  const WINDOW = 'from=2026-07-01&to=2026-09-30';
  const HOUZS = (more: Record<string, Row[]> = {}) => world({
    accounts: [
      ...ACCOUNTS.map((r) => ({ ...r })),
      account('503-0000', 'SERVICE INCOME', 'SALES'), account('601-0000', 'PURCHASES', 'COST OF GOODS SOLD'), account('950-0000', 'TAXATION', 'TAXATION'),
      account('900-T031', 'TRANSPORT FAIR (KL, SLG, MLK, JHR, OTHERS)', 'EXPENSES', { department_row: 'exhibition', pms_row: 'transport_setup_dismantle' }),
    ],
    v_gl_entries: [
      ...LEDGER.map((r) => ({ ...r })),
      gl('501-0000', 0, 2_000_000, { account_type: 'INCOME', entry_date: '2026-08-10' }),
      gl('503-0000', 0, 200_000, { account_type: 'INCOME' }),
      gl('601-0000', 2_400_001, 0, { entry_date: '2026-07-20' }),
      gl('900-T031', 30_000, 0, { notes: 'LORRY TO KL FAIR - SETUP' }),
      gl('900-P001', 999_999, 0, { company_id: 2 }),
      gl('900-P001', 888_888, 0, { entry_date: '2026-10-02' }),
    ],
    acc_department_settings: [{
      company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: HOUZS_PLAN,
      charges: { merchandiseBp: 200, merchandise: ['900-T009'], setupDismantle: ['900-T030', '900-T031'] },
    }],
    acc_item_group_accounts: [
      { company_id: CO, group_code: 'BEDFRAME', sales_account: '501-0000', sales_return_account: '510-0000', purchase_account: '601-0000' },
      { company_id: CO, group_code: 'SERVICE', sales_account: '503-0000', sales_return_account: '510-0000', purchase_account: null },
    ],
    acc_forecast_pnl: [],
    ...more,
  });
  /* 2990's: the Showroom sells and reads its books, G&A beside it. */
  const SHOP = (more: Record<string, Row[]> = {}) => HOUZS({ acc_department_settings: [{ company_id: CO, ga_share_bp: 600, plan: SHOP_PLAN }], ...more });
  const third = (v: number) => Math.sign(v) * Math.round(Math.abs(v) / 3);

  beforeEach(() => {
    clearAutoCache();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-15T04:00:00Z'));
  });
  afterEach(() => { vi.useRealTimers(); });

  for (const [who, make, keys, selling] of [
    ['Houzs', HOUZS, ['exhibition', 'operation', 'logistics', 'setupDismantle', 'ga', 'none'], 'exhibition'],
    ['a shop', SHOP, ['showroom', 'ga', 'none'], 'showroom'],
  ] as const) {
    test(`${who}: each column's lines over July to September over 3, to the sen, every account the forecast has a line for`, async () => {
      const h = harness(make(), undefined, NO_PROJECTS);
      const { status, body } = await h.get('/forecast/actual-departments');
      expect(status, JSON.stringify(body)).toBe(200);
      const d = body.departments;
      expect(d.months).toEqual(['2026-07', '2026-08', '2026-09']);
      expect([d.selling, d.columns.map((x: any) => x.key), d.service]).toEqual([selling, keys, ['503-0000']]);
      const all = (await h.get(`/departments/all?dbasis=actual&${WINDOW}`)).body;
      const expected: Record<string, Record<string, number>> = {};
      for (const b of BLOCKS) {
        for (const n of nodes(all.blocks[b])) {
          if (n.kind !== 'account' || !n.code) continue;
          for (const col of all.columns) {
            const avg = third(n.cells?.[col.key] ?? 0);
            if (avg !== 0) (expected[n.code] ??= {})[col.key] = avg;
          }
        }
      }
      expect(Object.keys(expected).length).toBeGreaterThan(10);
      expect(d.lines).toEqual(expected);
    });

    test(`${who}: a forecast month at the 3-month average gives each department its own Actual over those months, charges included, down to the profit`, async () => {
      const h = harness(make(), FULL, NO_PROJECTS);
      const [all, overall] = [(await h.get(`/departments/all?dbasis=actual&${WINDOW}`)).body, (await h.get(`/accounting/reports/pnl?${WINDOW}`)).body];
      const lines = Object.fromEntries(BLOCKS.flatMap((b) => overall[b].map((l: any) => [l.code, { amtSen: third(l.amountSen) }] as const)).filter(([, x]) => x.amtSen !== 0));
      expect((await h.putAt('/forecast', { months: { '2026-12': lines }, autoFill: { '2026-12': false } })).status).toBe(200);
      const [page, shares] = [(await h.get('/forecast')).body, (await h.get('/forecast/actual-departments')).body.departments];
      const got = actualDepartmentMonth(page.months['2026-12'], {}, {}, {}, page.accounts, page.purchases, shares);
      expect(got.departments.map((x) => x.key)).toEqual(keys);
      for (const x of got.departments) {
        const was = all.totals[x.key] ?? { tradingIncomeSen: 0, costOfSalesSen: 0, otherIncomeSen: 0, expensesSen: 0, betweenSen: 0, profitBeforeTaxSen: 0, netProfitSen: 0 };
        for (const k of ['tradingIncomeSen', 'costOfSalesSen', 'otherIncomeSen', 'expensesSen', 'betweenSen', 'profitBeforeTaxSen', 'netProfitSen'] as const) {
          expect(Math.abs(x.totals[k] - was[k] / 3), `${x.key} ${k}`).toBeLessThan(8);
        }
      }
      expect(Math.abs(got.departments.find((x) => x.key === selling)!.totals.betweenSen)).toBeGreaterThan(100_000);
      expect(got.departments.reduce((n, x) => n + x.totals.netProfitSen, 0)).toBe(got.total.totals.netProfitSen);
    });
  }

  test("the rates between departments are Actual's; an account with no figure in the window goes to the department the Department P&L would give it", async () => {
    const d = (await harness(HOUZS()).get('/forecast/actual-departments')).body.departments;
    expect(d.between.map((x: any) => [x.id, x.payer, x.payee, x.bp, x.averageSen])).toEqual([
      ['charge:ga', 'exhibition', 'ga', 800, 0], ['charge:operation', 'exhibition', 'operation', 700, 0],
      ['charge:logistics', 'operation', 'logistics', 300, 0], ['charge:setupDismantle', 'exhibition', 'setupDismantle', 100, 0],
    ]);
    expect(['501-0000', '601-0000', '599-0000', '950-0000', '900-S100', '900-T031', '900-R005', '900-D100'].map((k) => d.homes[k]))
      .toEqual(['exhibition', 'exhibition', 'ga', 'ga', 'none', 'setupDismantle', 'operation', 'ga']);
    clearAutoCache();
    const shop = (await harness(SHOP(), undefined, NO_PROJECTS).get('/forecast/actual-departments')).body.departments;
    expect(shop.between.map((x: any) => [x.payer, x.payee, x.bp])).toEqual([['showroom', 'ga', 600]]);
    expect(['501-0000', '900-R005'].map((k) => shop.homes[k])).toEqual(['showroom', 'showroom']);
  });

  test("G&A's HQ teams come at the month's average of their own rows on its page, on Actual and on orders", async () => {
    for (const [door, basis] of [['/forecast/actual-departments', 'actual'], ['/forecast/departments', 'performance']] as const) {
      clearAutoCache();
      const h = harness(HOUZS());
      const { teams } = (await h.get(door)).body;
      const page = (await h.get(`/departments/dept?d=ga&dbasis=${basis}&${WINDOW}`)).body;
      const row = nodes(page.tree.expenses).find((n: any) => n.key === 'team:FINANCE');
      expect(teams.map((t: any) => [t.key, t.label, t.code])).toEqual([['team:FINANCE', row.label, '900-S100']]);
      expect(teams[0].averageSen).toBe(third(row.amountSen));
      expect(teams[0].averageSen).toBeGreaterThan(0);
    }
  });

  test("the statements' right only", async () => {
    expect((await harness(HOUZS(), ['scm.access']).get('/forecast/actual-departments')).status).toBe(403);
  });

  test("a figure typed for one department: the company's month at the door every report reads is the departments added up, as the page works them out", async () => {
    const sb = HOUZS();
    const h = harness(sb, FULL);
    const months = { '2026-12': { '501-0000': { amtSen: 9_000_000 }, '601-0000': { bp: 4_000 }, '900-S100': { amtSen: 300_000 }, '900-R005': { amtSen: 90_000 } }, '2027-01': { '501-0000': { amtSen: 100 } } };
    const departments = { '2026-12': { '900-S100': { ga: { amtSen: 1_234_567 } }, '900-R005': { ga: { bp: 100 } }, '501-0000': { ga: { amtSen: 1_000_000 } } } };
    const figures = async () => (await h.get('/forecast/figures?from=2026-12&to=2027-01')).body.months;
    expect((await h.putAt('/forecast', { months, autoFill: { '2026-12': false, '2027-01': false } })).status).toBe(200);
    const before = await figures();
    expect((await h.putAt('/forecast', { months, departments })).status).toBe(200);
    const after = await figures();
    expect(after[1]).toEqual(before[1]);

    const [page, shares] = [(await h.get('/forecast')).body, (await h.get('/forecast/actual-departments')).body.departments];
    expect(page.departments).toEqual(departments);
    const counted = withDepartments({ grid: page.months, revenue: null, autoMonths: [], salesOnly: [], timedSales: {}, rebates: {} }, page.months, page.departments, {}, null, page.accounts, page.purchases, shares);
    const got = actualDepartmentMonth(counted.grid['2026-12']!, {}, departments['2026-12'], counted.usual['2026-12']!, page.accounts, page.purchases, shares);
    expect(after[0].totals).toEqual(got.total.totals);
    for (const k of TOTAL_KEYS) expect(got.departments.reduce((n, x) => n + x.totals[k], 0), k).toBe(after[0].totals[k]);
    const of = (code: string, key: string) => got.departments.find((x) => x.key === key)!.lines.find((l) => l.code === code)?.amountSen;
    expect([of('900-S100', 'ga'), of('501-0000', 'ga'), of('501-0000', 'exhibition')]).toEqual([1_234_567, 1_000_000, 9_000_000]);
    /* 1% of the company's 10,000,000 of sales; the purchase at 40% of them, no longer of 9,000,000. */
    expect([of('900-R005', 'ga'), after[0].lines.find((l: any) => l.code === '601-0000').amountSen]).toEqual([100_000, 4_000_000]);
    expect(after[0].salesSen).toBe(before[0].salesSen + 1_000_000);
  });

  test('when the departments cannot be read, a forecast with a figure typed for one says so instead of leaving it out; the page still opens', async () => {
    const sb = HOUZS({ acc_forecast_pnl: [{ company_id: CO, month: '2026-12', lines: {}, suppliers: {}, departments: { '900-S100': { ga: { amtSen: 5 } } } }] });
    const from = sb.from.bind(sb);
    sb.from = ((t: string) => (t === 'acc_logistics_settings' ? { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: 'down' } }) }) }) } : from(t))) as never;
    const h = harness(sb, FULL);
    const r = await h.get('/forecast/figures?from=2026-12&to=2026-12');
    expect([r.status, r.body.reason]).toEqual([500, 'forecast by department: Logistics cost settings: down']);
    expect((await h.get('/forecast/actual-departments')).status).toBe(500);
    expect((await h.get('/forecast')).status).toBe(200);
  });
});
