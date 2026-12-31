/* The Performance P&L of a company whose books start on a day counts the orders sold
   from that day on (owner 2026-12-30, for Houzs from 1 September 2026: orders sold before
   it were keyed in again with a later date, and September read as if they were sold in
   it). Real handlers, fake PostgREST, made-up figures. Pinned:
     • no order dated before the start counts, nor one Finance marked as old, on every
       report that reads Performance; a company whose books have no start counts them all;
     • the months before the start are empty: no order, no commission bill naming one, no
       supplier rebate, no in-house trip. Actual stays as it was;
     • a figure opens the orders in it and, apart from them, the old ones it leaves out;
     • marks that cannot be read are said, never a larger figure;
     • the mark: Finance's money right, an order of the company, on its History; saying
       again what stands changes nothing. */

import { Hono } from 'hono';
import { beforeEach, describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { departmentLinesHandler, departmentViewHandler, departmentsAllHandler } from '../src/scm/routes/acc-departments';
import { saveOldOrderHandler } from '../src/scm/routes/acc-old-orders';
import { clearDashboardCache, dashboardHandler } from '../src/scm/routes/accounting-dashboard';
import { performanceMonthsHandler, performanceReport } from '../src/scm/routes/accounting-performance';
import { openAll } from './lib/departmentFigures';

const CO = 1;
const FINANCE = 'scm.payment_voucher.post';
const account = (account_code: string, account_name: string, section: string, extra: Row = {}): Row => ({
  company_id: CO, account_code, account_name, section, is_active: true, parent_code: null,
  account_type: ['SALES', 'OTHER INCOMES'].includes(section) ? 'INCOME' : section === 'CURRENT ASSETS' ? 'ASSET' : 'EXPENSE',
  logistics_row: null, department_row: null, ...extra,
});
let seq = 0;
const gl = (account_code: string, debit_sen: number, credit_sen: number, entry_date: string, over: Row = {}): Row => ({
  company_id: CO, line_id: `g${++seq}`, account_code, account_name: account_code, account_type: 'EXPENSE', debit_sen, credit_sen,
  entry_date, posted: true, reversed: false, reversed_by_je: null, opening: false, notes: null, je_no: `JE-${seq}`, ...over,
});
const order = (doc_no: string, so_date: string, status: string, debtor_name: string, over: Row = {}): Row => (
  { company_id: CO, doc_no, so_date, status, debtor_name, delivery_fee_sen: 0, project_id: null, venue: null, ...over });
const item = (doc_no: string, item_group: string, total_sen: number, line_cost_sen: number): Row => (
  { id: `i${++seq}`, company_id: CO, doc_no, item_group, item_code: `${item_group}-1`, qty: 1, total_sen, unit_cost_sen: line_cost_sen, line_cost_sen, cancelled: false });

/* Made-up terms: a sponsor rebate of 10% on every bill, nothing on the sales. */
const RULE = { supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1000, namedWords: [], accessoryWords: [], salesTiers: [{ fromSen: 0, bp: 0 }], displayDiscountBp: 0 };
const HOUZS_PLAN = { departments: ['exhibition', 'operation', 'logistics', 'ga'], selling: 'exhibition', folds: { showroom: 'ga' } };
const STARTS = { company_id: CO, books_start_date: '2026-09-01', performance_opex_rate_bp: 0 };

const world = (over: Record<string, Row[]> = {}, missing: Record<string, string[]> = {}) => fakeSb({
  accounts: [
    account('501-0000', 'SALES', 'SALES'), account('900-R010', 'BOOTH RENTAL', 'EXPENSES', { department_row: 'exhibition' }),
    account('900-C003', 'COMMISSION ( EVENT )', 'EXPENSES', { department_row: 'sales' }), account('360-0050', 'PREPAYMENT COMMISSION', 'CURRENT ASSETS'),
    account('900-T031', 'TRANSPORT FAIR', 'EXPENSES', { department_row: 'exhibition' }),
  ],
  v_gl_entries: [
    gl('900-R010', 60_000, 0, '2026-09-10'),
    gl('360-0050', 80_000, 0, '2026-09-25', { account_type: 'ASSET', notes: "SALES TEAM PAYROLL - AUG'26", source_type: 'API', source_doc_no: 'BILL-1' }),
    gl('360-0050', 45_000, 0, '2026-10-05', { account_type: 'ASSET', notes: "SALES TEAM PAYROLL - SEP'26", source_type: 'API', source_doc_no: 'BILL-2' }),
  ],
  acc_company_settings: [{ ...STARTS }],
  acc_old_orders: [
    { company_id: CO, so_doc_no: 'SO-OLD', marked_by: 'Finance' }, { company_id: CO, so_doc_no: 'SO-OLD-DRAFT', marked_by: 'Finance' },
    { company_id: 2, so_doc_no: 'SO-SEP', marked_by: "Another company's" },
  ],
  mfg_sales_orders: [
    order('SO-AUG', '2026-08-20', 'DELIVERED', 'BUYER AUGUST'), order('SO-SEP', '2026-09-05', 'CONFIRMED', 'BUYER SEPTEMBER'),
    order('SO-OLD', '2026-09-06', 'DELIVERED', 'BUYER OLD', { delivery_fee_sen: 9_000 }), order('SO-OLD-DRAFT', '2026-09-07', 'DRAFT', 'BUYER DRAFT'),
    order('SO-OCT', '2026-10-03', 'CONFIRMED', 'BUYER OCTOBER'),
  ],
  mfg_sales_order_items: [
    item('SO-AUG', 'SOFA', 900_000, 400_000), item('SO-SEP', 'SOFA', 500_000, 200_000), item('SO-OLD', 'MATTRESS', 700_000, 300_000), item('SO-OLD', 'SOFA', 100_000, 30_000),
    item('SO-OLD-DRAFT', 'SOFA', 50_000, 20_000), item('SO-OCT', 'SOFA', 300_000, 100_000),
  ],
  acc_department_settings: [{
    company_id: CO, ga_share_bp: 600, operation_income_bp: 700, plan: HOUZS_PLAN, supplier_rebates: [RULE],
    charges: { merchandiseBp: 200, merchandise: [], setupDismantle: ['900-T031'] },
  }],
  suppliers: [{ id: 'sup-r', company_id: CO, code: '400-R001', name: 'REBATE CO' }],
  purchase_invoices: [
    { id: 'p-aug', company_id: CO, supplier_id: 'sup-r', invoice_number: 'PI-AUG', invoice_date: '2026-08-12', status: 'POSTED' },
    { id: 'p-sep', company_id: CO, supplier_id: 'sup-r', invoice_number: 'PI-SEP', invoice_date: '2026-09-12', status: 'POSTED' },
  ],
  purchase_invoice_items: [
    { id: 'pi1', company_id: CO, purchase_invoice_id: 'p-aug', item_code: 'RC-1', material_name: 'RC MATTRESS', description: null, line_total_sen: 200_000 },
    { id: 'pi2', company_id: CO, purchase_invoice_id: 'p-sep', item_code: 'RC-1', material_name: 'RC MATTRESS', description: null, line_total_sen: 300_000 },
  ],
  acc_logistics_area_rates: [{ company_id: CO, area: 'selangor', rate_sen: 25_000 }],
  ...over,
}, missing, [{ table: 'acc_old_orders', column: 'so_doc_no', covers: (r) => r.company_id === CO, name: 'acc_old_orders_pkey' }]);

/* A fair set up and taken down in August by our own lorry, and one in September. */
const FAIRS = [['2026-08-06', '2026-08-09', 1], ['2026-09-10', '2026-09-13', 2]].map(([startdate, enddate, id]) => (
  { id, code: `PJ-${id}`, name: `FAIR ${id}`, state: 'Selangor', venue: `HALL ${id}`, startdate, enddate, brand: null, totalsales: null }));
const envWith = (sb: { tables: Record<string, Row[]> }) => ({
  DB: {
    prepare: (sql: string) => ({
      bind: () => ({
        all: async () => ({
          results: /acc_logistics_area_rates/.test(sql) ? sb.tables.acc_logistics_area_rates!.map((r) => ({ area: r.area, ratesen: r.rate_sen })) : /FROM projects p/.test(sql) ? FAIRS : [],
        }),
      }),
    }),
  },
});
function harness(sb: ReturnType<typeof world>, perms: string[] = [FINANCE]) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { id: 7, name: 'Finance', permissions_set: new Set(perms) } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: 'HOUZS', name: 'Houzs' }] as never);
    await next();
  });
  app.get('/performance', performanceReport as never);
  app.get('/performance/months', performanceMonthsHandler as never);
  app.get('/dashboard', dashboardHandler as never);
  app.get('/departments/all', departmentsAllHandler as never);
  app.get('/departments/dept', departmentViewHandler as never);
  app.get('/departments/lines', departmentLinesHandler as never);
  app.put('/departments/old-orders', saveOldOrderHandler as never);
  const send = async (path: string, init?: RequestInit) => { const r = await app.request(path, init, envWith(sb)); return { status: r.status, body: await r.json() as any }; };
  return { get: (path: string) => send(path), put: (body: unknown) => send('/departments/old-orders', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }) };
}
const AUG = 'from=2026-08-01&to=2026-08-31';
const SEP = 'from=2026-09-01&to=2026-09-30';
const nodes = (ns: any[]): any[] => ns.flatMap((n: any) => [n, ...nodes(n.children ?? [])]);
const amounts = (totals: any): number[] => Object.values(totals).flatMap((t: any) => Object.values(t) as number[]);

