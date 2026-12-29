/* Actual, showroom by showroom, through the handlers over the fake-PostgREST harness (owner 2026-12-29: 「Actual PNL 也是没有each
   showroom」). The rules are scm/lib/department-booked.test.ts, the SQL behind them tests-pg/departmentBookedRead.pg.test.ts;
   pinned here, with made-up figures and names:
     • Actual has the departments and showrooms Performance has, each sale, purchase and stock where its order was sold, what
       names no order in Others;
     • Exhibition, the Showroom and G&A are the Overall P&L, account by account, over a month and over several;
     • the showrooms add up to the Showroom, each pays G&A on its own sales, every figure opens to lines adding up to it;
     • the orders behind the books are read for the company and the months asked, and a failed read is an error. */

import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import type { BookedOrders } from '../src/scm/lib/department-booked';
import { departmentLinesHandler, departmentViewHandler, departmentsAllHandler, departmentsPlanHandler } from '../src/scm/routes/acc-departments';
import { pnlReport } from '../src/scm/routes/accounting-reports';

const CO = 2;
const read = vi.hoisted(() => ({ booked: null as unknown, asked: [] as unknown[] }));
vi.mock('../src/scm/lib/department-booked-read', () => ({
  readBookedOrders: async (_env: unknown, ask: unknown) => { read.asked.push(ask); return read.booked === null ? { ok: false, reason: 'no answer' } : { ok: true, booked: read.booked }; },
}));

const account = (account_code: string, account_name: string, section: string, department_row: string | null = null): Row => ({
  company_id: CO, account_code, account_name, section, is_active: true, parent_code: null,
  account_type: ['SALES', 'SALES ADJUSTMENTS', 'OTHER INCOMES'].includes(section) ? 'INCOME' : 'EXPENSE', logistics_row: null, department_row,
});
const ACCOUNTS: Row[] = [
  account('500-0001', 'SALES OF BEDDING', 'SALES'), account('500-0003', 'SALES OF SOFA', 'SALES'), account('503-0000', 'SERVICE INCOME', 'SALES'), account('509-0000', 'DEPOSITS', 'SALES'),
  account('520-0000', 'DISCOUNT ALLOWED', 'SALES ADJUSTMENTS'),
  account('601-0001', 'PURCHASES OF BEDDING', 'COST OF GOODS SOLD'), account('601-0003', 'PURCHASES OF SOFA', 'COST OF GOODS SOLD'), account('603-0000', 'PURCHASE - TRANSPORT', 'COST OF GOODS SOLD'),
  account('600-0001', 'STOCKS AT THE BEGINNING - CUSTOMER', 'COST OF GOODS SOLD'), account('620-0001', 'STOCKS AT THE END - CUSTOMER', 'COST OF GOODS SOLD'),
  account('599-0000', 'SUNDRY INCOME', 'OTHER INCOMES'), account('900-A001', 'ADVERTISEMENT', 'EXPENSES', 'showroom'), account('900-P001', 'PRINTING', 'EXPENSES', 'ga'),
  account('900-R001', 'RENT - STORE EAST', 'EXPENSES', 'showroom'), account('950-0000', 'TAXATION', 'TAXATION', 'ga'),
];
const gl = (line_id: string, account_code: string, entry_date: string, debit_sen: number, credit_sen: number, over: Row = {}): Row => ({
  company_id: CO, line_id, account_code, account_name: ACCOUNTS.find((a) => a.account_code === account_code)!.account_name, account_type: account_code < '600' ? 'INCOME' : 'EXPENSE', debit_sen, credit_sen, entry_date,
  posted: true, reversed: false, reversed_by_je: null, opening: false, notes: null, je_no: `JE-${line_id}`, source_type: 'MANUAL', source_doc_no: null, ...over,
});
const sold = (line_id: string, code: string, day: string, sen: number, source_type: string) => gl(line_id, code, day, Math.max(-sen, 0), Math.max(sen, 0), { source_type });
const bill = (line_id: string, code: string, day: string, sen: number, invoice: string) => gl(line_id, code, day, sen, 0, { source_type: 'PI', source_doc_no: invoice });

