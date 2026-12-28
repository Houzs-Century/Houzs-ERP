/* The Cash Flow forecast from the current month on (owner 2026-12-22: his model, 「照各自习惯」, then 「cash flow 的
   forecast空余做先？」). Pinned: the rates are the actual Cash Flow's Deposit line over the orders taken and its
   Settlement line over the P&L's sales, the 3 complete months before today added up; the month's new orders times
   the deposit rate and its Forecast P&L sales times the settlement rate come in in the month; a typed rate wins; the
   fairs' costs come from the Performance view on their own delays, in place of the Forecast P&L lines they stand for;
   a month before the current one keeps the receipts mix; a company without the Performance view stands a month's
   deposits on its typed sales (「有的话就跟着手打这些」); without the worked-out figures nothing changes and the answer
   says why; the rates table takes the vouchers' write key, the next 12 months, and refuses a bad cell by name.
   Real handlers, fake PostgREST; the books' long reads (the worked-out forecast, the whole Cash Flow, the fairs) stood
   in. Made-up figures. */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import type { AutoInputs } from '../src/scm/shared/forecast-auto';
import type { FairMonth } from '../src/scm/shared/forecast-pnl';

const autoRead = vi.fn();
vi.mock('../src/scm/lib/forecast-auto', async (importOriginal) => ({
  ...(await importOriginal() as object),
  loadAutoInputs: (...a: unknown[]) => autoRead(...a),
}));
const fairsRead = vi.fn();
vi.mock('../src/services/fairForecastMonths', async (importOriginal) => ({
  ...(await importOriginal() as object),
  fairForecastByMonth: (...a: unknown[]) => fairsRead(...a),
}));
const rpRead = vi.fn();
const docsRead = vi.fn();
vi.mock('../src/scm/routes/accounting-rp', async (importOriginal) => ({
  ...(await importOriginal() as object),
  buildReceiptsPayments: (...a: unknown[]) => rpRead(...a),
  loadDocTotals: (...a: unknown[]) => docsRead(...a),
}));
const {
  buildBalanceSheetForecast, cashFlowForecastHandler, clearCashFlowForecastCache, collectionRatesGetHandler, collectionRatesPutHandler,
} = await import('../src/scm/routes/accounting-cashflow-forecast');
const { loadCountedForecast } = await import('../src/scm/routes/accounting-forecast');
const { clearAutoCache } = await import('../src/scm/lib/forecast-auto');
const { clearCollectionBooks } = await import('../src/scm/routes/accounting-cashflow-rates');
type Payload = import('../src/scm/routes/accounting-cashflow-forecast').CashFlowForecastPayload;
type RatesPayload = import('../src/scm/routes/accounting-cashflow-forecast').CollectionRatesPayload;

const CO = 1;
const acc = (code: string, name: string, type: string, section: string, over: Row = {}): Row =>
  ({ company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, section, is_active: true, ...over });