beforeEach(() => clearDashboardCache());

describe("Performance counts the orders sold from the day the company's books start", () => {
  test('none dated before it, none Finance marked as old, on the report, month by month, on the Dashboard and in the departments', async () => {
    const h = harness(world());
    const whole = (await h.get('/performance?from=2026-07-15&to=2026-10-31')).body;
    expect(whole.orders).toMatchObject({ counted: 2, excludedDraft: 0 });
    expect(whole.totals).toMatchObject({ salesSen: 800_000, cogsSen: 300_000 });
    const months = (await h.get('/performance/months?from=2026-08&to=2026-10')).body.months;
    expect(months.map((m: any) => [m.month, m.salesSen, m.cogsSen, m.orders.counted])).toEqual([['2026-08', 0, 0, 0], ['2026-09', 500_000, 200_000, 1], ['2026-10', 300_000, 100_000, 1]]);
    const board = (await h.get('/dashboard?granularity=month&from=2026-08&to=2026-10')).body;
    expect(board.periods.map((p: any) => p.performance.salesSen)).toEqual([0, 500_000, 300_000]);
    const all = (await h.get(`/departments/all?dbasis=performance&${SEP}`)).body;
    expect(all.ordersFrom).toBe('2026-09-01');
    expect(all.totals.exhibition).toMatchObject({ tradingIncomeSen: 500_000, costOfSalesSen: 200_000 });
  });

  test('a company whose books have no start day counts every order, whatever is marked, and says it has no first day', async () => {
    const h = harness(world({ acc_company_settings: [{ ...STARTS, books_start_date: null }] }));
    expect((await h.get('/performance?from=2026-08-01&to=2026-10-31')).body.totals).toMatchObject({ salesSen: 900_000 + 500_000 + 809_000 + 300_000 });
    const all = (await h.get(`/departments/all?dbasis=performance&${SEP}`)).body;
    expect([all.ordersFrom, all.totals.exhibition.tradingIncomeSen]).toEqual([null, 1_309_000]);
    const lines = (await h.get(`/departments/lines?view=dept&d=exhibition&dbasis=performance&block=tradingIncome&keys=order:sofa&${SEP}`)).body;
    expect([lines.lines.map((l: any) => l.doc), lines.oldOrders]).toEqual([['SO-SEP', 'SO-OLD'], null]);
  });

  test('the month before it is empty in every column: no order, no commission bill for it, no rebate, no in-house trip; the month it starts in has its own', async () => {
    const h = harness(world());
    const august = (await h.get(`/departments/all?dbasis=performance&${AUG}`)).body;
    expect(amounts(august.totals).filter((sen) => sen !== 0)).toEqual([]);
    expect(august.between.flatMap((n: any) => Object.values(n.cells ?? {})).filter((sen: any) => sen !== 0)).toEqual([]);
    const logistics = (await h.get(`/departments/dept?d=logistics&dbasis=performance&from=2026-08-01&to=2026-09-30`)).body;
    expect(logistics.between.find((n: any) => n.id === 'charge:trips').cells).toEqual({ '2026-09': 50_000 });
    const sept = (await h.get(`/departments/dept?d=exhibition&dbasis=performance&from=2026-08-01&to=2026-09-30`)).body;
    expect(sept.perMonth.map((m: any) => [m.month, m.salesSen, m.otherIncomeSen, m.expensesSen])).toEqual([['2026-08', 0, 0, 0], ['2026-09', 500_000, 30_000, 60_000 + 45_000]]);
    const bills = (await h.get('/departments/lines?view=dept&d=exhibition&dbasis=performance&block=expenses&keys=900-C003&from=2026-08-01&to=2026-09-30')).body;
    expect(bills.lines.map((l: any) => [l.month, l.source, l.sen])).toEqual([['2026-09', 'bill', 45_000]]);

    const actual = (await h.get(`/departments/dept?d=logistics&dbasis=actual&from=2026-08-01&to=2026-09-30`)).body;
    expect(actual.between.find((n: any) => n.id === 'charge:trips').cells).toEqual({ '2026-08': 50_000, '2026-09': 50_000 });
    expect(actual.ordersFrom).toBeNull();
  });

  test('a figure opens the orders in it and, apart from them, what the old ones would have put there; every figure still opens to its lines', async () => {
    const h = harness(world());
    const open = async (query: string) => (await h.get(`/departments/lines?dbasis=performance&${query}`)).body;
    const sales = await open(`view=dept&d=exhibition&block=tradingIncome&keys=order:sofa,order:mattress,order:service&from=2026-08-01&to=2026-10-31`);
    expect([sales.lines.map((l: any) => [l.doc, l.sen]), sales.totalSen]).toEqual([[['SO-SEP', 500_000], ['SO-OCT', 300_000]], 800_000]);
    expect(sales.oldOrders).toMatchObject({ soldBefore: '2026-09-01', totalSen: 809_000 });
    expect(sales.oldOrders.lines).toEqual([expect.objectContaining({ id: 'order:SO-OLD', day: '2026-09-06', text: 'BUYER OLD', sen: 809_000, source: 'order', document: { kind: 'SO', id: 'SO-OLD', number: 'SO-OLD' } })]);
    const cost = await open(`view=all&d=all&block=costOfSales&keys=order:sofa&${SEP}`);
    expect([cost.totalSen, cost.oldOrders]).toMatchObject([200_000, { totalSen: 30_000, lines: [{ doc: 'SO-OLD', sen: 30_000 }] }]);
    expect((await open('view=dept&d=exhibition&block=tradingIncome&keys=order:sofa&from=2026-10-01&to=2026-10-31')).oldOrders).toEqual({ soldBefore: '2026-09-01', lines: [], totalSen: 0 });
    expect((await open(`view=dept&d=exhibition&block=expenses&keys=900-R010&${SEP}`)).oldOrders).toBeNull();
    const all = (await h.get(`/departments/all?dbasis=performance&${SEP}`)).body;
    expect((await openAll(h.get, '/departments/lines', all, `&${SEP}`)).wrong).toEqual([]);
  });

  test('marks that cannot be read are said, never a larger figure', async () => {
    const h = harness(world({}, { acc_old_orders: ['so_doc_no'] }));
    for (const path of [`/performance?${SEP}`, `/departments/all?dbasis=performance&${SEP}`, `/departments/lines?view=dept&d=exhibition&dbasis=performance&block=tradingIncome&keys=order:sofa&${SEP}`, '/dashboard?granularity=month&from=2026-09&to=2026-09']) {
      const r = await h.get(path);
      expect([path, r.status, String(r.body.reason)]).toEqual([path, 500, expect.stringContaining('old orders: ')]);
    }
    expect((await h.get(`/departments/all?dbasis=actual&${SEP}`)).status).toBe(200);
  });
});

