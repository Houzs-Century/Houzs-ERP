/* The Financial Dashboard (owner 2026-09-21). Pinned:
     • every ACTUAL figure equals the statement's own route for the same
       period, to the sen — the P&L's totals, the Cash Flow's in / out, the
       Performance P&L's groups, the balance sheet's totals — because the
       Dashboard answers from the same builders over a preloaded window;
     • staff cost is the P&L layout's Salary & related category, other
       expenses the rest; the forecast side reads the same category by code;
     • the forecast is the grid's own arithmetic per month, null where no
       month of the period carries a row; a future period carries no actuals;
     • the cost structure: Spend from the orders' cost per group, Purchase
       from the groups' purchase accounts, Closing stock from the engine by
       product category, Bedding = mattress + bedframe;
     • a period not finished today is partial; a booked month-end is not
       provisional, the open month is;
     • quarters add their months; the door refuses bad queries by sentence,
       answers 403 without the statements' key, and remembers a payload for
       a minute.
   Real handlers, fake PostgREST (fakeSb). */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { buildDashboard, buildDashboardChart, clearDashboardCache, dashboardChartHandler, dashboardForecastMonthHandler, dashboardHandler, parseDashboardQuery, type DashboardForecastMonth, type DashboardPayload } from '../src/scm/routes/accounting-dashboard';
import { balanceSheetReport, pnlReport } from '../src/scm/routes/accounting-reports';
import { receiptsPaymentsReport } from '../src/scm/routes/accounting-rp';
import { performanceReport } from '../src/scm/routes/accounting-performance';
import { forecastFiguresHandler } from '../src/scm/routes/accounting-forecast';
import { clearAutoCache } from '../src/scm/lib/forecast-auto';
import { ORDERS_WITH_PAID } from '../src/scm/routes/accounting-cashflow-forecast';

const CO = 2;
const TODAY = '2026-09-21';

const acc = (code: string, name: string, type: string, section: string | null, over: Row = {}): Row =>
  ({ company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, section, is_active: true, acc_money: false, ...over });
const ACCOUNTS: Row[] = [
  acc('100-0000', 'CAPITAL', 'EQUITY', 'CAPITAL'),
  acc('310-0010', 'BANK', 'ASSET', 'CURRENT ASSETS', { acc_money: true }),
  acc('320-0000', 'CASH', 'ASSET', 'CURRENT ASSETS', { acc_money: true }),
  acc('300-0000', 'AR', 'ASSET', 'CURRENT ASSETS'),
  acc('330-0000', 'STOCK', 'ASSET', 'CURRENT ASSETS'),
  acc('600-0000', 'STOCKS AT BEGINNING', 'EXPENSE', 'COST OF GOODS SOLD'),
  acc('620-0000', 'STOCKS AT END', 'EXPENSE', 'COST OF GOODS SOLD'),
  ...['CUSTOMER', 'DISPLAY', 'SERVICE'].flatMap((b, i) => [
    acc(`330-000${i + 1}`, `STOCK - ${b}`, 'ASSET', 'CURRENT ASSETS', { parent_code: '330-0000' }),
    acc(`600-000${i + 1}`, `STOCKS AT THE BEGINNING OF YEAR - ${b}`, 'EXPENSE', 'COST OF GOODS SOLD', { parent_code: '600-0000' }),
    acc(`620-000${i + 1}`, `STOCKS AT THE END OF YEAR - ${b}`, 'EXPENSE', 'COST OF GOODS SOLD', { parent_code: '620-0000' }),
  ]),
  acc('400-0000', 'AP', 'LIABILITY', 'CURRENT LIABILITIES'),
  acc('500-0003', 'SALES OF SOFA', 'INCOME', 'SALES'),
  acc('601-0003', 'PURCHASE OF SOFA', 'EXPENSE', 'COST OF GOODS SOLD'),
  acc('601-0001', 'PURCHASE OF BEDDING', 'EXPENSE', 'COST OF GOODS SOLD'),
  acc('590-0000', 'RENT RECEIVED', 'INCOME', 'OTHER INCOMES'),
  acc('900-S001', 'SALARY', 'EXPENSE', 'EXPENSES'),
  acc('900-A001', 'ADVERT', 'EXPENSE', 'EXPENSES'),
  acc('950-0000', 'TAXATION', 'EXPENSE', 'TAXATION'),
];
/* The owner's P&L tree, the part that matters here: Salary & related under Administrative expense (the seed's own ids). */
const PNL_LAYOUT = {
  version: 1,
  blocks: {
    expenses: [
      { kind: 'category', id: 'pl:general', label: 'Administrative expense', children: [
        { kind: 'category', id: 'pl:general:salary', label: 'Salary & related', children: [{ kind: 'account', code: '900-S001' }] },
        { kind: 'category', id: 'pl:general:office', label: 'Office & admin', children: [{ kind: 'account', code: '900-A001' }] },
      ] },
    ],
  },
};

