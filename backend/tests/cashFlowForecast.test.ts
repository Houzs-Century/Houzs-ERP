/* The Cash Flow's P&L forecast column (step 2 of the Hookka forecast port).
   Pinned: the door's key and its range rule; each month a Cash Flow report of
   its own on the saved tree, the forecast on the actual money's lines (a
   purchase under Purchases, a salary under Salary & related, the customers'
   money under the debtor control's Deposit and Settlement); the months after
   the current one as far as the money reaches; the receipts measured over the
   3 complete months before today against their order month, imported,
   converted and mirror rows left out, another company's never read; a
   supplier's term from its own record, the suppliers without one named; the
   entries say where each figure came from; one answer per minute; party=1 lays
   the same money by debtor / creditor (owner 2026-12-21). Real handler, fake
   PostgREST. Made-up suppliers and figures. */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { ORDERS_WITH_PAID, cashFlowForecastHandler, clearCashFlowForecastCache, forecastInputsGetHandler, forecastInputsPutHandler, tfGetHandler, tfPutHandler, balanceSheetForecastHandler, type BsForecastPayload, type CashFlowForecastPayload, type ForecastInputsPayload, type TfPayload } from '../src/scm/routes/accounting-cashflow-forecast';
import { clearAutoCache } from '../src/scm/lib/forecast-auto';
import { receiptsPaymentsReport, type RpReport } from '../src/scm/routes/accounting-rp';
import type { LaidNode } from '../src/acc/report-layout';

const CO = 1;
const acc = (code: string, name: string, type: string, section: string, over: Row = {}): Row =>
  ({ company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, section, is_active: true, ...over });
const ACCOUNTS: Row[] = [
  acc('300-0000', 'ACCOUNT RECEIVEABLE', 'ASSET', 'CURRENT ASSETS'),
  acc('410-0010', 'ACCRUAL - SALARIES', 'LIABILITY', 'CURRENT LIABILITIES'),
  acc('500-0003', 'SALES OF SOFA', 'INCOME', 'SALES'),
  acc('601-0003', 'PURCHASE OF SOFA', 'EXPENSE', 'COST OF GOODS SOLD'),
  acc('601-0001', 'PURCHASES OF BEDDING', 'EXPENSE', 'COST OF GOODS SOLD'),
  acc('900-S100', 'STAFF SALARIES & OVERTIME', 'EXPENSE', 'EXPENSES'),
  acc('900-R001', 'RENTAL', 'EXPENSE', 'EXPENSES'),
  acc('202-1000', 'EQUIPMENT (OFFICE)', 'ASSET', 'FIXED ASSETS'),
  acc('202-1005', 'ACCUM. DEPRN. - EQUIPMENT (OFFICE)', 'ASSET', 'FIXED ASSETS'),
  acc('460-0001', 'LOAN - SAMPLE BANK', 'LIABILITY', 'LONG TERM LIABILITIES'),
  acc('460-0009', 'TRADE FINANCE - SAMPLE BANK', 'LIABILITY', 'CURRENT LIABILITIES'),
];
const RP_TREE = { version: 1, blocks: { accounts: [
  { kind: 'category', id: 'cf:in', label: 'CASH IN', flow: 'in', totalLabel: 'TOTAL CASH IN', children: [
    { kind: 'category', id: 'cf:in:deposit', label: 'DEPOSIT RECEIVED', children: [{ kind: 'account', code: '300-0000', flow: 'in' }] },
  ] },
  { kind: 'category', id: 'cf:ops', label: 'OPERATIONS OUTFLOWS', flow: 'out', totalLabel: 'TOTAL OPERATIONS OUTFLOWS', children: [
    { kind: 'category', id: 'cf:ops:purchases', label: 'PURCHASES', children: [{ kind: 'account', code: '601-0003', flow: 'out' }, { kind: 'account', code: '601-0001', flow: 'out' }] },
    { kind: 'category', id: 'cf:ops:salary', label: 'SALARY & RELATED', children: [{ kind: 'account', code: '410-0010', flow: 'out' }, { kind: 'account', code: '900-S100', flow: 'out' }] },
    { kind: 'category', id: 'cf:ops:rental', label: 'RENTAL', children: [{ kind: 'account', code: '900-R001', flow: 'out' }] },
  ] },
  { kind: 'category', id: 'cf:funding', label: 'FUNDING IN / (OUT)', flow: 'in', totalLabel: 'TOTAL FUNDING', children: [
    { kind: 'category', id: 'cf:funding:capex', label: 'CAPITAL EXPENDITURE (CAPEX)', children: [{ kind: 'account', code: '202-1000', flow: 'net' }, { kind: 'account', code: '202-1005', flow: 'net' }] },
    { kind: 'category', id: 'cf:funding:loan', label: 'LOAN & HP DRAWDOWN', children: [{ kind: 'account', code: '460-0001', flow: 'in' }] },
    { kind: 'category', id: 'cf:funding:loan-out', label: 'LOAN & HP REPAYMENT', children: [{ kind: 'account', code: '460-0001', flow: 'out' }] },
    { kind: 'category', id: 'cf:funding:tf', label: 'TRADE FINANCE', children: [{ kind: 'account', code: '460-0009', flow: 'net' }] },
  ] },
] } };
const PNL_TREE = { version: 1, blocks: { expenses: [
  { kind: 'category', id: 'pl:general', label: 'Administrative expense', children: [
    { kind: 'category', id: 'pl:general:salary', label: 'Salary & related', children: [{ kind: 'account', code: '900-S100' }] },
    { kind: 'category', id: 'pl:general:office', label: 'Office & admin', children: [{ kind: 'account', code: '900-R001' }] },
  ] },
] } };
const SUPPLIERS: Row[] = [
  { id: 'sup-a', company_id: CO, code: '400-A001', name: 'Alpha Trading', status: 'ACTIVE', payment_terms: 'NET 60' },
  { id: 'sup-b', company_id: CO, code: '400-B001', name: 'Beta Supplies', status: 'ACTIVE', payment_terms: null },
  { id: 'sup-c', company_id: CO, code: '400-C001', name: 'Cedar Works', status: 'ACTIVE', payment_terms: 'COD' },
];
const gl = (je: string, date: string, code: string, dr: number, cr: number, over: Row = {}): Row => ({
  company_id: CO, line_id: `${je}:${code}`, je_no: je, entry_date: date, source_type: 'PI', account_code: code, debit_sen: dr, credit_sen: cr,
  party_type: null, party_code: null, posted: true, reversed: false, reversed_by_je: null, ...over,
});
const bill = (je: string, date: string, code: string, supplier: string, sen: number): Row[] => [
  gl(je, date, code, sen, 0), gl(je, date, '400-0000', 0, sen, { party_type: 'SUPPLIER', party_code: supplier }),
];
/* Bedding is billed by Cedar (COD) and Beta (no term), equally, in the window; a November bill is outside it. */
const LEDGER: Row[] = [
  ...bill('PI-1', '2026-09-10', '601-0001', '400-C001', 300_000),
  ...bill('PI-2', '2026-10-05', '601-0001', '400-B001', 300_000),
  ...bill('PI-3', '2026-11-02', '601-0001', '400-A001', 900_000),
];
const FORECAST: Row[] = [
  { company_id: CO, month: '2026-11', lines: { '500-0003': { amtSen: 10_000_000 }, '601-0003': { bp: 5500 }, '900-S100': { amtSen: 2_000_000 }, '900-R001': { amtSen: 500_000 } },
    suppliers: { '601-0003': { 'sup-a': { amtSen: 3_000_000 }, 'sup-b': { amtSen: 1_000_000 } } } },
  { company_id: CO, month: '2026-12', lines: { '500-0003': { amtSen: 8_000_000 }, '601-0001': { amtSen: 400_000 } }, suppliers: {} },
  { company_id: 2, month: '2026-11', lines: { '500-0003': { amtSen: 99_900_000 } }, suppliers: {} },
];
/* The measured receipts: deposits in the order month, settlements a month after; what is not customers' money coming in is left out. */
const ORDERS: Row[] = [
  { company_id: CO, doc_no: 'SO-1', so_date: '2026-08-12', local_total_sen: 100_000 },
  { company_id: CO, doc_no: 'SO-2', so_date: '2026-09-03', local_total_sen: 100_000 },
  { company_id: 2, doc_no: 'SO-X', so_date: '2026-09-01', local_total_sen: 900_000 },
];
const pay = (id: string, doc: string, paidAt: string, sen: number, over: Row = {}): Row =>
  ({ id, company_id: CO, so_doc_no: doc, paid_at: paidAt, amount_sen: sen, method: 'transfer', mirror_of_payment_id: null, created_at: `${paidAt}T03:00:00Z`, ...over });
const PAYMENTS: Row[] = [
  pay('p1', 'SO-1', '2026-08-12', 60_000),                                  // deposit, the order month
  pay('p2', 'SO-1', '2026-09-20', 40_000),                                  // settlement, a month after
  pay('p3', 'SO-2', '2026-09-03', 60_000, { method: 'merchant' }),          // deposit, the order month
  pay('p4', 'SO-2', '2026-10-15', 40_000),                                  // settlement, a month after
  pay('p5', 'SO-2', '2026-09-04', 500_000, { method: 'imported' }),         // carried over from AutoCount
  pay('p6', 'SO-2', '2026-09-05', 500_000, { method: 'converted' }),        // moved in from another order
  pay('p7', 'SO-1', '2026-09-06', 500_000, { mirror_of_payment_id: 'p0' }), // a mirror row
  pay('p8', 'SO-X', '2026-09-01', 900_000, { company_id: 2 }),              // another company's
];

/** The Sales Orders list's relation: each order with its total less every payment row on it. */
const withPaid = (orders: Row[], payments: Row[]): Row[] => orders.map((o) => ({
  ...o,
  balance_sen_live: Number(o.local_total_sen ?? 0) - payments.filter((p) => p.company_id === o.company_id && p.so_doc_no === o.doc_no).reduce((n, p) => n + Number(p.amount_sen ?? 0), 0),
}));

