import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { departmentViewHandler, departmentsAllHandler } from '../src/scm/routes/acc-departments';

const CO = 1;
const account = (account_code: string, account_name: string, section: string, department_row: string | null): Row => ({
  company_id: CO, account_code, account_name, section, is_active: true, parent_code: null, pms_row: null, logistics_row: null, department_row,
  account_type: section === 'SALES' ? 'INCOME' : 'EXPENSE', description: 'a column the page never shows',
});
const gl = (line_id: string, account_code: string, entry_date: string, debit_sen: number, credit_sen: number, over: Row = {}): Row => ({
  company_id: CO, line_id, account_code, account_name: account_code, account_type: 'EXPENSE', entry_date, debit_sen, credit_sen,
  posted: true, reversed: false, reversed_by_je: null, notes: null, je_no: `JE-${line_id}`, source_type: 'MANUAL', source_doc_no: null, ...over,
});
const move = (id: string, movement_date: string, total_cost_sen: number): Row => ({
  id, company_id: CO, warehouse_id: 'w1', movement_type: 'IN', qty: 1, total_cost_sen, source_doc_type: 'GRN', source_doc_no: id, movement_date, created_at: `${movement_date}T00:00:00Z`,
});
const world = (openingStockAt: string | null) => fakeSb({
  accounts: [
    account('501-0000', 'SALES', 'SALES', null), account('600-0001', 'STOCKS AT THE BEGINNING OF YEAR - CUSTOMER', 'COST OF GOODS SOLD', openingStockAt),
    account('900-P001', 'PRINTING', 'EXPENSES', 'ga'), account('900-S100', 'STAFF SALARIES', 'EXPENSES', null),
  ],
  v_gl_entries: ['2026-07', '2026-08', '2026-09'].flatMap((m, i) => [
    gl(`s${i}`, '501-0000', `${m}-10`, 0, 900_000 + i, { account_type: 'INCOME' }), gl(`p${i}`, '900-P001', `${m}-11`, 4_000 + i, 0),
    gl(`f${i}`, '900-S100', `${m}-28`, 30_000 + i, 0, { notes: 'FINANCE - SALARY' }), gl(`g${i}`, '900-S100', `${m}-28`, 20_000 + i, 0, { notes: 'GROSS SALARY' }),
    gl(`u${i}`, '900-S100', `${m}-28`, 7_777, 0, { notes: 'FINANCE - SALARY', posted: false }), gl(`v${i}`, '900-S100', `${m}-28`, 8_888, 0, { notes: 'FINANCE - SALARY', reversed: true }),
    gl(`w${i}`, '900-S100', `${m}-28`, 0, 8_888, { notes: 'FINANCE - SALARY', reversed_by_je: 'JE-v' }), gl(`x${i}`, '900-S100', `${m}-28`, 600, 0, { notes: 'FINANCE - SALARY', reversed: null }),
  ]),
  inventory_movements: [move('m1', '2026-06-20', 50_000), move('m2', '2026-07-20', 11_000), move('m3', '2026-08-20', 22_000), move('m4', '2026-09-20', 33_000)],
  warehouses: [{ id: 'w1', company_id: CO, type: 'warehouse', stock_bucket: 'customer' }],
  acc_report_layouts: [], acc_account_roles: [], journal_entries: [], acc_company_settings: [], acc_item_group_accounts: [], acc_logistics_settings: [],
  acc_department_settings: [{ company_id: CO, ga_share_bp: 800, operation_income_bp: 700, plan: { departments: ['exhibition', 'operation', 'logistics', 'ga'], selling: 'exhibition', folds: { showroom: 'ga' } } }],
  mfg_sales_orders: [{ company_id: CO, doc_no: 'SO-1', so_date: '2026-09-05', status: 'CONFIRMED', delivery_fee_sen: 0 }],
  mfg_sales_order_items: [{ id: 1, company_id: CO, doc_no: 'SO-1', item_group: 'BEDFRAME', item_code: 'BF-1', qty: 1, total_sen: 250_000, unit_cost_sen: 100_000, line_cost_sen: 100_000, cancelled: false }],
});