let lineNo = 0;
let jeNo = 0;
const names = new Map(ACCOUNTS.map((a) => [String(a.account_code), { name: String(a.account_name), type: String(a.account_type) }]));
/** One journal: [code, dr, cr] lines on a date. */
const je = (date: string, source: string, lines: Array<[string, number, number]>): Row[] => {
  jeNo += 1;
  const no = `JE-${String(jeNo).padStart(3, '0')}`;
  return lines.map(([code, dr, cr]) => {
    lineNo += 1;
    return {
      line_id: `l-${String(lineNo).padStart(4, '0')}`, je_no: no, entry_date: date, source_type: source, source_doc_no: `${source}-${jeNo}`,
      company_id: CO, account_code: code, account_name: names.get(code)?.name ?? code, account_type: names.get(code)?.type ?? '',
      debit_sen: dr, credit_sen: cr, party_type: null, party_code: null, party_name: null, notes: null, posted: true, reversed: false, reversed_by_je: null,
    };
  });
};
const GL: Row[] = [
  ...je('2026-01-01', 'MANUAL', [['310-0010', 50_000, 0], ['100-0000', 0, 50_000]]),
  ...je('2026-08-15', 'SI', [['300-0000', 100_000, 0], ['500-0003', 0, 100_000]]),
  ...je('2026-08-15', 'SOPAY', [['310-0010', 100_000, 0], ['300-0000', 0, 100_000]]),
  ...je('2026-08-16', 'PI', [['601-0003', 60_000, 0], ['400-0000', 0, 60_000]]),
  ...je('2026-08-16', 'PI', [['601-0001', 8_000, 0], ['400-0000', 0, 8_000]]),
  ...je('2026-08-20', 'PV', [['900-S001', 20_000, 0], ['310-0010', 0, 20_000]]),
  ...je('2026-08-21', 'PV', [['900-A001', 5_000, 0], ['310-0010', 0, 5_000]]),
  ...je('2026-08-22', 'RCT', [['310-0010', 3_000, 0], ['590-0000', 0, 3_000]]),
  ...je('2026-08-25', 'PV', [['950-0000', 1_000, 0], ['310-0010', 0, 1_000]]),
  ...je('2026-09-10', 'SOPAY', [['310-0010', 50_000, 0], ['500-0003', 0, 50_000]]),
  ...je('2026-09-12', 'PV', [['900-A001', 2_000, 0], ['310-0010', 0, 2_000]]),
];
const MOVES: Row[] = [
  { company_id: CO, movement_type: 'IN', qty: 1, total_cost_sen: 10_000, movement_date: '2026-08-10', created_at: '2026-08-10T02:00:00Z', item_code: 'SOFA-1', warehouse_id: null, source_doc_type: 'GRN', source_doc_no: 'GRN-1' },
  { company_id: CO, movement_type: 'IN', qty: 2, total_cost_sen: 4_000, movement_date: '2026-09-05', created_at: '2026-09-05T02:00:00Z', item_code: 'MAT-1', warehouse_id: null, source_doc_type: 'GRN', source_doc_no: 'GRN-2' },
];
let itemNo = 0;
const line = (docNo: string, group: string, code: string, totalSen: number, unitCostSen: number): Row => ({
  id: `item-${String(++itemNo).padStart(3, '0')}`, company_id: CO, doc_no: docNo, item_group: group, item_code: code,
  qty: 1, total_sen: totalSen, unit_cost_sen: unitCostSen, line_cost_sen: unitCostSen, cancelled: false,
});
const FORECAST: Row[] = [
  { company_id: CO, month: '2026-09', lines: { '500-0003': { amtSen: 120_000 }, '601-0003': { bp: 6000 }, '900-S001': { amtSen: 20_000 }, '900-A001': { bp: 500 } } },
  { company_id: CO, month: '2026-11', lines: { '500-0003': { amtSen: 150_000 }, '601-0003': { bp: 6000 } } },
];

function world(over: Record<string, Row[]> = {}) {
  lineNo = 0; jeNo = 0; itemNo = 0;
  return fakeSb({
    accounts: ACCOUNTS.map((r) => ({ ...r })),
    v_gl_entries: GL.map((r) => ({ ...r })),
    acc_report_layouts: [{ report: 'pnl', tree: PNL_LAYOUT, updated_at: null, updated_by: null }],
    inventory_movements: MOVES.map((r) => ({ ...r })),
    warehouses: [],
    acc_account_roles: [],
    journal_entries: [{ company_id: CO, source_type: 'STOCKADJ', source_doc_no: 'STOCKADJ-2-2026-08', reversed: false }],
    acc_forecast_pnl: FORECAST.map((r) => ({ ...r })),
    mfg_sales_orders: [
      { company_id: CO, doc_no: 'SO-1', so_date: '2026-08-02', status: 'CONFIRMED', delivery_fee_sen: null },
      { company_id: CO, doc_no: 'SO-2', so_date: '2026-08-20', status: 'DELIVERED', delivery_fee_sen: null },
      { company_id: CO, doc_no: 'SO-3', so_date: '2026-09-03', status: 'CONFIRMED', delivery_fee_sen: null },
    ],
    mfg_sales_order_items: [
      line('SO-1', 'sofa', 'SOFA-1', 300_000, 180_000),
      line('SO-2', 'mattress', 'MAT-1', 100_000, 60_000),
      line('SO-3', 'sofa', 'SOFA-1', 200_000, 120_000),
    ],
    acc_company_settings: [],
    acc_item_group_accounts: [
      { company_id: CO, group_code: 'SOFA', sales_account: '500-0003', sales_return_account: null, purchase_account: '601-0003' },
      { company_id: CO, group_code: 'MATTRESS', sales_account: '500-0001', sales_return_account: null, purchase_account: '601-0001' },
      { company_id: CO, group_code: 'BEDFRAME', sales_account: '500-0001', sales_return_account: null, purchase_account: '601-0001' },
    ],
    mfg_products: [
      { company_id: CO, code: 'SOFA-1', category: 'SOFA' },
      { company_id: CO, code: 'MAT-1', category: 'MATTRESS' },
    ],
    payment_vouchers: [], pv_allocations: [], acc_acquirers: [],
    ...over,
  });
}