const ACCOUNTS: Row[] = [
  acc('300-0000', 'ACCOUNT RECEIVEABLE', 'ASSET', 'CURRENT ASSETS'),
  acc('500-0003', 'SALES OF SOFA', 'INCOME', 'SALES'),
  acc('900-R001', 'RENTAL', 'EXPENSE', 'EXPENSES'),
  acc('900-R032', 'RENTAL - EXHIBITION', 'EXPENSE', 'EXPENSES', { pms_row: 'rental' }),
  acc('900-C003', 'COMMISSION ( EVENT )', 'EXPENSE', 'EXPENSES', { pms_row: 'commission' }),
  acc('900-B003', 'BOOTH SET UP', 'EXPENSE', 'EXPENSES', { pms_row: 'setup' }),
];
const FORECAST: Row[] = [
  { company_id: CO, month: '2026-10', lines: { '500-0003': { amtSen: 1_000_000 }, '900-R032': { amtSen: 300_000 } }, suppliers: {} },
  { company_id: CO, month: '2026-11', lines: { '500-0003': { amtSen: 5_000_000 }, '900-R032': { amtSen: 400_000 }, '900-C003': { amtSen: 100_000 }, '900-R001': { amtSen: 50_000 } }, suppliers: {} },
  { company_id: CO, month: '2026-12', lines: { '500-0003': { amtSen: 1_000_000 } }, suppliers: {} },
  { company_id: 2, month: '2026-11', lines: { '500-0003': { amtSen: 99_900_000 } }, suppliers: {} },
];
/* The books over August to October: 5,000,000 of sales (a July line outside the window), the orders 3,000,000. */
const INPUTS: AutoInputs = {
  current: '2026-11', remainingFraction: 0.25, window: ['2026-08', '2026-09', '2026-10'], horizon: ['2026-11', '2026-12'],
  history: {
    revenueByOrderMonth: [
      { month: '2026-07', orderMonth: '2026-07', sen: 9_999_999 },
      { month: '2026-08', orderMonth: '2026-08', sen: 2_000_000 },
      { month: '2026-09', orderMonth: null, sen: 1_000_000 },
      { month: '2026-10', orderMonth: '2026-09', sen: 2_000_000 },
    ],
    ordersByMonth: {}, poolOwedAtStart: {}, lagSen: {}, openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
  },
  newOrders: { '2026-11': 3_000_000, '2026-12': 2_000_000 },
  newOrdersFrom: 'performance',
  profile: { salesWeights: {}, bp: {}, averageSen: {} },
};
const row = (key: string, totalSen: number, group?: string): Row => ({ key, code: '300-0000', name: key, cells: {}, totalSen, ...(group ? { group: { id: group, label: group } } : {}) });
/* The Cash Flow over the window: Deposit 1,908,000 (cash and card), Settlement 1,700,000; a refund and other money are neither. */
const RP = { ok: true, report: { receipts: [row('300-0000:DEP:CASH', 1_200_000, 'DEP'), row('300-0000:DEP:CARD-BANK', 708_000, 'DEP'), row('300-0000:BAL:CASH', 1_700_000, 'BAL'), row('300-0000:REFUND', -50_000), row('590-0000', 99_000)], payments: [], totals: {} } };
/* November so far: 1,000,000 of deposits, more settlements than forecast, 450,000 of the exhibition rental; the bank at 7,000,000. */
const NOVEMBER = { ok: true, report: {
  receipts: [row('300-0000:DEP:CASH', 1_000_000, 'DEP'), row('300-0000:BAL:CASH', 1_750_000, 'BAL')],
  payments: [{ ...row('900-R032', 450_000), code: '900-R032' }], totals: { closingTotalSen: 7_000_000 },
} };
const NOVEMBER_ASKED = { from: '2026-11-01', to: '2026-11-30', byParty: false, wanted: [] };
const FAIRS: FairMonth[] = [
  { month: '2026-11', events: 2, estimated: 0, amounts: { sales: 3_000_000, rental: 600_000, commission: 150_000, setup: 90_000 } },
  { month: '2026-12', events: 1, estimated: 1, amounts: { sales: 2_000_000, rental: 200_000 } },
];

function harness(perms: string[] = ['scm.payment_voucher.post'], rates: Row[] = [], forecast: Row[] = FORECAST) {
  const sb = fakeSb({
    accounts: ACCOUNTS.map((r) => ({ ...r })),
    acc_item_group_accounts: [],
    acc_forecast_pnl: forecast.map((r) => ({ ...r })),
    acc_report_layouts: [],
    acc_account_roles: [],
    acc_department_settings: [],
    acc_forecast_performance: [],
    suppliers: [],
    mfg_sales_orders: [],
    mfg_sales_order_payments: [],
    acc_cashflow_rates: rates.map((r) => ({ ...r })),
  });
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Chew', permissions_set: new Set(perms) } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: 'HOUZS', name: 'Houzs' }] as never);
    await next();
  });
  app.get('/accounting/reports/cash-flow-forecast', cashFlowForecastHandler as never);
  app.get('/accounting/reports/cash-flow-forecast/rates', collectionRatesGetHandler as never);
  app.put('/accounting/reports/cash-flow-forecast/rates', collectionRatesPutHandler as never);
  return { app, sb };
}
/** An env the worked-out forecast is read with (its reads are stood in). */
const ENV = {} as never;
const get = async (app: Hono, q: string, env: 'with env' | 'no env' = 'with env'): Promise<Payload> => {
  const res = await app.request(`/accounting/reports/cash-flow-forecast?${q}`, {}, env === 'with env' ? ENV : undefined);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as Payload;
};
const rowsOf = (p: Payload, month: string, side: 'receipts' | 'payments') =>
  (p.months.find((m) => m.month === month)?.report[side] ?? []).map((r) => [r.group?.id ?? r.key, r.totalSen]);