/* Store East is project 10, Store West 11, the fair 20. */
const LEDGER: Row[] = [
  sold('di-east', '509-0000', '2026-09-06', 300_000, 'DI'), sold('cn-east', '509-0000', '2026-10-10', -300_000, 'CN'), sold('si-east', '500-0003', '2026-10-10', 1_000_000, 'SI'),
  sold('di-west', '509-0000', '2026-10-07', 200_000, 'DI'), sold('di-fair', '509-0000', '2026-10-03', 500_000, 'DI'),
  sold('si-lost', '500-0001', '2026-10-21', 40_000, 'SI'), sold('sv-east', '503-0000', '2026-10-10', 5_000, 'SI'),
  gl('manual', '500-0001', '2026-09-30', 0, 7_000), gl('written', '500-0001', '2026-10-30', 0, 900), gl('discount', '520-0000', '2026-10-12', 750, 0, { source_type: 'PV' }),
  bill('pi1-sofa', '601-0003', '2026-09-12', 400_001, 'PI-1'), bill('pi1-bed', '601-0001', '2026-09-12', 90_000, 'PI-1'),
  bill('pi2-sofa', '601-0003', '2026-10-15', 250_000, 'PI-2'), bill('pi2-fee', '603-0000', '2026-10-15', 10_000, 'PI-2'), bill('pi3-bed', '601-0001', '2026-10-16', 8_000, 'PI-3'),
  gl('lorry', '603-0000', '2026-09-20', 1_500, 0, { source_type: 'PV' }),
  gl('rent-sep', '900-R001', '2026-09-07', 45_000, 0), gl('rent-oct', '900-R001', '2026-10-07', 45_000, 0), gl('ad-west', '900-A001', '2026-10-10', 7_000, 0), gl('ad-none', '900-A001', '2026-09-12', 3_000, 0),
  gl('booth', '900-A001', '2026-10-03', 6_000, 0), gl('print', '900-P001', '2026-10-06', 5_000, 0), gl('income', '599-0000', '2026-09-19', 0, 300), gl('tax', '950-0000', '2026-10-31', 1_000, 0),
  gl('other-co', '500-0003', '2026-09-10', 0, 999_999, { company_id: 1 }),
];
const TAGS: Record<string, number> = { written: 11, 'pi3-bed': 10, 'ad-west': 11, booth: 20 };
const move = (id: string, movement_date: string, movement_type: string, total_cost_sen: number): Row => ({
  id, company_id: CO, warehouse_id: 'w1', movement_type, qty: 1, total_cost_sen, source_doc_type: 'GRN', source_doc_no: id, movement_date, created_at: `${movement_date}T00:00:00Z`,
});
const MOVES = [
  move('old', '2026-08-20', 'IN', 20_000), move('display', '2026-08-21', 'IN', 11_000), move('sofas', '2026-09-12', 'IN', 400_001), move('beds', '2026-09-12', 'IN', 90_000),
  move('out-east', '2026-10-10', 'OUT', 320_000), move('fair-in', '2026-10-15', 'IN', 260_000),
];
const order = (project_id: number | null, venue: string, so_date: string) => ({ project_id, venue, so_date, company_id: CO });
const EAST = order(null, 'Store East', '2026-09-05');
const WEST = order(null, 'Store West', '2026-10-07');
const FAIR = order(20, 'Fair Hall', '2026-10-03');
const LOST = order(null, 'Fair Hall', '2026-10-20');
const BOOKED: BookedOrders = {
  journals: [...['di-east', 'cn-east', 'si-east', 'sv-east'].map((l) => ({ jeNo: `JE-${l}`, order: EAST })), { jeNo: 'JE-di-west', order: WEST }, { jeNo: 'JE-di-fair', order: FAIR }, { jeNo: 'JE-si-lost', order: LOST }],
  goods: [
    { invoiceNo: 'PI-1', account: '601-0003', order: EAST, sen: 300_000 }, { invoiceNo: 'PI-1', account: '601-0003', order: WEST, sen: 100_000 }, { invoiceNo: 'PI-1', account: '601-0001', order: null, sen: 90_000 },
    { invoiceNo: 'PI-2', account: '601-0003', order: FAIR, sen: 250_000 }, { invoiceNo: 'PI-3', account: '601-0001', order: WEST, sen: 8_000 },
  ],
  stock: [
    { month: '', bucket: 'customer', order: EAST, sen: 20_000 }, { month: '2026-09', bucket: 'customer', order: EAST, sen: 300_001 }, { month: '2026-09', bucket: 'customer', order: WEST, sen: 100_000 },
    { month: '2026-10', bucket: 'customer', order: EAST, sen: -320_000 }, { month: '2026-10', bucket: 'customer', order: FAIR, sen: 260_000 },
  ],
};
const PLAN = { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom', operation: 'showroom', logistics: 'showroom' } };
const world = (over: Record<string, Row[]> = {}) => fakeSb({
  accounts: ACCOUNTS.map((r) => ({ ...r })), v_gl_entries: LEDGER.map((r) => ({ ...r })), inventory_movements: MOVES.map((r) => ({ ...r })),
  warehouses: [{ id: 'w1', company_id: CO, type: 'warehouse', stock_bucket: 'customer' }],
  acc_report_layouts: [], acc_account_roles: [], journal_entries: [], acc_company_settings: [], item_groups: [], acc_logistics_settings: [], acc_settlement_matches: [], acc_money_at_company: [],
  acc_item_group_accounts: [{ company_id: CO, group_code: 'SERVICE', sales_account: '503-0000', purchase_account: '601-0001', sales_return_account: null }],
  acc_department_settings: [{ company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: PLAN, showroom_accounts: { '900-R001': 10 } }],
  journal_entry_lines: LEDGER.map((l) => ({ id: l.line_id, company_id: l.company_id, project_id: TAGS[String(l.line_id)] ?? null })),
  mfg_sales_orders: [], mfg_sales_order_items: [], ...over,
});
const SHOWROOMS = [
  { id: 10, companyid: CO, venue: 'Store East', startdate: '2026-06-01', enddate: null, live: 1 },
  { id: 11, companyid: CO, venue: 'Store West', startdate: '2026-10-01', enddate: null, live: 1 },
];
const projectsDb = (showrooms: Row[] = SHOWROOMS) => {
  const all = async (sql: string, binds: unknown[]) => {
    if (sql.includes('project_venue_former_names')) return { results: [] };
    if (sql.includes('p.company_id = ?')) return { results: binds[0] === CO ? showrooms : [] };
    return { results: [{ id: 20, venue: 'Fair Hall', start_date: '2026-10-01', end_date: '2026-10-05', status: 'confirmed' }] };
  };
  return { prepare: (sql: string) => ({ bind: (...binds: unknown[]) => ({ all: () => all(sql, binds) }) }) };
};
function harness(sb: ReturnType<typeof world>, db: unknown = projectsDb()) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { id: 7, name: 'Finance', permissions_set: ['scm.payment_voucher.post'] } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.get('/plan', departmentsPlanHandler as never);
  app.get('/dept', departmentViewHandler as never);
  app.get('/all', departmentsAllHandler as never);
  app.get('/lines', departmentLinesHandler as never);
  app.get('/pnl', pnlReport as never);
  return async (path: string) => { const r = await app.request(path, undefined, { DB: db }); return { status: r.status, body: await r.json() as any }; };
}