describe("PUT /acc-events/departments/old-orders: Finance's mark", () => {
  const salesOf = async (h: ReturnType<typeof harness>) => (await h.get(`/performance?${SEP}`)).body.totals.salesSen;

  test('an order marked leaves the report and comes back when it is taken away, each on its own History; what already stands is left alone', async () => {
    const sb = world({ mfg_so_audit_log: [] });
    const h = harness(sb);
    const history = () => sb.tables.mfg_so_audit_log!.map((r) => [r.so_doc_no, r.action, r.actor_name_snapshot, r.field_changes]);
    expect(await salesOf(h)).toBe(500_000);
    expect(await h.put({ docNo: 'so-sep', old: true })).toEqual({ status: 200, body: { ok: true, docNo: 'SO-SEP', old: true } });
    expect(await salesOf(h)).toBe(0);
    expect(sb.tables.acc_old_orders).toContainEqual(expect.objectContaining({ company_id: CO, so_doc_no: 'SO-SEP', marked_by: 'Finance' }));
    expect((await h.put({ docNo: 'SO-SEP', old: true })).status).toBe(200);
    const marked = ['SO-SEP', 'OLD_ORDER_MARK', 'Finance', [{ field: 'performance', from: 'Counted', to: 'Not counted: an old order, sold before the books start' }]];
    expect(history()).toEqual([marked]);
    expect((await h.put({ docNo: 'SO-SEP', old: false })).status).toBe(200);
    expect((await h.put({ docNo: 'SO-SEP', old: false })).status).toBe(200);
    expect(await salesOf(h)).toBe(500_000);
    expect(history()).toEqual([marked, ['SO-SEP', 'OLD_ORDER_UNMARK', 'Finance', [{ field: 'performance', from: 'Not counted: an old order, sold before the books start', to: 'Counted' }]]]);
    expect(sb.tables.acc_old_orders).toContainEqual(expect.objectContaining({ company_id: 2, so_doc_no: 'SO-SEP' }));
  });

  test('the money right only; an order of this company; a company whose books have a start day', async () => {
    const elsewhere = order('SO-X', '2026-09-05', 'CONFIRMED', 'BUYER X', { company_id: 2 });
    const sb = world({ mfg_sales_orders: [order('SO-SEP', '2026-09-05', 'CONFIRMED', 'BUYER SEPTEMBER'), elsewhere], acc_old_orders: [], mfg_so_audit_log: [] });
    expect((await harness(sb, ['scm.payment_voucher.write']).put({ docNo: 'SO-SEP', old: true })).status).toBe(403);
    const h = harness(sb);
    for (const [body, status, error] of [
      [{ docNo: 'SO-X', old: true }, 404, 'not_found'], [{ docNo: '', old: true }, 400, 'bad_doc_no'], [{ docNo: 'SO-SEP' }, 400, 'bad_old'], [{ docNo: 'SO-SEP', old: 'yes' }, 400, 'bad_old'],
    ] as const) expect(await h.put(body), JSON.stringify(body)).toMatchObject({ status, body: { error } });
    sb.tables.acc_company_settings = [{ ...STARTS, books_start_date: null }];
    expect(await h.put({ docNo: 'SO-SEP', old: true })).toMatchObject({ status: 409, body: { error: 'no_books_start' } });
    expect([sb.tables.acc_old_orders, sb.tables.mfg_so_audit_log]).toEqual([[], []]);
  });
});