async function page(sb: ReturnType<typeof world>, path: string) {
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
  const r = await app.request(path);
  expect(r.status, path).toBe(200);
  return await r.json() as any;
}
const Q3 = 'from=2026-07-01&to=2026-09-30';
const SEP = 'from=2026-09-01&to=2026-09-30';
const readsOf = async (d: string, basis: string, range: string, openingStockAt: string | null = null) => {
  const sb = world(openingStockAt);
  await page(sb, `/dept?d=${d}&dbasis=${basis}&${range}`);
  return { sb, count: (table: string) => sb.reads.filter((r) => r.table === table).length };
};

describe('GET /departments/dept reads', () => {
  for (const basis of ['actual', 'performance']) {
    test(`${basis}: three months read the chart, the tree and the account roles as often as one month does, and each month's totals once`, async () => {
      const one = await readsOf('ga', basis, SEP);
      const three = await readsOf('ga', basis, Q3);
      for (const table of ['accounts', 'acc_report_layouts', 'acc_account_roles', 'acc_company_settings']) expect(three.count(table), table).toBe(one.count(table));
      const asked = three.sb.rpcCalls.filter((c) => c.fn === 'acc_gl_sums' && !c.args.p_by_month).map((c) => `${c.args.p_from} ${c.args.p_to}`);
      expect(asked).toHaveLength(3);
      expect(new Set(asked).size).toBe(3);
    });
  }

  test('a column that carries no stock asks for no stock value; the selling department as booked does, once per date', async () => {
    const stockDates = async (d: string, basis: string, range: string) => {
      const read = await readsOf(d, basis, range);
      expect(read.count('inventory_movements'), `${d} ${basis}`).toBe(0);
      return read.sb.rpcCalls.filter((c) => c.fn === 'acc_stock_value_as_of').map((c) => c.args.p_date);
    };
    for (const [d, basis] of [['ga', 'actual'], ['ga', 'performance'], ['operation', 'actual'], ['logistics', 'performance'], ['exhibition', 'performance']] as const) {
      expect(await stockDates(d, basis, Q3), `${d} ${basis}`).toEqual([]);
    }
    const asked = await stockDates('exhibition', 'actual', Q3);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked).size).toBe(asked.length);
  });

  test('the ledger lines come without the flags the database filters on, the chart without the columns no page shows', async () => {
    const { sb } = await readsOf('ga', 'actual', Q3);
    const lines = sb.reads.filter((r) => r.table === 'v_gl_entries' && r.cols.includes('source_doc_no'));
    expect(lines.length).toBeGreaterThan(0);
    for (const r of lines) expect(r.cols).not.toMatch(/posted|reversed/);
    for (const r of sb.reads.filter((x) => x.table === 'accounts')) expect(r.cols).not.toContain('*');
  });
});

describe("GET /departments/dept figures are All's column", () => {
  for (const openingStockAt of [null, 'ga']) {
    for (const basis of ['actual', 'performance']) {
      test(`${basis}, the opening stock's account given to ${openingStockAt ?? 'no department'}`, async () => {
        for (const range of ['from=2026-07-01&to=2026-07-31', 'from=2026-08-01&to=2026-08-31', SEP]) {
          const all = await page(world(openingStockAt), `/all?dbasis=${basis}&${range}`);
          for (const d of ['exhibition', 'operation', 'logistics', 'ga']) {
            const own = (await page(world(openingStockAt), `/dept?d=${d}&dbasis=${basis}&${range}`)).perMonth[0];
            expect([own.salesSen, own.costOfSalesSen, own.expensesSen, own.netSen], `${d} ${range}`)
              .toEqual([all.totals[d].tradingIncomeSen, all.totals[d].costOfSalesSen, all.totals[d].expensesSen, all.totals[d].netProfitSen]);
          }
        }
      });
    }
  }

  test("the opening stock given to G&A is on G&A's page, unposted and reversed lines on nobody's", async () => {
    const sep = (await page(world('ga'), `/dept?d=ga&dbasis=actual&${SEP}`)).perMonth[0];
    expect(sep.costOfSalesSen).toBe(83_000);
    expect(sep.expensesSen).toBe(4_002 + 30_002 + 600);
    expect((await page(world(null), `/dept?d=ga&dbasis=actual&${SEP}`)).perMonth[0].costOfSalesSen).toBe(0);
  });
});