function harness(perms: string[] = ['scm.payment_voucher.post'], inputs: Row[] = [], extra: Record<string, Row[]> = {}) {
  const sb = fakeSb({
    [ORDERS_WITH_PAID]: withPaid(extra.mfg_sales_orders ?? ORDERS, extra.mfg_sales_order_payments ?? PAYMENTS),
    accounts: ACCOUNTS.map((r) => ({ ...r })),
    acc_item_group_accounts: [{ company_id: CO, group_code: 'SOFA', sales_account: '500-0003', purchase_account: '601-0003' }],
    acc_forecast_pnl: FORECAST.map((r) => ({ ...r })),
    acc_report_layouts: [
      { report: 'rp', tree: RP_TREE, updated_at: null, updated_by: 'T' },
      { report: 'pnl', tree: PNL_TREE, updated_at: null, updated_by: 'T' },
    ],
    acc_account_roles: [],
    suppliers: SUPPLIERS.map((r) => ({ ...r })),
    v_gl_entries: LEDGER.map((r) => ({ ...r })),
    mfg_sales_orders: ORDERS.map((r) => ({ ...r })),
    mfg_sales_order_payments: PAYMENTS.map((r) => ({ ...r })),
    acc_forecast_inputs: inputs.map((r) => ({ ...r })),
    ...extra,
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
  app.get('/accounting/reports/cash-flow-forecast/inputs', forecastInputsGetHandler as never);
  app.put('/accounting/reports/cash-flow-forecast/inputs', forecastInputsPutHandler as never);
  app.get('/accounting/reports/cash-flow-forecast/tf', tfGetHandler as never);
  app.put('/accounting/reports/cash-flow-forecast/tf', tfPutHandler as never);
  app.get('/accounting/reports/balance-sheet-forecast', balanceSheetForecastHandler as never);
  app.get('/accounting/reports/receipts-payments', receiptsPaymentsReport as never);
  return { app, sb };
}
const get = async (app: Hono, q: string): Promise<CashFlowForecastPayload & { cached?: boolean }> => {
  const res = await app.request(`/accounting/reports/cash-flow-forecast?${q}`);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as CashFlowForecastPayload & { cached?: boolean };
};
/** A tree as "id = amount" lines, depth-first. */
const flat = (nodes: LaidNode[]): string[] => nodes.flatMap((n) => [`${n.id} = ${n.amountSen}`, ...flat(n.children)]);

beforeEach(() => { clearCashFlowForecastCache(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-24T04:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

describe('GET /accounting/reports/cash-flow-forecast', () => {
  test('each of its reports says when the layout it is laid on was saved, the Balance Sheet of the forecast its own (owner 2026-12-28)', async () => {
    const { app } = harness(undefined, [], { acc_report_layouts: [
      { report: 'rp', tree: RP_TREE, updated_at: '2026-11-20T10:00:00Z', updated_by: 'T' },
      { report: 'pnl', tree: PNL_TREE, updated_at: '2026-11-21T10:00:00Z', updated_by: 'T' },
      { report: 'balance_sheet', tree: { version: 1, blocks: { assets: [], liabilities: [], equity: [] } }, updated_at: '2026-11-22T10:00:00Z', updated_by: 'T' },
    ] });
    const b = await get(app, 'from=2026-10&to=2026-11');
    const reports = [...b.months.map((m) => m.report), ...b.docs!.months.map((m) => m.report), b.current!.upcoming];
    expect(reports.length).toBeGreaterThan(4);
    expect([...new Set(reports.map((r) => r.layout.asOf))]).toEqual(['2026-11-20T10:00:00Z']);
    const sheets = ((await (await app.request('/accounting/reports/balance-sheet-forecast')).json()) as BsForecastPayload).months;
    expect(sheets.length).toBeGreaterThan(0);
    expect([...new Set(sheets.map((m) => m.report.layout.asOf))]).toEqual(['2026-11-22T10:00:00Z']);
  });

  test("the statements' key; a range of months, from on or before to", async () => {
    expect((await harness(['scm.payment_voucher.write']).app.request('/accounting/reports/cash-flow-forecast?from=2026-11&to=2026-11')).status).toBe(403);
    const { app } = harness();
    for (const q of ['from=2026-11-01&to=2026-11-30', 'from=2026-12&to=2026-11', 'from=2023-01&to=2026-11', 'to=2026-11']) {
      expect((await app.request(`/accounting/reports/cash-flow-forecast?${q}`)).status, q).toBe(400);
    }
  });

  test('each month a Cash Flow report on the saved tree: the forecast on the actual money\'s lines; the later months as far as the money reaches', async () => {
    const { app } = harness();
    const b = await get(app, 'from=2026-10&to=2026-11');
    expect(b.currentMonth).toBe('2026-11');
    expect(b.months.map((m) => [m.month, m.future])).toEqual([['2026-10', false], ['2026-11', false], ['2026-12', true], ['2027-01', true]]);
    const nov = b.months[1]!.report;
    expect(nov.layout.stored).toBe(true);
    /* November: sales 100,000 as 60% deposit now and 40% settlement next month; Beta (no term) and the
       salaries next month; Alpha (NET 60) in January; the rent now. */
    expect(flat(nov.layout.tree)).toEqual([
      'cf:in = 6000000', 'cf:in:deposit = 6000000', 'in:grp:300-0000:DEP = 6000000', 'in:acc:300-0000:DEP:FC = 6000000',
      'cf:ops = 500000', 'cf:ops:rental = 500000', 'out:acc:900-R001 = 500000',
      'unassigned:out = 600000', 'out:acc:400-0000 = 300000', 'out:acc:400-0000:LATE = 300000',
    ]);
    expect(nov.totals).toMatchObject({ receiptsTotalSen: 6_000_000, paymentsTotalSen: 1_100_000, closingTotalSen: 4_900_000 });
    expect(nov.columns).toEqual([{ code: 'FORECAST', name: 'P&L forecast' }]);
    const dec = b.months[2]!.report;
    expect(flat(dec.layout.tree)).toEqual([
      'cf:in = 8800000', 'cf:in:deposit = 8800000',
      'in:grp:300-0000:DEP = 4800000', 'in:acc:300-0000:DEP:FC = 4800000',
      'in:grp:300-0000:BAL = 4000000', 'in:acc:300-0000:BAL:FC = 4000000',
      /* December's bedding (4,000.00, nobody typed) shared out to who billed it over the last 3 months: Cedar's half COD now, Beta's half (no term)
         in January; Beta's November figure; the salaries. */
      'cf:ops = 3200000', 'cf:ops:purchases = 1200000', 'out:acc:601-0003 = 1000000', 'out:acc:601-0001 = 200000',
      'cf:ops:salary = 2000000', 'out:acc:900-S100 = 2000000',
    ]);
    const jan = b.months[3]!.report;
    expect(flat(jan.layout.tree)).toEqual([
      'cf:in = 3200000', 'cf:in:deposit = 3200000', 'in:grp:300-0000:BAL = 3200000', 'in:acc:300-0000:BAL:FC = 3200000',
      'cf:ops = 3200000', 'cf:ops:purchases = 3200000', 'out:acc:601-0003 = 3000000', 'out:acc:601-0001 = 200000',
    ]);
    /* The entries say where each figure came from. */
    expect(jan.entries.filter((e) => e.rowKey === '601-0003')).toEqual([expect.objectContaining({
      sourceType: 'FORECAST', sourceDocNo: '2026-11', party: 'Alpha Trading', side: 'P', column: 'FORECAST', sen: 3_000_000,
      narration: 'Nov 2026 Forecast P&L · paid 2 months later',
    })]);
    expect([...dec.entries, ...jan.entries].filter((e) => e.rowKey === '601-0001').map((e) => [e.party, e.sen, e.narration])).toEqual([
      ['Cedar Works', 200_000, 'Dec 2026 Forecast P&L · its part by the last 3 months of purchases · paid the same month'],
      ['Beta Supplies', 200_000, 'Dec 2026 Forecast P&L · its part by the last 3 months of purchases · paid a month later (no payment term set)'],
    ]);
    /* October has no forecast month: an empty column. */
    expect(b.months[0]!.report.layout.tree).toEqual([]);
  });

  test("the measured receipts and the suppliers without a term are said; another company's are never read", async () => {
    const { app } = harness();
    const b = await get(app, 'from=2026-11&to=2026-11');
    expect(b.measured).toEqual({ from: '2026-08-01', to: '2026-10-31' });
    expect(b.receiptMix).toEqual([{ kind: 'DEP', months: 0, pct: 60 }, { kind: 'BAL', months: 1, pct: 40 }]);
    expect(b.flagged).toEqual([{ id: 'sup-b', code: '400-B001', name: 'Beta Supplies' }]);
    expect(b.nonCash).toEqual([]);
    /* Company 2's RM 999,000 of November sales reached nothing. */
    expect(b.months[0]!.report.totals.receiptsTotalSen).toBe(6_000_000);
  });

  test('a range ending before this month shows no later month; one answer per minute', async () => {
    const { app } = harness();
    const past = await get(app, 'from=2026-09&to=2026-10');
    expect(past.months.map((m) => m.month)).toEqual(['2026-09', '2026-10']);
    expect(past.docs).toBeNull();
    expect(past.cached).toBeUndefined();
    expect((await get(app, 'from=2026-09&to=2026-10')).cached).toBe(true);
  });
});

/* What the P&L forecast takes from the books (owner 2026-12-18 「两个都修」):
   the bills owed on the 1st, last month's payroll on its accruals, and each
   loan, hire-purchase and tax instalment at a third of what the bank paid
   over the measured months unless Capex & financing keys the month; a
   forecast month before this one adds no purchase or salary. Made-up figures. */
describe('the P&L forecast from the books', () => {
  const W = ['scm.payment_voucher.post', 'scm.payment_voucher.write'];
  const je = (no: string, date: string, src: string, lines: Array<[string, number, number]>): Row[] =>
    lines.map(([code, dr, cr]) => gl(no, date, code, dr, cr, { source_type: src, source_doc_no: no }));
  const books = (): Record<string, Row[]> => ({
    accounts: [
      ...ACCOUNTS,
      acc('310-0001', 'CASH AT BANK - SAMPLE', 'ASSET', 'CURRENT ASSETS', { acc_money: true }),
      acc('390-0000', 'TAX PREPAYMENT', 'ASSET', 'CURRENT ASSETS'),
      acc('410-0020', 'ACCRUAL - EPF', 'LIABILITY', 'CURRENT LIABILITIES'),
    ].map((r) => ({ ...r })),
    acc_forecast_pnl: [
      ...FORECAST,
      { company_id: CO, month: '2026-10', lines: { '500-0003': { amtSen: 1_000_000 }, '601-0003': { amtSen: 700_000 }, '900-S100': { amtSen: 450_000 } }, suppliers: { '601-0003': { 'sup-a': { amtSen: 700_000 } } } },
    ].map((r) => ({ ...r })),
    v_gl_entries: [
      ...LEDGER.map((r) => ({ ...r, source_doc_no: r.je_no })),
      ...je('JV-PAY', '2026-10-31', 'MANUAL', [['900-S100', 450_000, 0], ['410-0010', 0, 400_000], ['410-0020', 0, 50_000]]),
      ...je('PV-SAL', '2026-10-15', 'PV', [['900-S100', 20_000, 0], ['310-0001', 0, 20_000]]),
      ...je('JV-L0', '2026-08-02', 'MANUAL', [['310-0001', 3_000_000, 0], ['460-0001', 0, 3_000_000]]),
      ...je('PV-L1', '2026-09-05', 'PV', [['460-0001', 90_000, 0], ['310-0001', 0, 90_000]]),
      ...je('PV-L2', '2026-10-05', 'PV', [['460-0001', 90_000, 0], ['310-0001', 0, 90_000]]),
      ...je('PV-T1', '2026-10-15', 'PV', [['390-0000', 30_000, 0], ['310-0001', 0, 30_000]]),
    ],
  });
  const keyed = (month: string, code: string, sen: number): Row => ({ company_id: CO, month, account_code: code, amount_sen: sen, updated_at: '2026-11-20T00:00:00Z', updated_by: 'T' });
  const out = (r: { payments: Array<{ key: string; totalSen: number }> }) => r.payments.map((x) => [x.key, x.totalSen]);

  test("the current month pays the bills owed on its 1st, last month's payroll and the instalments; a keyed month wins, a keyed 0 is none; an earlier forecast month's purchases and salaries give way", async () => {
    const { app } = harness(undefined, [keyed('2026-12', '460-0001', 0), keyed('2027-01', '460-0001', -75_000)], books());
    const b = await get(app, 'from=2026-11&to=2026-11');
    const at = (ym: string) => b.months.find((m) => m.month === ym)!.report;
    expect(out(at('2026-11'))).toEqual([
      ['390-0000', 10_000], ['400-0000:LATE', 300_000], ['410-0010', 400_000], ['410-0020', 50_000], ['460-0001', 60_000], ['601-0001', 300_000], ['900-R001', 500_000],
    ]);
    expect(at('2026-11').receipts.map((x) => [x.key, x.totalSen])).toEqual([['300-0000:DEP:FC', 6_000_000], ['300-0000:BAL:FC', 400_000]]);
    expect(out(at('2026-12'))).toEqual([['390-0000', 10_000], ['601-0001', 200_000], ['601-0003', 1_000_000], ['900-S100', 2_000_000]]);
    expect(out(at('2027-01'))).toEqual([['390-0000', 10_000], ['460-0001', 75_000], ['601-0001', 200_000], ['601-0003', 3_000_000]]);
    expect(at('2026-11').entries.filter((e) => e.rowKey === '410-0010')).toEqual([expect.objectContaining({
      sourceType: 'FORECAST_BOOKS', sourceDocNo: '2026-10', party: 'Payroll', side: 'P', sen: 400_000, narration: 'Oct 2026 payroll in the books · paid the month after',
    })]);
    expect(at('2026-11').entries.find((e) => e.rowKey === '460-0001')).toMatchObject({
      sourceType: 'FORECAST_INPUT', party: 'Last 3 months’ average', narration: 'Nothing keyed for the month · a third of what the bank paid Aug 2026 to Oct 2026',
    });
    expect(at('2026-11').entries.find((e) => e.rowKey === '400-0000:LATE')).toMatchObject({ sourceType: 'FORECAST_BILL', sourceDocNo: 'PI-1', orderNo: null, party: 'Cedar Works' });
    expect(b.books).toEqual({ asAt: '2026-11-01', bills: 2, billSen: 600_000, payrollMonth: '2026-10', payrollSen: 450_000, instalments: 2, instalmentSen: 70_000 });
    const docsNov = b.docs!.months[0]!.report;
    expect(out(docsNov).filter(([key]) => ['390-0000', '410-0010', '410-0020', '460-0001'].includes(String(key)))).toEqual([
      ['390-0000', 10_000], ['410-0010', 400_000], ['410-0020', 50_000], ['460-0001', 60_000],
    ]);
  });

  test('Capex & financing offers each instalment with its average; a 0 keyed on one is kept, elsewhere dropped', async () => {
    const { app, sb } = harness(W, [], books());
    const res = await app.request('/accounting/reports/cash-flow-forecast/inputs');
    expect(res.status).toBe(200);
    const t = (await res.json()) as ForecastInputsPayload;
    expect(t.accounts.map((a) => [a.code, a.group.label])).toEqual([
      ['202-1000', 'CAPITAL EXPENDITURE (CAPEX)'],
      ['460-0001', 'LOAN & HP DRAWDOWN / LOAN & HP REPAYMENT'],
      ['390-0000', 'Loan, HP and tax instalments'],
    ]);
    expect(t.defaults).toEqual({ '390-0000': -10_000, '460-0001': -60_000 });
    expect(t.measured).toEqual({ from: '2026-08-01', to: '2026-10-31' });
    const ok = await app.request('/accounting/reports/cash-flow-forecast/inputs', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ months: { '2026-12': { '460-0001': 0, '390-0000': -12_000, '202-1000': 0 } } }),
    });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((sb.tables.acc_forecast_inputs as Row[]).map((r) => [r.month, r.account_code, r.amount_sen]).sort()).toEqual([
      ['2026-12', '390-0000', -12_000], ['2026-12', '460-0001', 0],
    ]);
    const again = (await (await app.request('/accounting/reports/cash-flow-forecast/inputs')).json()) as ForecastInputsPayload;
    expect(again.months).toEqual({ '2026-12': { '390-0000': -12_000, '460-0001': 0 } });
  });
});

/* Step 3 of the Hookka forecast port (2026-11-24): the Capex & financing
   table. Pinned: the accounts on offer are the funding block's, trade finance
   and accumulated depreciation aside; the table shows twelve months from this
   one; a save takes the vouchers' write key, replaces the company's whole
   table, refuses an account the layout does not offer, never touches another
   company's rows and is seen by the forecast at once; a keyed amount sits in
   the forecast on its own account in its own month, a past month too, and
   carries the later months as far as it reaches. Made-up figures. */
describe('the Capex & financing table', () => {
  const W = ['scm.payment_voucher.post', 'scm.payment_voucher.write'];
  const row = (company: number, month: string, code: string, sen: number): Row => ({ company_id: company, month, account_code: code, amount_sen: sen, updated_at: '2026-11-20T00:00:00Z', updated_by: 'T' });
  const put = (app: Hono, months: unknown) => app.request('/accounting/reports/cash-flow-forecast/inputs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ months }) });

  test('reading: the offered accounts grouped as the layout places them, twelve months from this one, the stored amounts, what is left to clear', async () => {
    const { app } = harness(undefined, [row(CO, '2026-12', '460-0001', 50_000_000), row(CO, '2027-02', '460-0009', -100), row(2, '2026-12', '202-1000', -1)]);
    const res = await app.request('/accounting/reports/cash-flow-forecast/inputs');
    expect(res.status).toBe(200);
    const b = (await res.json()) as ForecastInputsPayload;
    expect(b.currentMonth).toBe('2026-11');
    expect(b.shown).toEqual(['2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09', '2027-10']);
    expect(b.accounts.map((a) => [a.code, a.group.label])).toEqual([
      ['202-1000', 'CAPITAL EXPENDITURE (CAPEX)'],
      ['460-0001', 'LOAN & HP DRAWDOWN / LOAN & HP REPAYMENT'],
    ]);
    /* Company 2's row is never read. */
    expect(b.months).toEqual({ '2026-12': { '460-0001': 50_000_000 }, '2027-02': { '460-0009': -100 } });
    expect(b.notOffered).toEqual([{ code: '460-0009', name: 'TRADE FINANCE - SAMPLE BANK' }]);
  });

  test('saving: the write key; the whole table replaced; an account not offered refused by name; another company untouched; the forecast sees it at once', async () => {
    expect((await put(harness().app, {})).status).toBe(403);
    const { app, sb } = harness(W, [row(CO, '2026-12', '460-0001', 50_000_000), row(CO, '2026-10', '202-1000', -300_000), row(2, '2026-12', '202-1000', -1)]);
    /* Read the forecast once, so the minute's memory holds it. */
    const before = await get(app, 'from=2026-10&to=2026-11');
    expect(before.months.find((m) => m.month === '2026-12')!.report.layout.tree.some((n) => n.id === 'cf:funding')).toBe(true);
    const bad = await put(app, { '2026-12': { '460-0009': -100 } });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: 'bad_cell', cell: '2026-12 460-0009' });
    /* December's drawdown cleared, a January repayment and a February purchase of equipment keyed; October kept. */
    const ok = await put(app, { '2026-10': { '202-1000': -300_000 }, '2027-01': { '460-0001': -1_500_000 }, '2027-02': { '202-1000': -2_000_000, '460-0001': 0 } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    const rows = (sb.tables.acc_forecast_inputs as Row[]).map((r) => [r.company_id, r.month, r.account_code, r.amount_sen, r.updated_by]).sort();
    expect(rows).toEqual([
      [1, '2026-10', '202-1000', -300_000, 'Chew'],
      [1, '2027-01', '460-0001', -1_500_000, 'Chew'],
      [1, '2027-02', '202-1000', -2_000_000, 'Chew'],
      [2, '2026-12', '202-1000', -1, 'T'],
    ]);
    const after = await get(app, 'from=2026-10&to=2026-11');
    expect(after.cached).toBeUndefined();
    expect(after.months.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12', '2027-01', '2027-02']);
    /* A past month keeps what was keyed for it; the repayment sits on the loan's Out line, the capex on its Net line. */
    expect(flat(after.months[0]!.report.layout.tree)).toEqual(['cf:funding = -300000', 'cf:funding:capex = -300000', 'net:acc:202-1000 = -300000']);
    /* Under the funding block (an In side), money out prints negative, as the actual report prints it. */
    const jan = flat(after.months[3]!.report.layout.tree);
    expect(jan.slice(jan.indexOf('cf:funding = -1500000'))).toEqual(['cf:funding = -1500000', 'cf:funding:loan-out = -1500000', 'out:acc:460-0001 = -1500000']);
    expect(after.months[4]!.report.entries.find((e) => e.rowKey === '202-1000')).toMatchObject({ sourceType: 'FORECAST_INPUT', party: 'Keyed on Cash Flow (Capex & financing)', side: 'P', sen: 2_000_000 });
  });
});

/* Step 4 of the Hookka forecast port (2026-11-24): the Orders & bills column.
   Pinned: the current month as at its 1st — an order's balance with what was
   paid on it since added back, an order placed since then left out, one whose
   delivery date had passed on its own row; the bills the books owe, a
   supplier's payment that names no bill paying its oldest, each bill paid on
   its plan, its due date or its supplier's term on the accounts it was bought
   on, a past-due one and an opening balance on the creditor control's own
   row; the later months from today's orders and bills; an order with no
   delivery date in no month, by the year ordered; the Forecast P&L's rent
   less the rent bill already counted; another company's orders never read;
   an order's balance is its total less its payment rows, whatever the stale
   header column says (owner 2026-12-18). Made-up names and figures. */
describe('the Orders & bills column', () => {
  const order = (doc: string, soDate: string, balance: number, delivery: string | null, over: Row = {}): Row => ({
    company_id: CO, doc_no: doc, so_date: soDate, local_total_sen: balance, balance_sen: balance, status: 'IN_PRODUCTION',
    debtor_name: `Customer ${doc}`, customer_delivery_date: delivery, amended_delivery_date: null, ...over,
  });
  const api = (doc: string, date: string, sen: number): Row[] =>
    bill(doc, date, '900-R001', '400-D001', sen).map((r) => ({ ...r, source_type: 'API', source_doc_no: doc }));
  const extra = (): Record<string, Row[]> => ({
    suppliers: [...SUPPLIERS, { id: 'sup-d', company_id: CO, code: '400-D001', name: 'Delta Property', status: 'ACTIVE', payment_terms: 'NET 30' }].map((r) => ({ ...r })),
    mfg_sales_orders: [
      ...ORDERS,
      order('SO-10', '2026-10-05', 200_000, '2026-11-20', { local_total_sen: 250_000 }),
      order('SO-11', '2026-09-01', 300_000, '2026-10-15', { status: 'DELIVERED' }),
      order('SO-12', '2026-11-05', 400_000, '2026-12-10'),
      order('SO-13', '2026-06-01', 100_000, null),
      order('SO-14', '2025-03-01', 70_000, null),
      order('SO-15', '2026-10-01', 500_000, '2028-01-01'),
      order('SO-16', '2026-10-01', 999, '2026-11-02', { status: 'CANCELLED' }),
      order('SO-17', '2026-10-10', 0, '2026-11-03', { local_total_sen: 80_000 }),
      order('SO-18', '2026-10-10', 50_000, '2026-11-01', { amended_delivery_date: '2026-12-01' }),
      order('SO-19', '2026-07-20', 120_000, '2026-07-30', { status: 'DELIVERED' }),
      order('SO-Y', '2026-10-01', 777_000, '2026-11-15', { company_id: 2 }),
    ].map((r) => ({ ...r })),
    mfg_sales_order_payments: [...PAYMENTS, pay('p9', 'SO-10', '2026-11-10', 50_000), pay('p10', 'SO-17', '2026-11-03', 80_000), pay('p11', 'SO-19', '2026-07-25', 120_000)].map((r) => ({ ...r })),
    v_gl_entries: [
      ...LEDGER.map((r) => ({ ...r, source_doc_no: r.je_no })),
      /* Cedar paid in October by a voucher that names no bill: its oldest bill is the one paid. */
      gl('PV-1', '2026-10-20', '400-0000', 300_000, 0, { source_type: 'PV', source_doc_no: 'PV-1', party_type: 'SUPPLIER', party_code: '400-C001' }),
      gl('PV-1', '2026-10-20', '310-0001', 0, 300_000, { source_type: 'PV', source_doc_no: 'PV-1' }),
      /* Beta's balance brought over when the books began. */
      gl('OB-1', '2026-08-31', '400-0000', 0, 50_000, { source_type: 'OB', source_doc_no: null, party_type: 'SUPPLIER', party_code: '400-B001' }),
      /* Delta's rent: October's due on 5 November, November's on 5 December. */
      ...api('API-0', '2026-10-28', 200_000),
      ...api('API-1', '2026-11-10', 120_000),
    ],
    purchase_invoices: ['PI-1', 'PI-2', 'PI-3'].map((no) => ({ id: no.toLowerCase(), company_id: CO, invoice_number: no, due_date: null, exchange_rate: null, status: 'POSTED', total_sen: 1, paid_sen: 0, migrated_no_stock: false })),
    ap_invoices: [
      { id: 'api-0', company_id: CO, invoice_number: 'API-0', due_date: '2026-11-05' },
      { id: 'api-1', company_id: CO, invoice_number: 'API-1', due_date: '2026-12-05' },
    ],
    ap_invoice_lines: [
      { company_id: CO, invoice_id: 'api-0', debit_account_code: '900-R001', amount_sen: 200_000 },
      { company_id: CO, invoice_id: 'api-1', debit_account_code: '900-R001', amount_sen: 120_000 },
    ],
    payment_vouchers: [{ id: 'pv-1', company_id: CO, pv_number: 'PV-1', voucher_date: '2026-10-20' }],
    /* Alpha's November bill (NET 60) is planned for 15 December. */
    acc_bill_plans: [{ company_id: CO, bill_kind: 'PI', bill_id: 'pi-3', planned_on: '2026-12-15' }],
  });
  const rows = (r: { receipts: Array<{ key: string; name: string; totalSen: number }>; payments: Array<{ key: string; name: string; totalSen: number }> }) => ({
    in: r.receipts.map((x) => [x.key, x.name, x.totalSen]),
    out: r.payments.map((x) => [x.key, x.name, x.totalSen]),
  });

  test('the current month as at its 1st; the later months from today; what is in no month is said', async () => {
    const { app } = harness(undefined, [], extra());
    const b = await get(app, 'from=2026-09&to=2026-11');
    const docs = b.docs!;
    expect(docs.asAt).toBe('2026-11-01');
    expect(docs.months.map((m) => [m.month, m.future])).toEqual([['2026-11', false], ['2026-12', true]]);
    const nov = docs.months[0]!.report;
    expect(nov.columns).toEqual([{ code: 'FORECAST', name: 'Orders & bills' }]);
    expect(rows(nov)).toEqual({
      in: [
        ['300-0000:BAL:LATE', 'Past delivery date, not paid', 300_000],
        ['300-0000:BAL:ORD', 'Open orders (balance on delivery)', 330_000],
      ],
      out: [
        ['400-0000:LATE', 'Supplier bills past due', 50_000],
        ['601-0001', 'PURCHASES OF BEDDING', 300_000],
        ['900-R001', 'RENTAL', 500_000],
      ],
    });
    expect(nov.entries.filter((e) => e.rowKey === '900-R001').map((e) => [e.sourceType, e.sourceDocNo, e.party, e.sen, e.narration])).toEqual([
      ['FORECAST_BILL', 'API-0', 'Delta Property', 200_000, 'due 2026-11-05'],
      ['FORECAST', '2026-11', 'RENTAL', 300_000, 'Nov 2026 Forecast P&L · less the bills already counted'],
    ]);
    expect(nov.entries.find((e) => e.sourceDocNo === 'SO-10')).toMatchObject({ sourceType: 'FORECAST_ORDER', orderNo: 'SO-10', party: 'Customer SO-10', sen: 250_000, side: 'R', narration: 'delivery 2026-11-20 · balance on delivery' });
    const pnlNov = b.months.find((m) => m.month === '2026-11')!.report;
    expect(pnlNov.entries.filter((e) => e.rowKey === '900-R001').map((e) => [e.sourceType, e.sourceDocNo, e.sen, e.narration])).toEqual([
      ['FORECAST', '2026-11', 300_000, 'Nov 2026 Forecast P&L · less the bills already counted'],
      ['FORECAST_BILL', 'API-0', 200_000, 'due 2026-11-05'],
    ]);
    const dec = docs.months[1]!.report;
    expect(rows(dec)).toEqual({
      in: [['300-0000:BAL:ORD', 'Open orders (balance on delivery)', 450_000]],
      out: [['601-0001', 'PURCHASES OF BEDDING', 900_000], ['900-R001', 'RENTAL', 120_000], ['900-S100', 'STAFF SALARIES & OVERTIME', 2_000_000]],
    });
    expect(dec.entries.find((e) => e.sourceDocNo === 'PI-3')).toMatchObject({ party: 'Alpha Trading', narration: 'planned for 2026-12-15' });
    expect(docs.undated).toEqual([{ year: '2025', orders: 1, sen: 70_000 }, { year: '2026', orders: 1, sen: 100_000 }]);
    expect(docs.beyond).toEqual({ orders: 1, orderSen: 500_000, bills: 0, billSen: 0 });
    expect(docs.flagged).toEqual(['Beta Supplies']);
  });

  /* Owner 2026-12-21 「做」: the forecast also by debtor / creditor, on the rows the actual money has there. SO-10 and SO-18
     are one customer's; SO-11 and SO-12 two people's on the book's shared cash code; a landlord is on the other creditors. */
  const people = (): Record<string, Row[]> => {
    const base = extra();
    const who: Record<string, Row> = {
      'SO-10': { customer_id: 'cust-7', debtor_name: 'Sample Seven' }, 'SO-18': { customer_id: 'cust-7', debtor_name: 'SAMPLE SEVEN' },
      'SO-11': { debtor_code: '300-C002', debtor_name: 'Sample One' }, 'SO-12': { debtor_code: '300-C002', debtor_name: 'Sample Two' },
    };
    return {
      ...base,
      accounts: [...ACCOUNTS, acc('400-0000', 'ACCOUNT PAYABLE', 'LIABILITY', 'CURRENT LIABILITIES'), acc('405-0000', 'OTHER CREDITORS', 'LIABILITY', 'CURRENT LIABILITIES')],
      suppliers: [...base.suppliers!, { id: 'sup-e', company_id: CO, code: '405-E001', name: 'Echo Estates', status: 'ACTIVE', payment_terms: 'NET 30' }],
      mfg_sales_orders: base.mfg_sales_orders!.map((o) => ({ ...o, ...(who[String(o.doc_no)] ?? {}) })),
      v_gl_entries: [
        ...base.v_gl_entries!,
        gl('API-2', '2026-10-20', '900-R001', 60_000, 0, { source_type: 'API', source_doc_no: 'API-2' }),
        gl('API-2', '2026-10-20', '405-0000', 0, 60_000, { source_type: 'API', source_doc_no: 'API-2', party_type: 'SUPPLIER', party_code: '405-E001' }),
      ],
      ap_invoices: [...base.ap_invoices!, { id: 'api-2', company_id: CO, invoice_number: 'API-2', due_date: '2026-11-19' }],
      ap_invoice_lines: [...base.ap_invoice_lines!, { company_id: CO, invoice_id: 'api-2', debit_account_code: '900-R001', amount_sen: 60_000 }],
    };
  };

  test("by debtor / creditor: each customer's and supplier's money on a row of its own, past due or not; what names no party on its account", async () => {
    const { app } = harness(undefined, [], people());
    const b = await get(app, 'from=2026-11&to=2026-11&party=1');
    const nov = b.docs!.months[0]!.report;
    expect(nov.byParty).toBe(true);
    expect(rows(nov)).toEqual({
      in: [
        ['300-0000:300-C002:SAMPLE ONE', 'Sample One · ACCOUNT RECEIVEABLE', 300_000],
        ['300-0000:cust-7', 'Sample Seven · ACCOUNT RECEIVEABLE', 250_000],
        ['300-0000:CUSTOMER SO-17', 'Customer SO-17 · ACCOUNT RECEIVEABLE', 80_000],
      ].sort((x, y) => String(x[1]).localeCompare(String(y[1]))),
      out: [
        ['400-0000:400-B001', 'Beta Supplies · ACCOUNT PAYABLE', 350_000],
        ['400-0000:400-D001', 'Delta Property · ACCOUNT PAYABLE', 200_000],
        ['405-0000:405-E001', 'Echo Estates · OTHER CREDITORS', 60_000],
        ['900-R001', 'RENTAL', 240_000],
      ],
    });
    expect(flat(nov.layout.tree).filter((x) => x.includes(':grp:'))).toEqual([]);
    expect(nov.entries.filter((e) => e.rowKey === '400-0000:400-B001').map((e) => [e.sourceDocNo, e.party, e.sen])).toEqual([[expect.any(String), 'Beta Supplies', 50_000], ['PI-2', 'Beta Supplies', 300_000]]);
    const dec = b.docs!.months[1]!.report;
    expect(rows(dec).in).toEqual([
      ['300-0000:cust-7', 'SAMPLE SEVEN · ACCOUNT RECEIVEABLE', 50_000],
      ['300-0000:300-C002:SAMPLE TWO', 'Sample Two · ACCOUNT RECEIVEABLE', 400_000],
    ]);
    /* The P&L forecast: its sales one row, each supplier's part of a purchase, typed or by what it billed lately, with that supplier's bills. */
    const pnl = (ym: string) => rows(b.months.find((m) => m.month === ym)!.report);
    expect(pnl('2026-11').in).toEqual([['300-0000:FC', 'Forecast sales · ACCOUNT RECEIVEABLE', 6_000_000]]);
    expect(pnl('2026-12').in).toEqual([['300-0000:FC', 'Forecast sales · ACCOUNT RECEIVEABLE', 8_800_000]]);
    expect(pnl('2026-12').out).toEqual([
      ['400-0000:400-B001', 'Beta Supplies · ACCOUNT PAYABLE', 1_000_000],
      ['400-0000:400-C001', 'Cedar Works · ACCOUNT PAYABLE', 200_000],
      ['900-S100', 'STAFF SALARIES & OVERTIME', 2_000_000],
    ]);
    expect(pnl('2027-01').out).toEqual([['400-0000:400-A001', 'Alpha Trading · ACCOUNT PAYABLE', 3_000_000], ['400-0000:400-B001', 'Beta Supplies · ACCOUNT PAYABLE', 200_000]]);
  });

  test('by debtor / creditor every total and every entry is the one by account; the two answers are kept apart', async () => {
    const { app } = harness(undefined, [], people());
    const account = await get(app, 'from=2026-09&to=2026-11');
    const party = await get(app, 'from=2026-09&to=2026-11&party=1');
    expect(party.cached).toBeUndefined();
    expect((await get(app, 'from=2026-09&to=2026-11')).months[2]!.report.byParty).toBe(false);
    const sides = (p: CashFlowForecastPayload) => [...p.months, ...p.docs!.months, { month: 'upcoming', report: p.current!.upcoming }];
    expect(sides(party).map((m) => m.month)).toEqual(sides(account).map((m) => m.month));
    const entry = ({ rowKey: _row, ...e }: { rowKey: string } & Record<string, unknown>): string => JSON.stringify(e);
    let moved = 0;
    sides(party).forEach((m, i) => {
      const own = sides(account)[i]!.report;
      expect(m.report.totals, m.month).toEqual(own.totals);
      expect([m.report.layout.inSen, m.report.layout.outSen]).toEqual([own.layout.inSen, own.layout.outSen]);
      expect(m.report.entries.map(entry).sort()).toEqual(own.entries.map(entry).sort());
      moved += m.report.entries.filter((e) => /^(300|400|405)-0000:/.test(e.rowKey)).length;
      for (const e of m.report.entries) expect([...m.report.receipts, ...m.report.payments].some((r) => r.key === e.rowKey), e.rowKey).toBe(true);
    });
    expect(moved).toBeGreaterThan(10);
    const { months: _a, docs: docsA, current: nowA, ...restA } = account;
    const { months: _p, docs: docsP, current: nowP, ...restP } = party;
    expect(restP).toEqual(restA);
    expect({ ...nowP, upcoming: null }).toEqual({ ...nowA, upcoming: null });
    expect({ ...docsP, months: [] }).toEqual({ ...docsA, months: [] });
  });

  /* Owner 2026-12-28 「做」: the running month is what was received and paid plus what is still to come before its end, and
     the next month opens from there. Four bills are paid in the second reading: Delta's rent due this month, Beta's bill
     past its time, Alpha's due next month, and one Beta billed this month; the last voucher is dated four days ahead. */
  const running = (paid: boolean): Record<string, Row[]> => {
    const base = extra();
    const pays: Array<[pv: string, date: string, supplier: string, bill: { pi?: string; api?: string }, sen: number]> = [
      ['PV-11', '2026-11-20', '400-D001', { api: 'api-0' }, 200_000],
      ['PV-12', '2026-11-21', '400-B001', { pi: 'pi-7' }, 90_000],
      ['PV-13', '2026-11-23', '400-A001', { pi: 'pi-8' }, 700_000],
      ['PV-14', '2026-11-28', '400-B001', { pi: 'pi-9' }, 400_000],
    ];
    const made = paid ? pays : [];
    return {
      ...base,
      accounts: [...ACCOUNTS, acc('310-0001', 'CASH AT BANK - SAMPLE', 'ASSET', 'CURRENT ASSETS', { acc_money: true })].map((r) => ({ ...r })),
      mfg_sales_orders: [...base.mfg_sales_orders!, order('SO-20', '2026-10-02', 60_000, '2026-11-28'), order('SO-Z', '2026-10-02', 5_000_000, '2026-11-29', { company_id: 2 })],
      v_gl_entries: [
        ...base.v_gl_entries!,
        gl('OB-BANK', '2026-08-31', '310-0001', 9_000_000, 0, { source_type: 'OPENING', source_doc_no: 'OB-1' }),
        gl('OB-BANK2', '2026-08-31', '310-0001', 77_000_000, 0, { source_type: 'OPENING', source_doc_no: 'OB-2', company_id: 2 }),
        ...bill('PI-7', '2026-09-12', '601-0001', '400-B001', 90_000).map((r) => ({ ...r, source_doc_no: 'PI-7' })),
        ...bill('PI-8', '2026-10-12', '601-0001', '400-A001', 700_000).map((r) => ({ ...r, source_doc_no: 'PI-8' })),
        ...bill('PI-9', '2026-11-06', '601-0003', '400-B001', 400_000).map((r) => ({ ...r, source_doc_no: 'PI-9' })),
        ...made.flatMap(([no, date, supplier, , sen]) => [
          gl(no, date, '400-0000', sen, 0, { source_type: 'PV', source_doc_no: no, party_type: 'SUPPLIER', party_code: supplier }),
          gl(no, date, '310-0001', 0, sen, { source_type: 'PV', source_doc_no: no }),
        ]),
      ],
      purchase_invoices: [...base.purchase_invoices!, ...['PI-7', 'PI-8', 'PI-9'].map((no) => ({ ...base.purchase_invoices![0]!, id: no.toLowerCase(), invoice_number: no }))],
      payment_vouchers: [...base.payment_vouchers!, ...made.map(([no, date]) => ({ id: no.toLowerCase(), company_id: CO, pv_number: no, voucher_date: date, status: 'POSTED' }))],
      pv_allocations: made.map(([no, , , b, sen]) => ({ id: `al-${no}`, company_id: CO, pv_id: no.toLowerCase(), pi_id: b.pi ?? null, ap_invoice_id: b.api ?? null, amount_sen: sen, applied_sen: sen, from_advance: false })),
    };
  };
  const readingOf = async (tables: Record<string, Row[]>, q: string) => {
    clearCashFlowForecastCache();
    const { app } = harness(undefined, [], tables);
    const forecast = await get(app, `from=2026-10&to=2026-11${q}`);
    const actual = (await (await app.request(`/accounting/reports/receipts-payments?from=2026-11-01&to=2026-11-30${q}`)).json()) as RpReport;
    return { forecast, actual, current: forecast.current! };
  };
  const reading = (paid: boolean, q = '') => readingOf(running(paid), q);
  const byRow = (...reports: Array<Pick<RpReport, 'receipts' | 'payments'>>): Record<string, number> => {
    const at: Record<string, number> = {};
    for (const [side, r] of reports.flatMap((x) => [...x.receipts.map((r) => ['in', r] as const), ...x.payments.map((r) => ['out', r] as const)])) at[`${side} ${r.key}`] = (at[`${side} ${r.key}`] ?? 0) + r.totalSen;
    return at;
  };

  test('the running month: what is still to come from today; the bank as the Actual leaves it', async () => {
    const { current, actual } = await reading(false);
    expect(current).toMatchObject({ month: '2026-11', asAt: '2026-11-24', balanceSen: actual.totals.closingTotalSen, passed: { orders: 2, sen: 500_000 } });
    expect(current.balanceSen).toBe(9_000_000 - 300_000);
    expect(rows(current.upcoming)).toEqual({
      in: [['300-0000:DEP:FC', 'Forecast sales', 6_000_000], ['300-0000:BAL:ORD', 'Open orders (balance on delivery)', 60_000]],
      out: [['400-0000:LATE', 'Supplier bills past due', 140_000], ['601-0001', 'PURCHASES OF BEDDING', 300_000], ['900-R001', 'RENTAL', 500_000]],
    });
    expect(current.upcoming.entries.filter((e) => e.rowKey === '900-R001').map((e) => [e.sourceType, e.sourceDocNo, e.sen, e.narration])).toEqual([
      ['FORECAST_BILL', 'API-0', 200_000, 'due 2026-11-05'],
      ['FORECAST', '2026-11', 300_000, 'Estimate: RM 5,000.00 for the month, less RM 2,000.00 of bills still to pay · Nov 2026 Forecast P&L'],
    ]);
  });

  test('card money is received on the day of the swipe, whatever the bank has paid out of it yet', async () => {
    const base = running(false);
    const swipe = { source_type: 'SOPAY', source_doc_no: 'p21' };
    const { actual, current } = await readingOf({
      ...base,
      mfg_sales_orders: [...base.mfg_sales_orders!, order('SO-21', '2026-11-18', 250_000, '2027-03-01', { local_total_sen: 400_000 })],
      mfg_sales_order_payments: [...base.mfg_sales_order_payments!, pay('p21', 'SO-21', '2026-11-18', 150_000, { method: 'merchant' })],
      v_gl_entries: [...base.v_gl_entries!, gl('SP-1', '2026-11-18', '326-0000', 150_000, 0, swipe), gl('SP-1', '2026-11-18', '300-0000', 0, 150_000, swipe)],
      acc_settlement_matches: [{ id: 1, company_id: CO, payment_source: 'SOPAY', payment_id: 'p21', settlement_row_id: 1 }],
      acc_settlement_rows: [{ id: 1, company_id: CO, batch_id: 1, confirmed_at: '2026-11-19T03:00:00Z' }],
      acc_settlement_batches: [{ id: 1, company_id: CO, stated_net_sen: 150_000, net_sen: 150_000 }],
      acc_settlement_receipts: [{ id: 1, company_id: CO, batch_id: 1, received_on: '2026-11-20', amount_sen: 60_000, charge_sen: 0, je_no: 'JE-1' }],
    }, '');
    expect(actual.receipts.map((r) => [r.key, r.totalSen])).toEqual([['300-0000:DEP:CARD-BANK', 60_000], ['300-0000:DEP:CARD-MATCHED', 90_000]]);
    expect(current.balanceSen).toBe(actual.totals.closingTotalSen);
    expect(current.balanceSen).toBe(9_000_000 - 300_000 + 150_000);
    expect(rows(current.upcoming).in).toEqual([['300-0000:DEP:FC', 'Forecast sales', 6_000_000 - 150_000], ['300-0000:BAL:ORD', 'Open orders (balance on delivery)', 60_000]]);
  });

  for (const [page, q] of [['by account', ''], ['by debtor / creditor', '&party=1']] as const) {
    test(`paying bills moves them from Upcoming to Actual, ${page}: the month ends the same but for what was paid early, and the later months owe that much less`, async () => {
      const [before, after] = [await reading(false, q), await reading(true, q)];
      const monthEnd = (r: typeof before): number => r.current.balanceSen + r.current.upcoming.totals.receiptsTotalSen! - r.current.upcoming.totals.paymentsTotalSen!;
      const early = 700_000 + 400_000;
      expect(before.current.balanceSen - after.current.balanceSen).toBe(200_000 + 90_000 + early);
      expect(monthEnd(before) - monthEnd(after)).toBe(early);
      const [was, is] = [byRow(before.actual, before.current.upcoming), byRow(after.actual, after.current.upcoming)];
      const outOf = (at: Record<string, number>): number => Object.entries(at).filter(([key]) => key.startsWith('out ')).reduce((n, [, sen]) => n + sen, 0);
      expect(outOf(is) - outOf(was)).toBe(early);
      for (const key of Object.keys(was).filter((k) => k.startsWith('in ') || k.endsWith('900-R001') || k.endsWith('400-D001'))) expect(is[key], key).toBe(was[key]);
      const paidIn = (r: typeof before, ym: string): number => r.forecast.months.find((m) => m.month === ym)!.report.totals.paymentsTotalSen!;
      expect(paidIn(before, '2026-11')).toBe(paidIn(after, '2026-11'));
      expect(paidIn(before, '2026-12') - paidIn(after, '2026-12')).toBe(early);
      expect(paidIn(before, '2027-01')).toBe(paidIn(after, '2027-01'));
    });
  }

  test('a typed month pays its costs with no figure out of the operating expense line the Performance setting names; a month of worked-out figures does not', async () => {
    const stillToPay = async (month: Row, settings: Row[]): Promise<number | undefined> => {
      clearCashFlowForecastCache();
      const base = running(false);
      const direct = (no: string, code: string, sen: number): Row[] => [
        gl(no, '2026-11-18', code, sen, 0, { source_type: 'PV', source_doc_no: no }), gl(no, '2026-11-18', '310-0001', 0, sen, { source_type: 'PV', source_doc_no: no }),
      ];
      const { app } = harness(undefined, [], {
        ...base,
        accounts: [...base.accounts!, acc('900-O001', 'OPERATING EXPENSE', 'EXPENSE', 'EXPENSES'), acc('900-A015', 'MARKETING', 'EXPENSE', 'EXPENSES')],
        acc_company_settings: settings,
        acc_forecast_pnl: FORECAST.map((r) => (r.month === '2026-11' && r.company_id === CO ? { ...r, ...month, lines: { ...(r.lines as object), '900-O001': { amtSen: 800_000 } } } : { ...r })),
        v_gl_entries: [...base.v_gl_entries!, ...direct('PV-21', '900-A015', 50_000), ...direct('PV-22', '900-S100', 30_000)],
      });
      return (await get(app, 'from=2026-11&to=2026-11')).current!.upcoming.payments.find((r) => r.key === '900-O001')?.totalSen;
    };
    const named = (account: string): Row[] => [{ company_id: CO, performance_opex_account: account }];
    expect(await stillToPay({}, named('900-O001'))).toBe(800_000 - 50_000);
    expect(await stillToPay({}, named('0'))).toBe(800_000);
    expect(await stillToPay({ auto_fill: true }, named('900-O001'))).toBe(800_000);
  });

  /* Step 5 (2026-11-24): the trade-finance plan. The facility drew 1,000.00 when the books began, 2,000.00 in
     September and 500.00 in November; October's repayment of 1,500.00 paid the oldest first, its interest
     10.00 on the loan-interest account. Alpha is the supplier the facility pays. */
  const tfTables = (): Record<string, Row[]> => {
    const base = extra();
    const fac = (je: string, date: string, src: string, lines: Array<[string, number, number]>): Row[] =>
      lines.map(([code, dr, cr]) => gl(je, date, code, dr, cr, { source_type: src, source_doc_no: je }));
    return {
      ...base,
      accounts: [
        ...ACCOUNTS,
        acc('310-0060', 'CASH AT BANK - SAMPLE BANK (TRADE FINANCE)', 'ASSET', 'CURRENT ASSETS', { acc_money: true }),
        acc('900-L004', 'LOAN INTEREST', 'EXPENSE', 'EXPENSES'),
      ].map((r) => ({ ...r })),
      acc_forecast_pnl: FORECAST.map((r) => (r.month === '2026-11' && r.company_id === CO ? { ...r, lines: { ...(r.lines as object), '900-L004': { amtSen: 5_000 } } } : { ...r })),
      v_gl_entries: [
        ...(base.v_gl_entries ?? []),
        ...fac('OB-TF', '2026-08-31', 'OPENING', [['460-0009', 0, 100_000]]),
        ...fac('JV-TF1', '2026-09-14', 'MANUAL', [['310-0060', 200_000, 0], ['460-0009', 0, 200_000]]),
        ...fac('PV-TF1', '2026-10-20', 'PV', [['460-0009', 150_000, 0], ['900-L004', 1_000, 0], ['310-0060', 0, 151_000]]),
        ...fac('JV-TF2', '2026-11-05', 'MANUAL', [['310-0060', 50_000, 0], ['460-0009', 0, 50_000]]),
      ],
      acc_tf_plans: [{ company_id: CO, account_code: '460-0009', tenor_days: null, rate_bp: null, suppliers: ['sup-a'], off: {} }],
    };
  };

  test('the trade-finance plan: the owed draws repaid two months after them with the repayments’ rate, the chosen supplier’s dues drawn and repaid; both forecasts carry it', async () => {
    const { app } = harness(undefined, [], tfTables());
    const res = await app.request('/accounting/reports/cash-flow-forecast/tf');
    expect(res.status, await res.clone().text()).toBe(200);
    const t = (await res.json()) as TfPayload;
    expect(t.facilities).toHaveLength(1);
    const f = t.facilities[0]!;
    expect(f).toMatchObject({
      code: '460-0009', lender: 'SAMPLE BANK', tenorSet: null, rateSet: null, tenorDays: 60, rateBp: 67, defaultRateBp: 67,
      interest: { code: '900-L004', name: 'LOAN INTEREST' }, owedNowSen: 200_000, suppliers: ['sup-a'], off: {},
      open: [{ date: '2026-09-14', sen: 150_000, due: null }, { date: '2026-11-05', sen: 50_000, due: null }],
    });
    /* Every supplier's dues, the chosen one's drawn: Alpha's planned bill and its NET 60 figure; Beta's
       bill and opening balance (no term: a month after), its figure and its part of December's bedding; Cedar's
       part of it, COD; Delta's two rent bills. */
    expect(f.dues).toEqual({
      'sup-a': { '2026-12': { billSen: 900_000, forecastSen: 0 }, '2027-01': { billSen: 0, forecastSen: 3_000_000 } },
      'sup-b': { '2026-11': { billSen: 350_000, forecastSen: 0 }, '2026-12': { billSen: 0, forecastSen: 1_000_000 }, '2027-01': { billSen: 0, forecastSen: 200_000 } },
      'sup-c': { '2026-12': { billSen: 0, forecastSen: 200_000 } },
      'sup-d': { '2026-11': { billSen: 200_000, forecastSen: 0 }, '2026-12': { billSen: 120_000, forecastSen: 0 } },
    });
    expect(f.schedule.slice(0, 5).map((m) => [m.ym, m.drawSen, m.repaySen, m.interestSen, m.owedSen])).toEqual([
      ['2026-11', 0, 150_000, 1_005, 50_000],
      ['2026-12', 900_000, 0, 0, 950_000],
      ['2027-01', 3_000_000, 50_000, 335, 3_900_000],
      ['2027-02', 0, 900_000, 6_030, 3_000_000],
      ['2027-03', 0, 3_000_000, 20_100, 0],
    ]);
    expect(t.suppliers.map((s) => s.name)).toEqual(['Alpha Trading', 'Beta Supplies', 'Cedar Works', 'Delta Property']);

    const b = await get(app, 'from=2026-09&to=2026-11');
    expect(b.tf).toEqual({
      facilities: [{ code: '460-0009', lender: 'SAMPLE BANK', tenorDays: 60, rateBp: 67, owedNowSen: 200_000, suppliers: ['Alpha Trading'] }],
      interestLeftOut: [{ code: '900-L004', name: 'LOAN INTEREST' }],
    });
    const nov = b.docs!.months[0]!.report;
    expect(nov.payments.filter((r) => ['460-0009', '900-L004'].includes(r.key)).map((r) => [r.key, r.totalSen])).toEqual([['460-0009', 150_000], ['900-L004', 1_005]]);
    expect(b.docs!.months.find((m) => m.month === '2026-12')!.report.receipts.find((r) => r.key === '460-0009:PLAN')).toMatchObject({ name: 'Drawdown — planned', totalSen: 900_000 });
    expect(b.docs!.months.map((m) => m.month)).toEqual(['2026-11', '2026-12', '2027-01', '2027-02', '2027-03']);
    /* The P&L forecast carries the same plan; its own November interest line steps aside. */
    const fpNov = b.months.find((m) => m.month === '2026-11')!.report;
    expect(fpNov.payments.filter((r) => r.key === '900-L004').map((r) => r.totalSen)).toEqual([1_005]);
    expect(fpNov.entries.find((e) => e.rowKey === '460-0009')).toMatchObject({ sourceType: 'FORECAST_TF', party: 'SAMPLE BANK', narration: 'drawn 2026-09-14, repaid 2 months after' });
    expect(b.months.find((m) => m.month === '2027-03')!.report.payments.find((r) => r.key === '460-0009')?.totalSen).toBe(3_000_000);
  });

  /* Owner 2026-12-21: a draw whose voucher has a due date typed is repaid on it, with the interest typed there. */
  test("a due date typed on the voucher a draw paid moves its repayment there, in the table, both forecasts and the Forecast Balance Sheet; a cancelled voucher's and another company's do not", async () => {
    const pv = (id: string, over: Row): Row => ({
      id, company_id: CO, pv_number: id.toUpperCase(), payee_name: 'Alpha Trading', credit_account_code: '310-0060', voucher_date: '2026-11-05',
      tf_due_date: '2026-12-29', tf_interest_sen: null, total_sen: 50_000, exchange_rate: 1, status: 'POSTED', ...over,
    });
    const plain = tfTables();
    const { app } = harness(undefined, [], {
      ...plain,
      payment_vouchers: [
        ...(plain.payment_vouchers ?? []),
        pv('pv-sep', { voucher_date: '2026-09-14', total_sen: 200_000, tf_due_date: '2027-01-15' }),
        pv('pv-nov', { voucher_date: '2026-11-06', tf_interest_sen: 480 }),
        pv('pv-void', { tf_due_date: '2027-02-10', status: 'CANCELLED' }),
        pv('pv-other', { company_id: 2, tf_due_date: '2027-03-10' }),
      ],
    });
    const f = ((await (await app.request('/accounting/reports/cash-flow-forecast/tf')).json()) as TfPayload).facilities[0]!;
    expect(f.owedNowSen).toBe(200_000);
    expect(f.open).toEqual([
      { date: '2026-09-14', sen: 150_000, due: { date: '2027-01-15', interestSen: null, pvNumber: 'PV-SEP' } },
      { date: '2026-11-05', sen: 50_000, due: { date: '2026-12-29', interestSen: 480, pvNumber: 'PV-NOV' } },
    ]);
    expect(f.schedule.slice(0, 5).map((m) => [m.ym, m.drawSen, m.repaySen, m.interestSen, m.owedSen])).toEqual([
      ['2026-11', 0, 0, 0, 200_000],
      ['2026-12', 900_000, 50_000, 480, 1_050_000],
      ['2027-01', 3_000_000, 150_000, 1_005, 3_900_000],
      ['2027-02', 0, 900_000, 6_030, 3_000_000],
      ['2027-03', 0, 3_000_000, 20_100, 0],
    ]);

    const b = await get(app, 'from=2026-09&to=2026-11');
    for (const months of [b.months, b.docs!.months]) {
      const paid = (ym: string) => months.find((m) => m.month === ym)!.report.entries.filter((e) => e.side === 'P' && ['460-0009', '900-L004'].includes(e.rowKey)).map((e) => [e.rowKey, e.sen, e.narration]);
      expect(paid('2026-11')).toEqual([]);
      expect(paid('2026-12')).toEqual([
        ['460-0009', 50_000, 'drawn 2026-11-05, due 2026-12-29 as typed on PV-NOV'],
        ['900-L004', 480, 'interest on it · drawn 2026-11-05, due 2026-12-29 as typed on PV-NOV'],
      ]);
    }

    /* From October's month-end the facility owes September's draw until January; December adds the planned 9,000.00. */
    const sheets = ((await (await app.request('/accounting/reports/balance-sheet-forecast')).json()) as BsForecastPayload).months.map((m) => m.report);
    expect(sheets.map((r) => r.liabilities.find((l) => l.code === '460-0009')?.amountSen)).toEqual([150_000, 1_050_000]);
    expect(sheets[1]!.totals.checkSen).toBe(sheets[0]!.totals.checkSen);
  });

  test("this month's dues: the bills it has entered and the rest of its forecast part, never both for the same purchase", async () => {
    const tables = tfTables();
    const plain = await (await harness(undefined, [], tables).app.request('/accounting/reports/cash-flow-forecast/tf')).json() as TfPayload;
    /* November's bedding at 4,000.00: half Cedar's (COD), half Beta's. Cedar has billed 500.00 of it this month, Beta 2,500.00, more than its part. */
    const nov = { ...tables, acc_forecast_pnl: tables.acc_forecast_pnl!.map((r) => (r.month === '2026-11' && r.company_id === CO ? { ...r, lines: { ...(r.lines as object), '601-0001': { amtSen: 400_000 } } } : r)) };
    const billed = { ...nov, v_gl_entries: [...nov.v_gl_entries!, ...bill('PI-8', '2026-11-20', '601-0001', '400-C001', 50_000), ...bill('PI-9', '2026-11-21', '601-0001', '400-B001', 250_000)].map((r) => ({ source_doc_no: r.je_no, ...r })) };
    const dues = async (t: Record<string, Row[]>) => ((await (await harness(undefined, [], t).app.request('/accounting/reports/cash-flow-forecast/tf')).json()) as TfPayload).facilities[0]!.dues;
    const due = (d: Awaited<ReturnType<typeof dues>>, id: string, ym: string) => d[id]?.[ym] ?? { billSen: 0, forecastSen: 0 };
    const [before, after] = [await dues(nov), await dues(billed)];
    expect(due(before, 'sup-c', '2026-11')).toEqual({ billSen: due(plain.facilities[0]!.dues, 'sup-c', '2026-11').billSen, forecastSen: 200_000 });
    expect(due(before, 'sup-b', '2026-12').forecastSen).toBe(1_000_000 + 200_000);
    expect(due(after, 'sup-c', '2026-11')).toEqual({ billSen: due(before, 'sup-c', '2026-11').billSen + 50_000, forecastSen: 150_000 });
    expect(due(after, 'sup-b', '2026-12')).toEqual({ billSen: 250_000, forecastSen: 1_000_000 });
  });

  /* Owner 2026-12-29 「根据我supplier 的term 来算trade finance， 而不是pi due date」: Alpha (NET 60) billed in October and November, both
     bills with a due date 30 days after them, as the system fills it on a bill opened from a goods receipt. */
  const dueDated = (over: Record<string, Row[]> = {}): Record<string, Row[]> => {
    const base = tfTables();
    return {
      ...base,
      accounts: [...base.accounts!, acc('400-0000', 'ACCOUNT PAYABLE', 'LIABILITY', 'CURRENT LIABILITIES')],
      v_gl_entries: [
        ...base.v_gl_entries!.filter((r) => r.je_no !== 'PI-3'),
        ...bill('PI-3', '2026-11-02', '601-0003', '400-A001', 900_000), ...bill('PI-10', '2026-10-12', '601-0001', '400-A001', 200_000),
      ].map((r) => ({ source_doc_no: r.je_no, ...r })),
      purchase_invoices: [
        ...base.purchase_invoices!.map((r) => (r.invoice_number === 'PI-3' ? { ...r, due_date: '2026-12-02' } : r)),
        { ...base.purchase_invoices![0]!, id: 'pi-10', invoice_number: 'PI-10', due_date: '2026-11-11' },
      ],
      ap_invoices: base.ap_invoices!.map((r) => (r.invoice_number === 'API-1' ? { ...r, due_date: '2027-02-05' } : r)),
      acc_bill_plans: [],
      ...over,
    };
  };
  const paidTo = (months: CashFlowForecastPayload['months'], party: string): Record<string, number> => Object.fromEntries(months.flatMap((m) => {
    const sen = m.report.entries.filter((e) => e.side === 'P' && e.party === party).reduce((n, e) => n + e.sen, 0);
    return sen === 0 ? [] : [[m.month, sen]];
  }));

  test("trade finance goes by the supplier's payment term, not by the due date on its bills; the Cash Flow pays the same bills in the month it draws for them", async () => {
    const { app } = harness(undefined, [], dueDated());
    const f = ((await (await app.request('/accounting/reports/cash-flow-forecast/tf')).json()) as TfPayload).facilities[0]!;
    /* October's bill falls due in December and November's in January, two months after each; with them, the rest of Alpha's November
       figure and its part of December's bedding. Delta's bill due in February is NET 30's December here. */
    expect(f.dues['sup-a']).toEqual({ '2026-12': { billSen: 200_000, forecastSen: 0 }, '2027-01': { billSen: 900_000, forecastSen: 2_100_000 }, '2027-02': { billSen: 0, forecastSen: 100_000 } });
    expect(f.dues['sup-d']).toEqual({ '2026-11': { billSen: 200_000, forecastSen: 0 }, '2026-12': { billSen: 120_000, forecastSen: 0 } });
    const drawn = { '2026-12': 200_000, '2027-01': 3_000_000, '2027-02': 100_000 };
    expect(Object.fromEntries(f.schedule.filter((m) => m.drawSen > 0).map((m) => [m.ym, m.drawSen]))).toEqual(drawn);

    const b = await get(app, 'from=2026-11&to=2026-11');
    expect(paidTo(b.months, 'Alpha Trading')).toEqual(drawn);
    expect(paidTo(b.docs!.months, 'Alpha Trading')).toEqual({ '2026-12': 200_000, '2027-01': 900_000 });
    expect(b.docs!.months.flatMap((m) => m.report.entries).find((e) => e.sourceDocNo === 'PI-3')).toMatchObject({ narration: '2 months after the bill' });
    expect(b.current!.upcoming.entries.filter((e) => e.party === 'Alpha Trading')).toEqual([]);
    /* Delta is not one of the facility's suppliers: the Cash Flow keeps to the due date on its bill. */
    expect(b.docs!.months.flatMap((m) => m.report.entries).find((e) => e.sourceDocNo === 'API-1')).toMatchObject({ narration: 'due 2027-02-05' });
    expect(paidTo(b.docs!.months, 'Delta Property')).toEqual({ '2026-11': 200_000, '2027-02': 120_000 });
  });

  test('without the supplier in the trade finance plan its bills are paid on their own due dates; the Forecast Balance Sheet follows the same rule', async () => {
    const plain = harness(undefined, [], dueDated({ acc_tf_plans: [] })).app;
    const b = await get(plain, 'from=2026-11&to=2026-11');
    expect(paidTo(b.docs!.months, 'Alpha Trading')).toEqual({ '2026-11': 200_000, '2026-12': 900_000 });
    expect(b.current!.upcoming.entries.filter((e) => e.party === 'Alpha Trading').map((e) => [e.sourceDocNo, e.sen, e.narration])).toEqual([['PI-10', 200_000, 'due 2026-11-11']]);
    const owedAtNov = async (app: Hono): Promise<number> => {
      const sheets = ((await (await app.request('/accounting/reports/balance-sheet-forecast')).json()) as BsForecastPayload).months;
      return sheets.find((m) => m.month === '2026-11')!.report.liabilities.find((l) => l.code === '400-0000')!.amountSen;
    };
    const paidOnDueDate = await owedAtNov(plain);
    clearCashFlowForecastCache();
    expect(await owedAtNov(harness(undefined, [], dueDated()).app) - paidOnDueDate).toBe(200_000);
  });

  test('saving the plan: the write key; a facility of the company only, its suppliers only; the tenor and rate within reason; unticked months kept for the chosen suppliers', async () => {
    const put = (app: Hono, facilities: unknown) => app.request('/accounting/reports/cash-flow-forecast/tf', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ facilities }) });
    expect((await put(harness(undefined, [], tfTables()).app, {})).status).toBe(403);
    const { app, sb } = harness(['scm.payment_voucher.post', 'scm.payment_voucher.write'], [], tfTables());
    const plan = { tenorDays: 90, rateBp: null, suppliers: ['sup-a', 'sup-b'], off: { '2027-01': ['sup-a', 'sup-x'], 'bad': ['sup-a'] } };
    for (const [facilities, message] of [
      [{ '460-0001': plan }, '460-0001: not a trade-finance account of this company.'],
      [{ '460-0009': { ...plan, suppliers: ['sup-a', 'sup-zz'] } }, '460-0009: supplier sup-zz is not one of this company\'s.'],
      [{ '460-0009': { ...plan, tenorDays: 0 } }, '460-0009: the tenor is a whole number of days, 1 to 400.'],
      [{ '460-0009': { ...plan, rateBp: 10_001 } }, '460-0009: the interest per draw is 0% to 100%.'],
    ] as const) {
      const r = await put(app, facilities);
      expect(r.status).toBe(400);
      expect(await r.json()).toMatchObject({ error: 'bad_plan', message });
    }
    const ok = await put(app, { '460-0009': plan });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect((sb.tables.acc_tf_plans as Row[]).map((r) => [r.company_id, r.account_code, r.tenor_days, r.rate_bp, r.suppliers, r.off, r.updated_by])).toEqual([
      [CO, '460-0009', 90, null, ['sup-a', 'sup-b'], { '2027-01': ['sup-a'] }, 'Chew'],
    ]);
  });

  /* Step 6 (2026-11-24): the Forecast Balance Sheet, from October's month-end sheet. */
  test('the Forecast Balance Sheet: from the last month-end, a month a sheet to the last Forecast P&L month, still balanced; the profit, the facility, the cash on their lines', async () => {
    const { app } = harness(undefined, [], tfTables());
    const res = await app.request('/accounting/reports/balance-sheet-forecast');
    expect(res.status, await res.clone().text()).toBe(200);
    const b = (await res.json()) as BsForecastPayload;
    expect(b.start).toBe('2026-10-31');
    expect(b.months.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    expect(b.accrual).toEqual({ code: '410-0010', name: 'ACCRUAL - SALARIES' });
    /* The books owed customers nothing at the start, so no order balance is counted as money to come. */
    expect(b.receipts).toMatchObject({ capSen: 0, countedSen: 0 });
    const [nov, dec] = b.months.map((m) => m.report);
    expect(nov!.asOf).toBe('2026-11-30');
    /* Double entry: the check stays where the start left it. */
    expect(dec!.totals.checkSen).toBe(nov!.totals.checkSen);
    /* December earns its sales less its purchases: 80,000.00 − 4,000.00. */
    expect(dec!.totals.earningsSen - nov!.totals.earningsSen).toBe(7_600_000);
    /* The facility owed 1,500.00 at the start, repaid in November; December's planned draw of 9,000.00. */
    expect(nov!.liabilities.find((l) => l.code === '460-0009')).toBeUndefined();
    expect(dec!.liabilities.find((l) => l.code === '460-0009')?.amountSen).toBe(900_000);
    expect(nov!.assets.find((l) => (l as { key?: string }).key === 'FC-CASH')).toMatchObject({ name: 'Forecast cash in / out (since the start)' });
  });
});

/* A figure typed on a department's page of the Forecast P&L (owner 2026-12-21: 「然后actual P&L 也要有department P&L」)
   is the company's money too: the Cash Flow forecast and the Forecast Balance Sheet read the same as if the company's
   lines had been typed at what the departments add up to. Made-up figures. */
describe('a figure typed for one department on the Forecast P&L', () => {
  const PLAN = { departments: ['exhibition', 'operation', 'logistics', 'ga'], selling: 'exhibition', folds: { showroom: 'ga' } };
  const with_ = (month: string, over: (lines: Record<string, unknown>) => Row) => ({
    acc_department_settings: [{ company_id: CO, plan: PLAN }],
    acc_forecast_pnl: FORECAST.map((r) => (r.company_id === CO && r.month === month ? { ...r, ...over(r.lines as Record<string, unknown>) } : { ...r })),
  });
  /* The rent was typed at 5,000.00 with no department of its own yet; G&A types 2,000.00 beside it. The sales are the
     Exhibition's, typed again there at 60,000.00 in place of the 80,000.00. */
  const cases: Array<[string, Record<string, Row[]>, Record<string, Row[]>]> = [
    ['an expense', with_('2026-11', () => ({ departments: { '900-R001': { ga: { amtSen: 200_000 } } } })), with_('2026-11', (l) => ({ lines: { ...l, '900-R001': { amtSen: 700_000 } } }))],
    ['the sales', with_('2026-12', () => ({ departments: { '500-0003': { exhibition: { amtSen: 6_000_000 } } } })), with_('2026-12', (l) => ({ lines: { ...l, '500-0003': { amtSen: 6_000_000 } } }))],
  ];
  const read = async (extra: Record<string, Row[]>) => {
    clearCashFlowForecastCache();
    clearAutoCache();
    const { app } = harness(undefined, [], extra);
    const bs = await app.request('/accounting/reports/balance-sheet-forecast');
    expect(bs.status, await bs.clone().text()).toBe(200);
    return { cash: (await get(app, 'from=2026-11&to=2026-12')).months, sheet: ((await bs.json()) as BsForecastPayload).months };
  };

  for (const [what, typed, asCompany] of cases) {
    test(`${what}: the money and the month-ends are the company's own, as if typed on All departments`, async () => {
      const got = await read(typed);
      expect(got).toEqual(await read(asCompany));
      expect(got).not.toEqual(await read({}));
    });
  }
});

/* The cost booked on a deposit (owner 2026-12-24: 「拿掉」) is accrued and released, never paid: a cost on the Forecast
   P&L, no money on either of the Cash Flow's forecasts, owed on its accrual on the Forecast Balance Sheet. Made-up figures. */
describe('the deposit cost on the Forecast P&L', () => {
  const COST: Record<string, number> = { '2026-11': 340_000, '2026-12': 170_000 };
  const read = async (typed: boolean) => {
    clearCashFlowForecastCache();
    clearAutoCache();
    const { app } = harness(undefined, [], {
      accounts: [
        ...ACCOUNTS.map((r) => ({ ...r })),
        acc('619-0000', 'COST OF PURCHASE BASED ON DEPOSIT (34%)', 'EXPENSE', 'COST OF GOODS SOLD'),
        acc('410-0080', 'ACCRUAL - COST OF GOOD SOLD', 'LIABILITY', 'CURRENT LIABILITIES'),
      ],
      acc_forecast_pnl: FORECAST.map((r) => (typed && r.company_id === CO ? { ...r, lines: { ...(r.lines as object), '619-0000': { amtSen: COST[String(r.month)] } } } : { ...r })),
    });
    const bs = await app.request('/accounting/reports/balance-sheet-forecast');
    expect(bs.status, await bs.clone().text()).toBe(200);
    return { cash: await get(app, 'from=2026-11&to=2026-12'), bs: (await bs.json()) as BsForecastPayload };
  };

  test('no payment on either forecast of the Cash Flow, and named among what moves no cash', async () => {
    const [with_, without] = [await read(true), await read(false)];
    expect(with_.cash.docs).not.toBeNull();
    expect(with_.cash.nonCash).toEqual([{ code: '619-0000', name: 'COST OF PURCHASE BASED ON DEPOSIT (34%)' }]);
    expect({ ...with_.cash, nonCash: [] }).toEqual({ ...without.cash, nonCash: [] });
  });

  test("the month-ends: the same assets, the cost owed on its accrual and off the profit, not on the depreciation's line; the check unmoved", async () => {
    const [with_, without] = [await read(true), await read(false)];
    expect(with_.bs.depositCostAccrual).toEqual({ code: '410-0080', name: 'ACCRUAL - COST OF GOOD SOLD' });
    expect(without.bs.depositCostAccrual).toBeNull();
    let owed = 0;
    expect(with_.bs.months.map((m) => m.month)).toEqual(Object.keys(COST));
    with_.bs.months.forEach(({ month, report }, i) => {
      const plain = without.bs.months[i]!.report;
      owed += COST[month]!;
      expect(report.assets).toEqual(plain.assets);
      expect(report.liabilities.find((l) => l.code === '410-0080')).toEqual({ code: '410-0080', name: 'ACCRUAL - COST OF GOOD SOLD', section: 'CURRENT LIABILITIES', amountSen: owed });
      expect(report.liabilities.filter((l) => l.code !== '410-0080')).toEqual(plain.liabilities);
      expect(report.totals.earningsSen).toBe(plain.totals.earningsSen - owed);
      expect(report.totals.checkSen).toBe(plain.totals.checkSen);
    });
  });
});