const MONTHS = ['2026-09', '2026-10'];
const lastDay = (m: string) => (m === '2026-09' ? '2026-09-30' : '2026-10-31');
const RANGE = '&from=2026-09-01&to=2026-10-31';
const BLOCKS = ['tradingIncome', 'costOfSales', 'otherIncome', 'expenses', 'taxation'] as const;
const FIGURES = ['salesSen', 'costOfSalesSen', 'grossSen', 'otherIncomeSen', 'expensesSen', 'taxationSen', 'betweenSen', 'netSen'] as const;
const UNITS = ['10', '11', 'others'];
const leaves = (ns: any[]): any[] => ns.flatMap((n: any) => ((n.children ?? []).length > 0 ? leaves(n.children) : [n]));
const cellsOf = (tree: any[], code: string): Record<string, number> => leaves(tree).find((n: any) => n.code === code)?.cells ?? {};
const pageOf = async (get: ReturnType<typeof harness>, d: string, range = RANGE) => (await get(`/dept?d=${d}&dbasis=actual${range}`)).body;
const netOf = (months: any[]): number => months.reduce((a: number, m: any) => a + m.netSen, 0);

beforeEach(() => {
  read.booked = BOOKED;
  read.asked = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-02-10T04:00:00Z'));
});
afterEach(() => { vi.useRealTimers(); });