beforeEach(() => {
  clearCashFlowForecastCache(); clearAutoCache(); clearCollectionBooks();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-24T04:00:00Z'));
  autoRead.mockReset().mockResolvedValue({ ok: true, inputs: INPUTS });
  fairsRead.mockReset().mockResolvedValue({ ok: true, months: FAIRS, fairs: [] });
  rpRead.mockReset().mockImplementation(async (_company: number, a: { from: string }) => (a.from === NOVEMBER_ASKED.from ? NOVEMBER : RP));
  docsRead.mockReset().mockResolvedValue({ ok: true, totals: { siSen: 0, siCount: 0, soSen: 3_000_000, soCount: 9 } });
});
afterEach(() => { vi.useRealTimers(); });

describe('the Cash Flow forecast from the current month on', () => {
  test("the rates measured from the actual Cash Flow; the month's new orders and its sales times them, in the month; a typed rate wins; the fairs' costs on their own delays", async () => {
    const { app } = harness(undefined, [
      { company_id: CO, month: '2026-12', deposit_bp: 5000, settlement_bp: null },
      { company_id: 2, month: '2026-11', deposit_bp: 100, settlement_bp: 100 },
    ]);
    const p = await get(app, 'from=2026-10&to=2026-11');
    expect(rpRead).toHaveBeenCalledWith(CO, { from: '2026-08-01', to: '2026-10-31', byParty: false, wanted: [] }, expect.anything());
    expect(docsRead).toHaveBeenCalledWith(expect.anything(), CO, '2026-08-01', '2026-10-31');
    expect(p.collection).toEqual({
      from: '2026-11', fairs: true, reason: null,
      measured: { from: '2026-08-01', to: '2026-10-31', depositSen: 1_908_000, ordersSen: 3_000_000, settlementSen: 1_700_000, salesSen: 5_000_000, depositBp: 6360, settlementBp: 3400 },
      months: [
        { month: '2026-11', newOrdersSen: 3_000_000, onTypedSales: false, depositBp: 6360, depositTyped: false, depositSen: 1_908_000, salesSen: 5_000_000, settlementBp: 3400, settlementTyped: false, settlementSen: 1_700_000 },
        { month: '2026-12', newOrdersSen: 2_000_000, onTypedSales: false, depositBp: 5000, depositTyped: true, depositSen: 1_000_000, salesSen: 1_000_000, settlementBp: 3400, settlementTyped: false, settlementSen: 340_000 },
      ],
    });
    expect(p.months.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12', '2027-01']);
    /* October, before the current month: the receipts mix (nothing measured: all a deposit in the month) and its own lines. */
    expect(rowsOf(p, '2026-10', 'receipts')).toEqual([['DEP', 1_000_000]]);
    expect(rowsOf(p, '2026-10', 'payments')).toEqual([['900-R032', 300_000]]);
    /* November: 3,000,000 x 63.6% and 5,000,000 x 34%; the fairs' rental in place of the forecast's, its commission next month. */
    expect(rowsOf(p, '2026-11', 'receipts')).toEqual([['DEP', 1_908_000], ['BAL', 1_700_000]]);
    expect(rowsOf(p, '2026-11', 'payments')).toEqual([['900-R001', 50_000], ['900-R032', 600_000]]);
    expect(rowsOf(p, '2026-12', 'receipts')).toEqual([['DEP', 1_000_000], ['BAL', 340_000]]);
    expect(rowsOf(p, '2026-12', 'payments')).toEqual([['900-C003', 150_000], ['900-R032', 200_000]]);
    expect(rowsOf(p, '2027-01', 'payments')).toEqual([['900-B003', 90_000]]);
    const nov = p.months[1]!.report.entries;
    expect(nov.find((e) => e.rowKey === '300-0000:DEP:FC')!.narration).toBe("Nov 2026 Forecast P&L sales · deposit · 63.6% of the month's new orders");
    expect(p.months[3]!.report.entries.find((e) => e.rowKey === '900-B003')!.narration).toBe('Nov 2026 fairs, Forecast Performance · Booth setup · paid 2 months later');
  });

  test('without the worked-out figures nothing changes, and the answer says why', async () => {
    const { app } = harness();
    const p = await get(app, 'from=2026-11&to=2026-11', 'no env');
    expect(p.collection).toMatchObject({ measured: null, months: [], fairs: false });
    expect(p.collection.reason).toContain('could not be read');
    expect(rpRead.mock.calls.map((x) => x[1])).toEqual([NOVEMBER_ASKED]);
    expect(rowsOf(p, '2026-11', 'payments')).toEqual([['900-C003', 100_000], ['900-R001', 50_000], ['900-R032', 400_000]]);
  });

  test("worked-out figures that could not be read refuse the forecast by name; nothing is kept, so asking again answers it whole", async () => {
    autoRead.mockResolvedValue({ ok: false, reason: 'the books: canceling statement due to statement timeout' });
    const { app } = harness();
    const res = await app.request('/accounting/reports/cash-flow-forecast?from=2026-11&to=2026-11', {}, ENV);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'load_failed', reason: "the Forecast P&L's worked-out figures were not read (the books: canceling statement due to statement timeout)" });
    autoRead.mockResolvedValue({ ok: true, inputs: INPUTS });
    const p = await get(app, 'from=2026-11&to=2026-11');
    expect(rowsOf(p, '2026-11', 'receipts')).toEqual([['DEP', 1_908_000], ['BAL', 1_700_000]]);
  });

  test("the Forecast Balance Sheet is refused the same way on its own page; the Dashboard, which shares its reads, keeps its page", async () => {
    autoRead.mockResolvedValue({ ok: false, reason: 'the books: canceling statement due to statement timeout' });
    const { sb } = harness();
    expect(await buildBalanceSheetForecast(ENV, sb as never, CO, [CO], '2026-11-24', null))
      .toEqual({ ok: false, reason: "the Forecast P&L's worked-out figures were not read (the books: canceling statement due to statement timeout)" });
    const counted = loadCountedForecast(ENV, sb as never, CO, '2026-11-24', { at: '2026-11-24', need: 'parts' });
    expect(await buildBalanceSheetForecast(ENV, sb as never, CO, [CO], '2026-11-24', { counted, report: null })).toMatchObject({ ok: true });
  });

  test("the running month: the bank as it stands, and what its forecast has still to bring in and pay out", async () => {
    const { app } = harness();
    const p = await get(app, 'from=2026-10&to=2026-11');
    expect(p.current).toMatchObject({ month: '2026-11', asAt: '2026-11-24', balanceSen: 7_000_000, passed: { orders: 0, sen: 0 } });
    const { receipts, payments, entries, columns } = p.current!.upcoming;
    expect(columns).toEqual([{ code: 'FORECAST', name: 'Upcoming' }]);
    expect(receipts.map((r) => [r.key, r.totalSen])).toEqual([['300-0000:DEP:FC', 908_000]]);
    expect(payments.map((r) => [r.key, r.totalSen])).toEqual([['900-R001', 50_000], ['900-R032', 150_000]]);
    expect(entries.map((e) => [e.rowKey, e.narration])).toEqual([
      ['300-0000:DEP:FC', "Estimate: RM 19,080.00 for the month, less RM 10,000.00 received so far · Nov 2026 Forecast P&L sales · deposit · 63.6% of the month's new orders"],
      ['900-R001', 'Estimate: RM 500.00 for the month, nothing paid so far · Nov 2026 Forecast P&L'],
      ['900-R032', 'Estimate: RM 6,000.00 for the month, less RM 4,500.00 paid so far · Nov 2026 fairs, Forecast Performance · Rental · paid the same month'],
    ]);
    expect((await get(app, 'from=2026-09&to=2026-10')).current).toBeNull();
  });

  test("a company that does not sell at fairs keeps the forecast's own costs", async () => {
    autoRead.mockResolvedValue({ ok: true, inputs: { ...INPUTS, newOrdersFrom: 'average' } });
    const { app } = harness();
    const p = await get(app, 'from=2026-11&to=2026-11');
    expect(p.collection.fairs).toBe(false);
    expect(fairsRead).not.toHaveBeenCalled();
    /* November's sales are typed: 5,000,000 x 63.6% (below). */
    expect(rowsOf(p, '2026-11', 'receipts')).toEqual([['DEP', 3_180_000], ['BAL', 1_700_000]]);
    expect(rowsOf(p, '2026-11', 'payments')).toEqual([['900-C003', 100_000], ['900-R001', 50_000], ['900-R032', 400_000]]);
  });
});