function harness(perms: string[] = ['scm.payment_voucher.post'], over: Record<string, Row[]> = {}) {
  const sb = world(over);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Chew', permissions_set: new Set(perms) } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: '2990', name: '2990 Home' }] as never);
    await next();
  });
  app.get('/accounting/dashboard', dashboardHandler as never);
  app.get('/accounting/dashboard/forecast-month', dashboardForecastMonthHandler as never);
  app.get('/accounting/dashboard/chart', dashboardChartHandler as never);
  app.get('/accounting/reports/pnl', pnlReport as never);
  app.get('/accounting/reports/balance-sheet', balanceSheetReport as never);
  app.get('/accounting/reports/receipts-payments', receiptsPaymentsReport as never);
  app.get('/accounting/reports/performance', performanceReport as never);
  return { app, sb };
}
const json = async <T,>(res: Response): Promise<T> => (await res.json()) as T;

beforeEach(() => clearDashboardCache());

describe('parseDashboardQuery', () => {
  test('defaults, limits and the range rule', () => {
    expect(parseDashboardQuery({})).toEqual({ ok: true, query: { granularity: 'month', periods: 12, from: null, to: null } });
    expect(parseDashboardQuery({ granularity: 'quarter' })).toMatchObject({ ok: true, query: { granularity: 'quarter', periods: 8 } });
    expect(parseDashboardQuery({ granularity: 'week' })).toMatchObject({ ok: false });
    expect(parseDashboardQuery({ periods: '0' })).toMatchObject({ ok: false });
    expect(parseDashboardQuery({ periods: '37' })).toMatchObject({ ok: false });
    expect(parseDashboardQuery({ from: '2026-01' })).toMatchObject({ ok: false });
    expect(parseDashboardQuery({ from: '2026-05', to: '2026-01' })).toMatchObject({ ok: false });
    expect(parseDashboardQuery({ from: '2020-01', to: '2026-01' })).toMatchObject({ ok: false });
    expect(parseDashboardQuery({ from: '2026-08', to: '2026-11', periods: '3' })).toEqual({ ok: true, query: { granularity: 'month', periods: 3, from: '2026-08', to: '2026-11' } });
  });
});

/* Step 1 of the forecast port (2026-11-24): a purchase account split by
   supplier is the sum of its suppliers on every reader — the Dashboard's
   forecast totals and its per-group compare read what the Forecast P&L's own
   figures door reads. Made-up figures. */
describe('a purchase line split by supplier', () => {
  test("November's sofa purchases are the sum of its suppliers in the forecast totals and the group compare, the figures door's own numbers", async () => {
    const rows = FORECAST.map((r) => (r.month === '2026-11' ? { ...r, suppliers: { '601-0003': { 'sup-a': { amtSen: 70_000 }, other: { bp: 1000 } } } } : r));
    const { sb, app } = harness(undefined, { acc_forecast_pnl: rows });
    app.get('/accounting/forecast/figures', forecastFiguresHandler as never);
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 2, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    const nov = r.payload.periods[3]!;
    /* 700.00 + 10% of the 1,500.00 sofa sales = 850.00, not the account's own 60% (900.00). */
    expect(nov.forecast).toMatchObject({ salesSen: 150_000, costOfSalesSen: 85_000, grossProfitSen: 65_000, netProfitSen: 65_000 });
    expect(nov.compare!.groups.find((g) => g.key === 'sofa')).toMatchObject({ forecastSalesSen: 150_000, forecastCostSen: 85_000 });
    const fig = await json<{ months: Array<{ totals: { costOfSalesSen: number; grossProfitSen: number; netProfitSen: number } }> }>(await app.request('/accounting/forecast/figures?from=2026-11&to=2026-11'));
    expect(fig.months[0]!.totals).toMatchObject({ costOfSalesSen: nov.forecast!.costOfSalesSen, grossProfitSen: nov.forecast!.grossProfitSen, netProfitSen: nov.forecast!.netProfitSen });
    /* September carries no supplier figure: its 60% stands, as before. */
    expect(r.payload.periods[1]!.forecast).toMatchObject({ costOfSalesSen: 72_000 });
  });

  /* Owner 2026-12-21, 「要，自动填」: the suppliers nobody typed keep their part of the line. */
  describe('with bills to share the line out by', () => {
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(`${TODAY}T04:00:00Z`)); });
    afterEach(() => { vi.useRealTimers(); });
    const SUPPLIERS: Row[] = [
      { id: 'sup-a', company_id: CO, code: '400-A001', name: 'Alpha Trading', status: 'ACTIVE' },
      { id: 'sup-b', company_id: CO, code: '400-B001', name: 'Beta Supplies', status: 'ACTIVE' },
    ];
    const billed = (date: string, supplier: string, sen: number): Row[] =>
      je(date, 'PI', [['601-0003', sen, 0], ['400-0000', 0, sen]]).map((l) => (l.account_code === '400-0000' ? { ...l, party_type: 'SUPPLIER', party_code: supplier } : l));
    const run = async (suppliers: Record<string, unknown>) => {
      clearDashboardCache();
      const rows = FORECAST.map((r) => (r.month === '2026-11' ? { ...r, suppliers } : r));
      const { sb, app } = harness(undefined, { acc_forecast_pnl: rows, suppliers: SUPPLIERS, v_gl_entries: [...GL, ...billed('2026-08-05', '400-A001', 3_000), ...billed('2026-08-30', '400-B001', 1_000)] });
      app.get('/accounting/forecast/figures', forecastFiguresHandler as never);
      const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 2, from: null, to: null }, TODAY, null, null);
      if (!r.ok) throw new Error(r.reason);
      const month = await json<{ month: string; ratios: { grossMarginPct: number } }>(await app.request('/accounting/dashboard/forecast-month?month=2026-11'));
      const fig = await json<{ months: Array<{ totals: { costOfSalesSen: number } }> }>(await app.request('/accounting/forecast/figures?from=2026-11&to=2026-11'));
      return { nov: r.payload.periods[3]!.forecast!, door: fig.months[0]!.totals, month };
    };

    test('nothing typed: the line as it was; one supplier typed: the others keep their part here as on the Forecast P&L', async () => {
      const plain = await run({});
      expect([plain.nov.costOfSalesSen, plain.door.costOfSalesSen, plain.month.ratios.grossMarginPct]).toEqual([90_000, 90_000, 40]);
      /* 900.00 of sofa: Alpha's three quarters 675.00, Beta's 225.00; Alpha typed at 700.00. */
      const typed = await run({ '601-0003': { 'sup-a': { amtSen: 70_000 } } });
      expect([typed.nov.costOfSalesSen, typed.door.costOfSalesSen, typed.month.ratios.grossMarginPct]).toEqual([92_500, 92_500, 38.3]);
    });
  });
});