describe('Actual, the showrooms told apart', () => {
  test('the same departments and showrooms as Performance', async () => {
    const get = harness(world());
    const [actual, performance] = [(await get('/plan?dbasis=actual')).body, (await get('/plan?dbasis=performance')).body];
    expect(actual).toEqual(performance);
    expect(actual.showrooms.map((u: any) => u.key)).toEqual(UNITS);
  });

  test("each sale where its order was sold; a sale with no order, and a discount, in Others; one written to a showroom in it", async () => {
    const get = harness(world());
    const { tree } = (await pageOf(get, 'showroom')).showrooms;
    expect(cellsOf(tree.tradingIncome, '509-0000')).toEqual({ '10|2026-09': 300_000, '10|2026-10': -300_000, '11|2026-10': 200_000 });
    expect(cellsOf(tree.tradingIncome, '500-0003')).toEqual({ '10|2026-10': 1_000_000 });
    expect(cellsOf(tree.tradingIncome, '500-0001')).toEqual({ '11|2026-10': 900, 'others|2026-09': 7_000, 'others|2026-10': 40_000 });
    expect(cellsOf(tree.tradingIncome, '520-0000')).toEqual({ 'others|2026-10': -750 });
    expect((await pageOf(get, 'exhibition')).perMonth.map((m: any) => m.salesSen)).toEqual([0, 500_000]);
  });

  test("each purchase to what its goods were bought for, each stock line by whose it is; the rest in Others", async () => {
    const get = harness(world());
    const { tree } = (await pageOf(get, 'showroom')).showrooms;
    expect(cellsOf(tree.costOfSales, '601-0003')).toEqual({ '10|2026-09': 300_001, '11|2026-09': 100_000 });
    expect(cellsOf(tree.costOfSales, '601-0001')).toEqual({ '10|2026-10': 8_000, 'others|2026-09': 90_000 });
    expect(cellsOf(tree.costOfSales, '603-0000')).toEqual({ 'others|2026-09': 1_500 });
    expect(cellsOf(tree.costOfSales, '600-0001')).toEqual({ '10|2026-09': 20_000, '10|2026-10': 320_001, '11|2026-10': 100_000, 'others|2026-09': 11_000, 'others|2026-10': 101_000 });
    expect(cellsOf(tree.costOfSales, '620-0001')).toEqual({ '10|2026-09': -320_001, '10|2026-10': -1, '11|2026-09': -100_000, '11|2026-10': -100_000, 'others|2026-09': -101_000, 'others|2026-10': -101_000 });
    const fair = (await pageOf(get, 'exhibition')).tree.costOfSales;
    expect([cellsOf(fair, '601-0003'), cellsOf(fair, '603-0000'), cellsOf(fair, '620-0001')]).toEqual([{ '2026-10': 250_000 }, { '2026-10': 10_000 }, { '2026-10': -260_000 }]);
  });

  test('Exhibition, the Showroom and G&A are the Overall P&L, account by account, over a month and over several', async () => {
    const get = harness(world());
    const before = harness(world(), projectsDb([]));
    for (const range of [RANGE, '&from=2026-10-01&to=2026-10-31']) {
      const all = (await get(`/all?dbasis=actual${range}`)).body;
      expect(all.columns.map((c: any) => c.key)).toEqual(['exhibition', 'showroom', 'ga']);
      const [was, overall] = [(await before(`/all?dbasis=actual${range}`)).body, (await get(`/pnl?${range.slice(1)}`)).body];
      expect(was.columns.map((c: any) => c.key)).toEqual(['showroom', 'ga']);
      expect(all.totals.total).toEqual(was.totals.total);
      expect([all.totals.total.tradingIncomeSen, all.totals.total.costOfSalesSen, all.totals.total.netProfitSen]).toEqual([overall.totals.tradingIncomeSen, overall.totals.costOfSalesSen, overall.totals.netProfitSen]);
      for (const block of BLOCKS) {
        const totals = (a: any) => leaves(a.blocks[block]).map((n: any) => [n.id, n.cells.total]);
        expect(totals(all), block).toEqual(totals(was));
      }
      for (const d of ['exhibition', 'showroom', 'ga']) expect(netOf((await pageOf(get, d, range)).perMonth), d).toBe(all.totals[d].netProfitSen);
    }
  });

  test('the showrooms add up to the Showroom, each paying G&A on its own sales but the service', async () => {
    const get = harness(world());
    const shop = await pageOf(get, 'showroom');
    expect([shop.basis, shop.orders, shop.showrooms.orders]).toEqual(['actual', null, {}]);
    for (const m of shop.perMonth) {
      const own = shop.showrooms.perMonth.filter((x: any) => x.month === m.month);
      expect(own.map((x: any) => x.unit)).toEqual(UNITS);
      for (const k of [...FIGURES, 'baseSen'] as const) expect(own.reduce((a: number, x: any) => a + x[k], 0), `${m.month} ${k}`).toBe(m[k]);
    }
    expect(shop.showrooms.between[0].cells).toEqual({
      '10|2026-09': -24_000, '10|2026-10': -56_000, '11|2026-10': -16_072, 'others|2026-09': -560, 'others|2026-10': -3_140,
    });
    const [fair, ga] = [await pageOf(get, 'exhibition'), await pageOf(get, 'ga')];
    expect([fair.selling, fair.between[0].cells, ga.between[0].cells]).toEqual(['exhibition', { '2026-10': -40_000 }, { '2026-09': 24_560, '2026-10': 115_212 }]);
  });

  test('every figure opens to lines adding up to it: a showroom, several, the Showroom, Exhibition, G&A, the Total', async () => {
    const get = harness(world());
    let checked = 0;
    const opened = async (view: string, block: string, n: any, from: string, to: string, want: number) => {
      const { body } = await get(`/lines?dbasis=actual&view=${view}&block=${block}&keys=${n.code}&from=${from}&to=${to}`);
      expect(body.totalSen, `${view} ${n.code} ${from}`).toBe(want);
      expect(new Set(body.lines.map((l: any) => l.id)).size, `${view} ${n.code} ${from}`).toBe(body.lines.length);
      checked += 1;
    };
    const { showrooms } = await pageOf(get, 'showroom');
    const [fair, ga] = [await pageOf(get, 'exhibition'), await pageOf(get, 'ga')];
    const all = (await get(`/all?dbasis=actual${RANGE}`)).body;
    for (const block of BLOCKS) {
      for (const m of MONTHS) {
        const days = [`${m}-01`, lastDay(m)] as const;
        for (const pick of [['10'], ['11'], ['others'], ['10', 'others'], UNITS]) {
          for (const n of leaves(showrooms.tree[block])) await opened(`dept&d=showroom&showrooms=${pick.join(',')}`, block, n, ...days, pick.reduce((a, u) => a + (n.cells[`${u}|${m}`] ?? 0), 0));
        }
        for (const n of leaves(fair.tree[block])) await opened('dept&d=exhibition', block, n, ...days, n.cells[m] ?? 0);
        for (const n of leaves(ga.tree[block])) await opened('ga&d=ga', block, n, ...days, n.cells[m] ?? 0);
      }
      for (const n of leaves(all.blocks[block])) {
        for (const [d, key] of [['all', 'total'], ['exhibition', 'exhibition'], ['showroom', 'showroom']] as const) await opened(`all&d=${d}`, block, n, '2026-09-01', '2026-10-31', n.cells[key] ?? 0);
      }
    }
    expect(checked).toBeGreaterThan(150);
  });

  test('a purchase cut by place is one line per department, saying the whole when it is a part; a stock line is one figure', async () => {
    const get = harness(world());
    const entries = async (q: string) => (await get(`/lines?dbasis=actual&block=costOfSales&${q}`)).body.lines as any[];
    const lines = async (q: string) => (await entries(q)).map((l: any) => [l.ref, l.dept, l.sen, l.source]);
    expect(await entries('view=dept&d=showroom&showrooms=10,11&keys=601-0003&from=2026-09-01&to=2026-09-30')).toEqual([{
      id: 'pi1-sofa@showroom', month: '2026-09', day: '2026-09-12', accountCode: '601-0003', accountName: 'PURCHASES OF SOFA', ref: 'JE-pi1-sofa', text: null,
      dept: 'showroom', team: null, sen: 400_001, source: 'ledger',
    }]);
    expect((await entries('view=dept&d=showroom&showrooms=11&keys=601-0003&from=2026-09-01&to=2026-09-30')).map((l) => [l.ref, l.sen, l.wholeSen])).toEqual([['JE-pi1-sofa', 100_000, 400_001]]);
    expect(await lines('view=all&d=all&keys=620-0001&from=2026-10-01&to=2026-10-31')).toEqual([[null, 'exhibition', -260_000, 'stock_closing'], [null, 'showroom', -201_001, 'stock_closing']]);
    expect(await lines('view=dept&d=showroom&showrooms=11&keys=600-0001,620-0001&from=2026-10-01&to=2026-10-31')).toEqual([[null, 'showroom', 100_000, 'stock_opening'], [null, 'showroom', -100_000, 'stock_closing']]);
  });

  test("goods of a showroom the company's stock nets out are still in it, and in Others the other way", async () => {
    const get = harness(world({ inventory_movements: [] }));
    const { tree, perMonth } = (await pageOf(get, 'showroom')).showrooms;
    expect(cellsOf(tree.costOfSales, '620-0001')).toEqual({ '10|2026-09': -320_001, '10|2026-10': -1, '11|2026-09': -100_000, '11|2026-10': -100_000, 'others|2026-09': 420_001, 'others|2026-10': 360_001 });
    expect(perMonth.filter((m: any) => m.unit === '11').map((m: any) => m.costOfSalesSen)).toEqual([0, 0]);
    const all = (await get(`/all?dbasis=actual${RANGE}`)).body;
    expect([cellsOf(all.blocks.costOfSales, '620-0001'), cellsOf(all.blocks.costOfSales, '600-0001')]).toEqual([{ exhibition: -260_000, showroom: 260_000 }, {}]);
    const closing = await get('/lines?dbasis=actual&view=dept&d=showroom&showrooms=11&block=costOfSales&keys=620-0001&from=2026-10-01&to=2026-10-31');
    expect(closing.body.totalSen).toBe(-100_000);
  });

  test("the orders behind the company's own books over the months asked, read once; a failed read is an error, no project no read", async () => {
    await pageOf(harness(world()), 'showroom', '&from=2026-09-14&to=2026-10-02');
    expect(read.asked).toEqual([{ companyId: CO, from: '2026-09-01', to: '2026-10-31' }]);
    await harness(world(), projectsDb([]))(`/dept?d=showroom&dbasis=actual${RANGE}`);
    await harness(world())(`/dept?d=showroom&dbasis=performance${RANGE}`);
    expect(read.asked).toHaveLength(1);
    read.booked = null;
    const cut = await harness(world())(`/dept?d=showroom&dbasis=actual${RANGE}`);
    expect([cut.status, cut.body.message]).toEqual([500, "The showrooms' sales and purchases could not be read — try again."]);
  });
});