describe("a company without the Performance view (owner 2026-12-22: 「我现在有手打sales吗？有的话就跟着手打这些」)", () => {
  test('a month whose sales are typed takes them as its new orders; typed New orders win; a month without typed sales keeps the 3-month average', async () => {
    autoRead.mockResolvedValue({
      ok: true,
      inputs: { ...INPUTS, newOrdersFrom: 'average', horizon: ['2026-11', '2026-12', '2027-01'], newOrders: { '2026-11': 3_000_000, '2026-12': 2_000_000, '2027-01': 2_000_000 } },
    });
    const { app } = harness(undefined, [], [
      { company_id: CO, month: '2026-11', lines: { '500-0003': { amtSen: 5_000_000 } }, suppliers: {} },
      { company_id: CO, month: '2026-12', lines: { '900-R001': { amtSen: 50_000 } }, suppliers: {} },
      { company_id: CO, month: '2027-01', lines: { '500-0003': { amtSen: 1_000_000 } }, suppliers: {}, drivers: { newOrdersSen: 4_000_000 } },
      { company_id: 2, month: '2026-12', lines: { '500-0003': { amtSen: 99_900_000 } }, suppliers: {} },
    ]);
    const p = await get(app, 'from=2026-11&to=2026-11');
    expect(p.collection.months.map((m) => [m.month, m.newOrdersSen, m.onTypedSales, m.depositSen, m.settlementSen])).toEqual([
      ['2026-11', 5_000_000, true, 3_180_000, 1_700_000],
      ['2026-12', 2_000_000, false, 1_272_000, 0],
      ['2027-01', 4_000_000, false, 2_544_000, 340_000],
    ]);
    expect(rowsOf(p, '2026-12', 'receipts')).toEqual([['DEP', 1_272_000]]);
    const nov = p.months.find((m) => m.month === '2026-11')!.report.entries;
    expect(nov.find((e) => e.rowKey === '300-0000:DEP:FC')!.narration).toBe("Nov 2026 Forecast P&L sales · deposit · 63.6% of the month's typed sales, as its new orders");
  });

  test('a company selling at fairs keeps the Performance view as its new orders, its sales typed or not', async () => {
    const { app } = harness();
    const p = await get(app, 'from=2026-11&to=2026-11');
    expect(p.collection.months.map((m) => [m.month, m.newOrdersSen, m.onTypedSales])).toEqual([['2026-11', 3_000_000, false], ['2026-12', 2_000_000, false]]);
  });
});