/* A figure typed on a department's page of the Forecast P&L (owner 2026-12-21) counts in the company's month here as on
   the Forecast P&L's own door. Made-up figures. */
describe('a forecast figure typed for one department', () => {
  test("November's salary and sales are the departments added up, the figures door's own numbers; September's stand", async () => {
    const departments = { '900-S001': { ga: { amtSen: 30_000 } }, '500-0003': { ga: { amtSen: 50_000 } } };
    const rows = FORECAST.map((r) => (r.month === '2026-11' ? { ...r, lines: { ...(r.lines as object), '900-S001': { amtSen: 20_000 } }, departments } : r));
    clearAutoCache();
    const { sb, app } = harness(undefined, { acc_forecast_pnl: rows, acc_department_settings: [{ company_id: CO, plan: { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom' } } }] });
    app.get('/accounting/forecast/figures', forecastFiguresHandler as never);
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 2, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    const nov = r.payload.periods[3]!.forecast!;
    /* 1,500.00 typed on All, the Showroom's, and G&A's 500.00; the purchases at 60% of both; the salary 200.00 and G&A's 300.00. */
    expect(nov).toMatchObject({ salesSen: 200_000, costOfSalesSen: 120_000, grossProfitSen: 80_000, expensesSen: 50_000, netProfitSen: 30_000 });
    const fig = await json<{ months: Array<{ salesSen: number; totals: Record<string, number> }> }>(await app.request('/accounting/forecast/figures?from=2026-11&to=2026-11'));
    expect(fig.months[0]!.salesSen).toBe(nov.salesSen);
    expect(fig.months[0]!.totals).toMatchObject({ costOfSalesSen: nov.costOfSalesSen, expensesSen: nov.expensesSen, netProfitSen: nov.netProfitSen });
    expect(r.payload.periods[1]!.forecast).toMatchObject({ costOfSalesSen: 72_000 });
  });
});

describe('buildDashboard — months', () => {
  const build = async () => {
    const { sb, app } = harness();
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 2, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    return { payload: r.payload, app };
  };

  test('the window is the last two months plus the forecast\'s later months; partial and provisional flags', async () => {
    const { payload } = await build();
    expect(payload.periods.map((p) => p.key)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11']);
    expect(payload.periods.map((p) => p.partial)).toEqual([false, true, true, true]);
    expect(payload.periods.map((p) => p.stock.closingProvisional)).toEqual([false, true, true, true]);
    expect(payload.forecastMonths).toEqual(['2026-09', '2026-11']);
    expect(payload.window).toEqual({ from: '2026-08-01', to: '2026-11-30' });
    expect(payload.groups.costStructure.map((g) => g.key)).toEqual(['sofa', 'bedding', 'accessories', 'dining', 'others']);
  });

  test('the default window starts no earlier than the first month with sales — the books\' empty months stay out (owner 2026-09-22); a named range is what was asked', async () => {
    const { sb } = harness();
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 12, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    /* The first sales credit is the SI of 2026-08-15; January's capital journal does not count. */
    expect(r.payload.periods.map((p) => p.key)).toEqual(['2026-08', '2026-09', '2026-10', '2026-11']);
    expect(r.payload.window).toEqual({ from: '2026-08-01', to: '2026-11-30' });
    const ranged = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 12, from: '2026-05', to: '2026-06' }, TODAY, null, null);
    if (!ranged.ok) throw new Error(ranged.reason);
    expect(ranged.payload.periods.map((p) => p.key)).toEqual(['2026-05', '2026-06']);
  });

  test('August\'s actuals are the statements\' own figures — P&L, staff cost off the layout, Cash Flow, Performance, balance sheet', async () => {
    const { payload, app } = await build();
    const aug = payload.periods[0]!;
    const pnl = await json<{ totals: Record<string, number> }>(await app.request('/accounting/reports/pnl?from=2026-08-01&to=2026-08-31'));
    expect(aug.actual).toEqual({
      baseSen: 100_000, salesSen: pnl.totals.tradingIncomeSen, costOfSalesSen: pnl.totals.costOfSalesSen, grossProfitSen: pnl.totals.grossProfitSen,
      otherIncomeSen: pnl.totals.otherIncomeSen, expensesSen: pnl.totals.expensesSen, staffCostSen: 20_000, otherExpensesSen: 5_000,
      profitBeforeTaxSen: pnl.totals.profitBeforeTaxSen, taxationSen: pnl.totals.taxationSen, netProfitSen: pnl.totals.netProfitSen,
    });
    /* And the figures themselves: purchases 68,000 + opening 0 − closing 10,000 = cost of sales 58,000. */
    expect(aug.actual).toMatchObject({ salesSen: 100_000, costOfSalesSen: 58_000, grossProfitSen: 42_000, otherIncomeSen: 3_000, expensesSen: 25_000, taxationSen: 1_000, netProfitSen: 19_000 });

    const rp = await json<{ totals: Record<string, number> }>(await app.request('/accounting/reports/receipts-payments?from=2026-08-01&to=2026-08-31'));
    expect(aug.cashFlow).toMatchObject({ inSen: rp.totals.receiptsTotalSen, outSen: rp.totals.paymentsTotalSen, openingSen: rp.totals.openingTotalSen, closingSen: rp.totals.closingTotalSen });
    expect(aug.cashFlow).toMatchObject({ inSen: 103_000, outSen: 26_000, netSen: 77_000, openingSen: 50_000, closingSen: 127_000 });
    expect(Array.isArray(aug.cashFlow!.tree)).toBe(true);

    const perf = await json<{ groups: Array<{ key: string; salesSen: number; cogsSen: number; gpPct: number | null }>; totals: { gpPct: number | null } }>(await app.request('/accounting/reports/performance?from=2026-08-01&to=2026-08-31'));
    expect(aug.performance!.groups.map((g) => [g.key, g.salesSen, g.cogsSen, g.gpPct])).toEqual(perf.groups.map((g) => [g.key, g.salesSen, g.cogsSen, g.gpPct]));
    expect(aug.performance).toMatchObject({ salesSen: 400_000, cogsSen: 240_000, gpSen: 160_000, totalGpPct: 40 });
    expect(aug.performance!.totalGpPct).toBe(perf.totals.gpPct);

    const bs = await json<{ totals: Record<string, number> }>(await app.request('/accounting/reports/balance-sheet?asOf=2026-08-31'));
    expect(aug.balanceSheet).toMatchObject({ assetsSen: bs.totals.assetsSen, liabilitiesSen: bs.totals.liabilitiesSen, equitySen: bs.totals.equitySen, earningsSen: bs.totals.earningsSen, checkSen: 0 });
    expect(aug.balanceSheet).toMatchObject({ assetsSen: 137_000, liabilitiesSen: 68_000, equitySen: 50_000, earningsSen: 19_000, currentAssetsSen: 137_000, currentLiabilitiesSen: 68_000, inventorySen: 10_000, debtToAssetPct: 49.6 });
    expect(aug.ratios).toEqual({ grossMarginPct: 42, netMarginPct: 19, currentRatio: 2.01, quickRatio: 1.87, roePct: 27.5, roaPct: 13.9 });
  });

  test("a line the P&L's layout has in another block counts there, as the statement prints it; a margin stays a % of the sales (owner 2026-12-28: 「P&L 也要能随便拖」)", async () => {
    const [group] = PNL_LAYOUT.blocks.expenses;
    const [salary, office] = group!.children;
    const tree = { version: 1, blocks: { tradingIncome: [{ kind: 'account', code: '590-0000' }], costOfSales: [salary], expenses: [office] } };
    const { sb, app } = harness(undefined, { acc_report_layouts: [{ report: 'pnl', tree, updated_at: null, updated_by: null }] });
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 2, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    const [aug, sep] = r.payload.periods;
    expect(aug!.actual).toEqual({
      baseSen: 100_000, salesSen: 103_000, costOfSalesSen: 78_000, grossProfitSen: 25_000, otherIncomeSen: 0, expensesSen: 5_000, staffCostSen: 0, otherExpensesSen: 5_000,
      profitBeforeTaxSen: 20_000, taxationSen: 1_000, netProfitSen: 19_000,
    });
    expect(aug!.ratios).toMatchObject({ grossMarginPct: 25, netMarginPct: 19 });
    expect(sep!.forecast).toMatchObject({ baseSen: 120_000, costOfSalesSen: 92_000, grossProfitSen: 28_000, expensesSen: 6_000, staffCostSen: 0, netProfitSen: 22_000 });
    const pnl = await json<{ totals: Record<string, number> }>(await app.request('/accounting/reports/pnl?from=2026-08-01&to=2026-08-31'));
    expect(pnl.totals).toMatchObject({ tradingIncomeSen: 103_000, costOfSalesSen: 78_000, grossProfitSen: 25_000, netProfitSen: 19_000 });
    const month = await json<{ ratios: { grossMarginPct: number } }>(await app.request('/accounting/dashboard/forecast-month?month=2026-09'));
    expect(month.ratios.grossMarginPct).toBe(23.3);
  });

  test('the cost structure: Spend from the orders, Purchase from the bound accounts, Closing stock from the engine by category', async () => {
    const { payload } = await build();
    const aug = payload.periods[0]!.costStructure!.groups;
    expect(aug.map((g) => [g.key, g.spendSen, g.purchaseSen, g.closingStockSen])).toEqual([
      ['sofa', 180_000, 60_000, 10_000],
      ['bedding', 60_000, 8_000, 0],
      ['accessories', 0, 0, 0],
      ['dining', 0, 0, 0],
    ]);
    const sep = payload.periods[1]!.costStructure!.groups;
    expect(sep.map((g) => [g.key, g.spendSen, g.purchaseSen, g.closingStockSen])).toEqual([
      ['sofa', 120_000, 0, 10_000],
      ['bedding', 0, 0, 4_000],
      ['accessories', 0, 0, 0],
      ['dining', 0, 0, 0],
    ]);
  });

  test('performance vs forecast per group: the ledger through the groups\' sales accounts, the Performance P&L by SO date, the forecast through the same accounts — and the sides add up to the statements\' own totals', async () => {
    const { payload } = await build();
    expect(payload.groups.compare.map((g) => g.key)).toEqual(['sofa', 'bedding', 'dining', 'accessories', 'service', 'others']);
    const [aug, sep, oct, nov] = payload.periods;
    /* August: the SI on 500-0003 is the sofa's actual; the two orders are the performance; no forecast row. */
    expect(aug!.compare!.groups.map((g) => [g.key, g.actualSalesSen, g.performanceSalesSen, g.performanceCostSen, g.performanceGpPct, g.forecastSalesSen])).toEqual([
      ['sofa', 100_000, 300_000, 180_000, 40, null],
      ['bedding', 0, 100_000, 60_000, 40, null],
      ['dining', 0, 0, 0, null, null],
      ['accessories', 0, 0, 0, null, null],
      ['service', 0, 0, 0, null, null],
    ]);
    expect(aug!.compare!.totals).toEqual({
      actualSalesSen: aug!.actual!.salesSen, performanceSalesSen: aug!.performance!.salesSen, performanceCostSen: aug!.performance!.cogsSen, performanceGpSen: aug!.performance!.gpSen, performanceGpPct: aug!.performance!.totalGpPct,
      forecastSalesSen: null, forecastCostSen: null, forecastGpSen: null, forecastGpPct: null,
    });
    /* September: the forecast's sofa sales and its purchase account's 60 %. */
    const sofa = sep!.compare!.groups.find((g) => g.key === 'sofa')!;
    expect(sofa).toMatchObject({ actualSalesSen: 50_000, performanceSalesSen: 200_000, performanceCostSen: 120_000, forecastSalesSen: 120_000, forecastCostSen: 72_000, forecastGpSen: 48_000, forecastGpPct: 40 });
    expect(sep!.compare!.totals).toMatchObject({ actualSalesSen: sep!.actual!.salesSen, performanceSalesSen: sep!.performance!.salesSen, forecastSalesSen: sep!.forecast!.salesSen, forecastCostSen: sep!.forecast!.costOfSalesSen, forecastGpSen: sep!.forecast!.grossProfitSen });
    /* The future: no actual and no performance (null, never 0); October has no forecast row, November does. */
    expect(oct!.compare!.totals).toEqual({ actualSalesSen: null, performanceSalesSen: null, performanceCostSen: null, performanceGpSen: null, performanceGpPct: null, forecastSalesSen: null, forecastCostSen: null, forecastGpSen: null, forecastGpPct: null });
    expect(nov!.compare!.totals).toMatchObject({ actualSalesSen: null, performanceSalesSen: null, forecastSalesSen: 150_000, forecastCostSen: 90_000, forecastGpSen: 60_000, forecastGpPct: 40 });
    expect(nov!.compare!.groups.find((g) => g.key === 'sofa')).toMatchObject({ actualSalesSen: null, performanceGpPct: null, forecastSalesSen: 150_000 });
  });

  test('the forecast is the grid\'s arithmetic per month, staff cost by the same category, null where no row; a future period has no actuals', async () => {
    const { payload } = await build();
    const [aug, sep, oct, nov] = payload.periods;
    expect(aug!.forecast).toBeNull();
    expect(sep!.forecast).toEqual({
      baseSen: 120_000, salesSen: 120_000, costOfSalesSen: 72_000, grossProfitSen: 48_000, otherIncomeSen: 0, expensesSen: 26_000, staffCostSen: 20_000, otherExpensesSen: 6_000,
      profitBeforeTaxSen: 22_000, taxationSen: 0, netProfitSen: 22_000,
    });
    expect(oct!.forecast).toBeNull();
    expect(nov!.forecast).toMatchObject({ salesSen: 150_000, costOfSalesSen: 90_000, grossProfitSen: 60_000, netProfitSen: 60_000 });
    for (const p of [oct!, nov!]) {
      expect(p.actual).toBeNull();
      expect(p.performance).toBeNull();
      expect(p.costStructure).toBeNull();
      expect(p.cashFlow).toBeNull();
      expect(p.balanceSheet).toBeNull();
      expect(p.ratios).toEqual({ grossMarginPct: null, netMarginPct: null, currentRatio: null, quickRatio: null, roePct: null, roaPct: null });
    }
    /* The running month reads its own actuals, provisional. */
    expect(sep!.actual).toMatchObject({ salesSen: 50_000, expensesSen: 2_000, staffCostSen: 0, otherExpensesSen: 2_000 });
  });
});

describe('buildDashboard — quarters', () => {
  test('a quarter adds its months and reads as the statement over the whole range', async () => {
    const { sb, app } = harness();
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'quarter', periods: 1, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    expect(r.payload.periods.map((p) => p.key)).toEqual(['2026-Q3', '2026-Q4']);
    const q3 = r.payload.periods[0]!;
    expect(q3).toMatchObject({ label: 'Q3 2026', from: '2026-07-01', to: '2026-09-30', partial: true });
    const pnl = await json<{ totals: Record<string, number> }>(await app.request('/accounting/reports/pnl?from=2026-07-01&to=2026-09-30'));
    expect(q3.actual).toMatchObject({ salesSen: pnl.totals.tradingIncomeSen, netProfitSen: pnl.totals.netProfitSen, staffCostSen: 20_000 });
    expect(q3.actual!.salesSen).toBe(150_000);
    /* Q3's forecast is September's alone; Q4's is November's. */
    expect(q3.forecast).toMatchObject({ salesSen: 120_000 });
    expect(r.payload.periods[1]!.forecast).toMatchObject({ salesSen: 150_000 });
    expect(r.payload.periods[1]!.actual).toBeNull();
  });
});

describe('GET /accounting/dashboard', () => {
  test('403 without the statements\' key', async () => {
    const { app } = harness([]);
    expect((await app.request('/accounting/dashboard')).status).toBe(403);
  });
  test('a bad query is a 400 sentence', async () => {
    const { app } = harness();
    const res = await app.request('/accounting/dashboard?granularity=week');
    expect(res.status).toBe(400);
    expect(await json<{ error: string; message: string }>(res)).toMatchObject({ error: 'bad_query', message: 'granularity must be month or quarter.' });
    expect((await app.request('/accounting/dashboard?from=2026-01')).status).toBe(400);
  });
  test('answers the range named and remembers it for a minute', async () => {
    const { app } = harness();
    const first = await json<DashboardPayload & { cached?: boolean }>(await app.request('/accounting/dashboard?from=2026-08&to=2026-09'));
    expect(first.periods.map((p) => p.key)).toEqual(['2026-08', '2026-09']);
    expect(first.periods[0]!.actual).toMatchObject({ salesSen: 100_000, netProfitSen: 19_000 });
    expect(first.cached).toBeUndefined();
    const again = await json<DashboardPayload & { cached?: boolean }>(await app.request('/accounting/dashboard?from=2026-08&to=2026-09'));
    expect(again.cached).toBe(true);
    expect(again.periods[0]!.actual).toEqual(first.periods[0]!.actual);
    clearDashboardCache();
    const fresh = await json<DashboardPayload & { cached?: boolean }>(await app.request('/accounting/dashboard?from=2026-08&to=2026-09'));
    expect(fresh.cached).toBeUndefined();
  });
});


/* Owner 2026-09-22 (loading 很慢): the preload read its tables one after
   another and the Performance / Cash Flow builders went back to the database
   for every period. Pinned: the window is read ONCE — the tables that were
   read per period are read a single time, and the number of reads does not
   grow with the number of periods. */
describe('buildDashboard — reads', () => {
  const countReads = async (periods: number) => {
    const { sb } = harness();
    const reads: string[] = [];
    const counted = { ...sb, from: (name: string) => { reads.push(name); return sb.from(name); } };
    const r = await buildDashboard(counted, CO, [CO], { granularity: 'month', periods, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    const asked = (fn: string) => sb.rpcCalls.filter((c: { fn: string }) => c.fn === fn).map((c: { args: Record<string, unknown> }) => c.args);
    return { count: (table: string) => reads.filter((n) => n === table).length, asked };
  };

  test('the window is read once — the orders, their lines, the settings, the ledger and the stock a single time, not once per period', async () => {
    const { count, asked } = await countReads(6);
    /* The current month's Forecast Balance Sheet (step 7 of the forecast port) stands on the same reads as the
       actual part (owner 2026-12-21 「一起改」); of its own it reads its open orders, from the Sales Orders list's
       relation since owner 2026-12-18. */
    expect(count('mfg_sales_orders')).toBe(1);
    expect(count(ORDERS_WITH_PAID)).toBe(1);
    expect(count('mfg_sales_order_items')).toBe(1);
    expect(count('inventory_movements'), 'dated and dateless, one read each').toBe(2);
    expect(count('acc_company_settings'), "the Performance P&L's rate, the books' opening").toBe(2);
    expect(count('acc_forecast_pnl')).toBe(1);
    expect(asked('acc_gl_sums')).toEqual([{ p_company_id: CO, p_by_month: true }]);
    expect(count('v_gl_entries'), "payroll teams, three months of supplier bills, the commission's bills and its release, supplier aging then and now, trade finance").toBe(7);
  });

  test('the journals that move money are asked for once a day of the window, in at most twelve stretches however long it is', async () => {
    for (const periods of [2, 6, 12]) {
      const { asked } = await countReads(periods);
      const stretches = asked('acc_gl_cash_lines').map((a) => ({ from: String(a.p_from), to: String(a.p_to) })).sort((x, y) => x.from.localeCompare(y.from));
      expect(stretches.length, `${periods} months`).toBeLessThanOrEqual(12);
      expect(stretches.at(-1)!.to >= '2026-09-30').toBe(true);
      const dayAfter = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      stretches.slice(1).forEach((s, i) => expect(s.from).toBe(dayAfter(stretches[i]!.to)));
    }
  });

  test('the Forecast Balance Sheet and the forecast ratios: from the current month on, by the same formulas as the actual ones', async () => {
    const { sb } = harness();
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 6, from: null, to: null }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    const by = new Map(r.payload.periods.map((p) => [p.key, p]));
    const sep = by.get('2026-09')!;
    /* September is the current month: its month-end forecast beside its actual. */
    const fbs = sep.forecastBalanceSheet!;
    expect(fbs).not.toBeNull();
    expect(fbs.debtToAssetPct).toBe(fbs.assetsSen !== 0 ? Math.round((fbs.liabilitiesSen / fbs.assetsSen) * 1000) / 10 : null);
    expect(sep.forecastRatios).toMatchObject({
      grossMarginPct: 40,
      currentRatio: fbs.currentLiabilitiesSen !== 0 ? Math.round((fbs.currentAssetsSen / fbs.currentLiabilitiesSen) * 100) / 100 : null,
      quickRatio: fbs.currentLiabilitiesSen !== 0 ? Math.round(((fbs.currentAssetsSen - fbs.inventorySen) / fbs.currentLiabilitiesSen) * 100) / 100 : null,
    });
    /* A month before the current one has no forecast sheet yet; its forecast margins still come off its Forecast P&L row, when it has one. */
    for (const p of r.payload.periods.filter((x) => x.key < '2026-09')) expect(p.forecastBalanceSheet).toBeNull();
  });

  test("a past month's forecast, back-calculated one month at a time: its sheet from the month-end before it, its ratios by the same formulas; none without a Forecast P&L row", async () => {
    const { app } = harness();
    const sep = await app.request('/accounting/dashboard/forecast-month?month=2026-09');
    expect(sep.status, await sep.clone().text()).toBe(200);
    const b = (await sep.json()) as DashboardForecastMonth;
    expect(b.month).toBe('2026-09');
    const fbs = b.balanceSheet!;
    expect(fbs).not.toBeNull();
    expect(b.ratios).toMatchObject({
      grossMarginPct: 40,
      currentRatio: fbs.currentLiabilitiesSen !== 0 ? Math.round((fbs.currentAssetsSen / fbs.currentLiabilitiesSen) * 100) / 100 : null,
    });
    const aug = (await (await app.request('/accounting/dashboard/forecast-month?month=2026-08')).json()) as DashboardForecastMonth;
    expect(aug).toEqual({ month: '2026-08', balanceSheet: null, ratios: null });
    expect((await app.request('/accounting/dashboard/forecast-month?month=2026-8')).status).toBe(400);
  });

  test('the number of reads does not grow with the number of periods', async () => {
    const two = await countReads(2);
    const twelve = await countReads(12);
    expect(twelve.length).toBe(two.length);
  });
});

describe('the report charts\' months — GET /accounting/dashboard/chart', () => {
  const RANGE = { from: '2026-08', to: '2026-10' };
  const chart = async (series: 'pnl' | 'cash') => {
    const { sb } = harness();
    const reads: string[] = [];
    const counted = { ...sb, from: (name: string) => { reads.push(name); return sb.from(name); } };
    const r = await buildDashboardChart(counted, CO, [CO], RANGE, TODAY, null, series);
    if (!r.ok) throw new Error(r.reason);
    return { payload: r.payload, reads: new Set(reads), rpcs: new Set(sb.rpcCalls.map((c: { fn: string }) => c.fn)) };
  };
  const dashboard = async () => {
    const { sb } = harness();
    const r = await buildDashboard(sb, CO, [CO], { granularity: 'month', periods: 12, ...RANGE }, TODAY, null, null);
    if (!r.ok) throw new Error(r.reason);
    return r.payload;
  };

  test('the P&L bars are the dashboard\'s own actuals, month for month, without the orders, the forecast or the money journals', async () => {
    const [{ payload, reads, rpcs }, full] = await Promise.all([chart('pnl'), dashboard()]);
    expect(payload.today).toBe(TODAY);
    expect(payload.periods).toEqual(full.periods.filter((p) => p.actual).map((p) => ({ key: p.key, actual: p.actual, cashFlow: null })));
    expect(payload.periods.map((p) => p.key)).toEqual(['2026-08', '2026-09']);
    expect(payload.periods[0]!.actual).toMatchObject({ salesSen: 100_000, costOfSalesSen: 58_000, expensesSen: 25_000, netProfitSen: 19_000 });
    for (const table of ['mfg_sales_orders', ORDERS_WITH_PAID, 'mfg_sales_order_items', 'mfg_products', 'acc_forecast_pnl', 'acc_item_group_accounts', 'payment_vouchers']) expect(reads.has(table), table).toBe(false);
    expect(rpcs.has('acc_gl_cash_lines')).toBe(false);
  });

  test('the cash bars are the dashboard\'s own in, out, net and closing, without the stock, the orders or the forecast', async () => {
    const [{ payload, reads }, full] = await Promise.all([chart('cash'), dashboard()]);
    expect(payload.periods).toEqual(full.periods.filter((p) => p.cashFlow).map((p) => ({
      key: p.key, actual: null,
      cashFlow: { inSen: p.cashFlow!.inSen, outSen: p.cashFlow!.outSen, netSen: p.cashFlow!.netSen, openingSen: p.cashFlow!.openingSen, closingSen: p.cashFlow!.closingSen },
    })));
    expect(payload.periods[0]!.cashFlow).toEqual({ inSen: 103_000, outSen: 26_000, netSen: 77_000, openingSen: 50_000, closingSen: 127_000 });
    for (const table of ['inventory_movements', 'mfg_sales_orders', ORDERS_WITH_PAID, 'mfg_sales_order_items', 'mfg_products', 'acc_forecast_pnl', 'acc_item_group_accounts']) expect(reads.has(table), table).toBe(false);
  });

  test('the door: 403 without the statements\' key, 400 sentences for a bad range or series', async () => {
    expect((await harness([]).app.request('/accounting/dashboard/chart?series=pnl&from=2026-08&to=2026-09')).status).toBe(403);
    const { app } = harness();
    expect((await app.request('/accounting/dashboard/chart?series=pnl')).status).toBe(400);
    expect((await app.request('/accounting/dashboard/chart?series=stock&from=2026-08&to=2026-09')).status).toBe(400);
    const ok = await json<{ periods: Array<{ key: string }> }>(await app.request('/accounting/dashboard/chart?series=cash&from=2026-08&to=2026-09'));
    expect(ok.periods.map((p) => p.key)).toEqual(['2026-08', '2026-09']);
  });
});