describe('the collection rates table', () => {
  const put = (app: Hono, months: unknown) => app.request('/accounting/reports/cash-flow-forecast/rates', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ months }),
  }, ENV);

  test('reads the measured rates and what is typed for the next 12 months, not a month gone by (the PUT would refuse it back)', async () => {
    const { app } = harness(undefined, [
      { company_id: CO, month: '2026-12', deposit_bp: 5000, settlement_bp: null },
      { company_id: CO, month: '2026-10', deposit_bp: 7000, settlement_bp: null },
    ]);
    const res = await app.request('/accounting/reports/cash-flow-forecast/rates', {}, ENV);
    expect(res.status).toBe(200);
    const b = (await res.json()) as RatesPayload;
    expect(b.currentMonth).toBe('2026-11');
    expect(b.shown).toHaveLength(12);
    expect(b.shown[0]).toBe('2026-11');
    expect(b.months).toEqual({ '2026-12': { depositBp: 5000, settlementBp: null } });
    expect(b.measured).toMatchObject({ depositBp: 6360, settlementBp: 3400 });
  });

  test("takes the vouchers' write key; replaces the next 12 months' rates, a month gone by left alone; names a bad cell; the forecast follows at once", async () => {
    expect((await put(harness().app, {})).status).toBe(403);
    const { app, sb } = harness(['scm.payment_voucher.post', 'scm.payment_voucher.write'], [
      { company_id: CO, month: '2026-10', deposit_bp: 7000, settlement_bp: null },
      { company_id: CO, month: '2026-12', deposit_bp: 5000, settlement_bp: null },
      { company_id: 2, month: '2026-12', deposit_bp: 100, settlement_bp: null },
    ]);
    expect((await get(app, 'from=2026-11&to=2026-11')).collection.months[1]!.depositBp).toBe(5000);
    const bad = await put(app, { '2027-01': { depositBp: 20_001 } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'bad_cell', cell: '2027-01 Deposit %' });
    expect((await put(app, { '2026-10': { depositBp: 1 } })).status).toBe(400);
    const ok = await put(app, { '2026-11': { depositBp: null, settlementBp: 4000 } });
    expect(ok.status).toBe(200);
    expect((sb.tables.acc_cashflow_rates as Row[]).map((r) => [r.company_id, r.month, r.deposit_bp, r.settlement_bp]).sort()).toEqual([
      [1, '2026-10', 7000, null], [1, '2026-11', null, 4000], [2, '2026-12', 100, null],
    ]);
    const after = await get(app, 'from=2026-11&to=2026-11');
    expect(after.collection.months.map((m) => [m.month, m.depositBp, m.settlementBp, m.settlementTyped])).toEqual([
      ['2026-11', 6360, 4000, true], ['2026-12', 6360, 3400, false],
    ]);
  });
});
