/* The Forecast P&L's doors (owner 2026-09-21). Pinned: the accounts a line may
   name are the P&L's active leaves, sectioned as the statement sections them;
   the grid round-trips as jsonb rows, one per month; a whole-grid PUT removes
   the months it no longer carries; the first bad cell is named and nothing is
   kept; the figures endpoint applies the shared arithmetic per month; the
   blocks are the statement's own; the keys are the statements' read key and
   the vouchers' write key. Same fake-PostgREST harness as accountingReports. */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { billedBySupplier, forecastFiguresHandler, forecastGetHandler, forecastPutHandler, recentFrom, supplierPurchases } from '../src/scm/routes/accounting-forecast';
import { FORECAST_BLOCKS } from '../src/scm/shared/forecast-pnl';
import { REPORT_BLOCKS } from '../src/acc/report-layout';

const CO = 2;
const acc = (code: string, name: string, type: string, section: string | null, over: Row = {}): Row =>
  ({ company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, section, is_active: true, ...over });
const ACCOUNTS: Row[] = [
  acc('310-0010', 'BANK', 'ASSET', 'CURRENT ASSETS'),                                   // a balance-sheet account: not a forecast line
  acc('500-0000', 'SALES', 'INCOME', 'SALES'),                                          // a header: not a line
  acc('500-0003', 'SALES OF SOFA', 'INCOME', 'SALES', { parent_code: '500-0000' }),
  acc('500-0001', 'SALES OF BEDDING', 'INCOME', 'SALES', { parent_code: '500-0000' }),
  acc('520-0000', 'DISCOUNT ALLOWED', 'INCOME', 'SALES ADJUSTMENTS'),
  acc('601-0003', 'PURCHASE OF SOFA', 'EXPENSE', 'COST OF GOODS SOLD'),
  acc('615-0000', 'CARRIAGE INWARDS', 'EXPENSE', null),                                 // unsectioned: the default shelf for a 6xx expense
  acc('590-0000', 'RENT RECEIVED', 'INCOME', 'OTHER INCOMES'),
  acc('900-T003', 'TRANSPORT', 'EXPENSE', 'EXPENSES'),
  acc('900-X999', 'RETIRED', 'EXPENSE', 'EXPENSES', { is_active: false }),              // inactive: not a line
  acc('950-0000', 'TAXATION', 'EXPENSE', 'TAXATION'),
];

function harness(perms: string[] = ['scm.payment_voucher.post', 'scm.payment_voucher.write'], rows: Row[] = [], bindings: Row[] = [], extra: Record<string, Row[]> = {}) {
  const sb = fakeSb({
    accounts: ACCOUNTS.map((r) => ({ ...r })), acc_forecast_pnl: rows.map((r) => ({ ...r })), acc_report_layouts: [], acc_item_group_accounts: bindings.map((r) => ({ ...r })),
    ...Object.fromEntries(Object.entries(extra).map(([t, rs]) => [t, rs.map((r) => ({ ...r }))])),
  });
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Chew', permissions_set: new Set(perms) } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: '2990', name: '2990 Home' }] as never);
    await next();
  });
  app.get('/accounting/forecast', forecastGetHandler as never);
  app.put('/accounting/forecast', forecastPutHandler as never);
  app.get('/accounting/forecast/figures', forecastFiguresHandler as never);
  return { app, sb };
}
/* The company's one showroom, read through env.DB: project 10. */
const SHOWROOM = { id: 10, companyid: CO, venue: 'Store East', startdate: '2026-06-01', enddate: null, live: 1 };
const PROJECTS = { DB: { prepare: (sql: string) => ({ bind: () => ({ all: async () => ({ results: sql.includes('p.company_id = ?') ? [SHOWROOM] : [] }) }) }) } };
const put = (app: Hono, body: unknown) =>
  app.request('/accounting/forecast', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, PROJECTS);

/* October 2026 is the month running, so no month these tests type is gone by (those are forecastPast.test.ts). */
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-10-05T04:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

const OCT = { '500-0003': { amtSen: 8_000_000 }, '500-0001': { amtSen: 2_000_000 }, '601-0003': { bp: 5500 }, '615-0000': { amtSen: 100_000 }, '900-T003': { bp: 120 }, '950-0000': { bp: 300 } };
const NOV = { '500-0003': { amtSen: 9_000_000 }, '601-0003': { bp: 5500 } };

describe('the blocks are the statement\'s own', () => {
  test('FORECAST_BLOCKS names the P&L\'s blocks and sections exactly — one home, two copies, one referee', () => {
    expect(FORECAST_BLOCKS.map((b) => ({ key: b.key, sections: [...b.sections] }))).toEqual(REPORT_BLOCKS.pnl.map((b) => ({ key: b.key, sections: [...b.sections] })));
  });
});

describe('GET /accounting/forecast', () => {
  test('hands back the P&L\'s active leaf accounts, sectioned, and an empty grid with the chart\'s own layout', async () => {
    const { app } = harness();
    const res = await app.request('/accounting/forecast');
    expect(res.status).toBe(200);
    const b = await res.json() as { months: Record<string, unknown>; accounts: Array<{ code: string; section: string; name: string }>; layout: { stored: boolean; blocks: Record<string, unknown[]> } };
    expect(b.months).toEqual({});
    expect(b.accounts.map((a) => [a.code, a.section])).toEqual([
      ['500-0001', 'SALES'], ['500-0003', 'SALES'], ['520-0000', 'SALES ADJUSTMENTS'], ['590-0000', 'OTHER INCOMES'],
      ['601-0003', 'COST OF GOODS SOLD'], ['615-0000', 'COST OF GOODS SOLD'], ['900-T003', 'EXPENSES'], ['950-0000', 'TAXATION'],
    ]);
    expect(b.layout.stored).toBe(false);
    expect(Object.keys(b.layout.blocks).sort()).toEqual(['costOfSales', 'expenses', 'otherIncome', 'taxation', 'tradingIncome']);
  });

  test('says as of when the layout it gives is: when the saved one was saved, now for the chart\'s own', async () => {
    const layoutOf = async (extra: Record<string, Row[]>) => ((await (await harness(undefined, [], [], extra).app.request('/accounting/forecast')).json()) as { layout: { stored: boolean; asOf: string } }).layout;
    expect(await layoutOf({})).toMatchObject({ stored: false, asOf: '2026-10-05T04:00:00.000Z' });
    const tree = { version: 1, blocks: { tradingIncome: [], costOfSales: [], otherIncome: [], taxation: [], expenses: [{ kind: 'account', code: '900-T003' }] } };
    expect(await layoutOf({ acc_report_layouts: [{ report: 'pnl', tree, updated_at: '2026-09-14T10:00:00Z', updated_by: 'Finance' }] })).toMatchObject({ stored: true, asOf: '2026-09-14T10:00:00Z' });
  });

  test('reading needs the statements\' key', async () => {
    const { app } = harness(['scm.payment_voucher.write']);
    expect((await app.request('/accounting/forecast')).status).toBe(403);
  });
});

describe('PUT /accounting/forecast', () => {
  test('stores one row per month, reads back the same cells, and a later PUT without a month removes it', async () => {
    const { app, sb } = harness();
    const saved = await put(app, { months: { '2026-11': NOV, '2026-10': OCT } });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toEqual({ ok: true, months: { '2026-10': OCT, '2026-11': NOV }, suppliers: {}, drivers: {}, autoFill: { '2026-10': true, '2026-11': true }, departments: {}, removed: [] });
    const rows = sb.tables.acc_forecast_pnl as Row[];
    expect(rows.map((r) => [r.company_id, r.month, r.updated_by])).toEqual([[CO, '2026-10', 'Chew'], [CO, '2026-11', 'Chew']]);
    expect(rows[0]!.lines).toEqual(OCT);

    const read = await (await app.request('/accounting/forecast')).json() as { months: Record<string, unknown> };
    expect(read.months).toEqual({ '2026-10': OCT, '2026-11': NOV });

    /* November edited, October gone. */
    const again = await put(app, { months: { '2026-11': { ...NOV, '900-T003': { amtSen: 150_000 } } } });
    expect(await again.json()).toMatchObject({ ok: true, removed: ['2026-10'] });
    expect((sb.tables.acc_forecast_pnl as Row[]).map((r) => r.month)).toEqual(['2026-11']);
    expect((sb.tables.acc_forecast_pnl as Row[])[0]!.lines).toEqual({ ...NOV, '900-T003': { amtSen: 150_000 } });
    /* An added month with nothing keyed yet is still a month. */
    const empty = await put(app, { months: { '2026-11': NOV, '2026-12': {} } });
    expect(empty.status).toBe(200);
    expect((sb.tables.acc_forecast_pnl as Row[]).map((r) => r.month)).toEqual(['2026-11', '2026-12']);
  });

  test('refuses the first bad cell by name and keeps nothing: a header, a balance-sheet account, an inactive account, a percent on a sales line, both keyed, a fraction', async () => {
    const { app, sb } = harness();
    const cases: Array<[unknown, string]> = [
      [{ '2026-10': { ...OCT, '500-0000': { amtSen: 1 } } }, '2026-10 500-0000'],
      [{ '2026-10': { ...OCT, '310-0010': { amtSen: 1 } } }, '2026-10 310-0010'],
      [{ '2026-10': { ...OCT, '900-X999': { bp: 1 } } }, '2026-10 900-X999'],
      [{ '2026-10': { ...OCT, '500-0001': { bp: 1000 } } }, '2026-10 500-0001 percent'],
      [{ '2026-10': { ...OCT, '601-0003': { bp: 1, amtSen: 1 } } }, '2026-10 601-0003'],
      [{ '2026-10': { ...OCT, '900-T003': { amtSen: 1.5 } } }, '2026-10 900-T003 amount'],
      [{ 'Oct-2026': OCT }, 'Oct-2026'],
    ];
    for (const [months, cell] of cases) {
      const res = await put(app, { months });
      expect(res.status, JSON.stringify(months)).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'bad_cell', cell });
    }
    expect(sb.tables.acc_forecast_pnl).toEqual([]);
    expect((await put(app, { months: [] })).status).toBe(400);
  });

  test('writing needs the vouchers\' write key', async () => {
    const { app } = harness(['scm.payment_voucher.post']);
    expect((await put(app, { months: { '2026-10': OCT } })).status).toBe(403);
  });
});

/* Owner 2026-12-18 (「我希望他是自动算的」): each month keeps its typed drivers and its switch. A row from before
   the switch reads off, so a month typed by hand keeps exactly what was typed; a new month is switched on. */
describe('the worked-out forecast: drivers and the per-month switch', () => {
  const OLD_ROW: Row = { company_id: CO, month: '2026-12', lines: NOV, suppliers: {} };
  const OTHER_CO: Row = { company_id: 99, month: '2026-12', lines: {}, suppliers: {}, drivers: { depositBp: 9999 }, auto_fill: true };

  test('a row from before reads switched off; GET hands back the drivers, the switches and why nothing was worked out here', async () => {
    const { app } = harness(undefined, [OLD_ROW, OTHER_CO]);
    const b = await (await app.request('/accounting/forecast')).json() as { drivers: unknown; autoFill: unknown; auto: { ok: boolean } };
    expect(b.drivers).toEqual({});
    expect(b.autoFill).toEqual({ '2026-12': false });
    expect(b.auto.ok).toBe(false);
  });

  test('stores the typed drivers and the switches; a PUT without them keeps each kept month\'s, a new month is on', async () => {
    const { app, sb } = harness(undefined, [OLD_ROW]);
    const saved = await put(app, {
      months: { '2026-12': NOV, '2027-01': {} },
      drivers: { '2027-01': { newOrdersSen: 50_000_000, depositBp: 4500, undatedBp: null } },
      autoFill: { '2027-01': true },
    });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toMatchObject({ drivers: { '2027-01': { newOrdersSen: 50_000_000, depositBp: 4500, undatedBp: null } }, autoFill: { '2026-12': false, '2027-01': true } });
    const rows = () => (sb.tables.acc_forecast_pnl as Row[]).filter((r) => r.company_id === CO);
    expect(rows().map((r) => [r.month, r.drivers, r.auto_fill])).toEqual([['2026-12', {}, false], ['2027-01', { newOrdersSen: 50_000_000, depositBp: 4500 }, true]]);

    const again = await put(app, { months: { '2026-12': NOV, '2027-01': {}, '2027-02': {} } });
    expect(again.status).toBe(200);
    expect(rows().map((r) => [r.month, r.drivers, r.auto_fill])).toEqual([
      ['2026-12', {}, false], ['2027-01', { newOrdersSen: 50_000_000, depositBp: 4500 }, true], ['2027-02', {}, true],
    ]);

    const off = await put(app, { months: { '2026-12': NOV, '2027-01': {} }, drivers: {}, autoFill: { '2026-12': true, '2027-01': false } });
    expect(off.status).toBe(200);
    expect(rows().map((r) => [r.month, r.drivers, r.auto_fill])).toEqual([['2026-12', {}, true], ['2027-01', {}, false]]);
  });

  test('refuses a bad driver or switch by name and keeps nothing', async () => {
    const { app, sb } = harness();
    const months = { '2027-01': {} };
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ drivers: { '2027-02': { depositBp: 10 } } }, '2027-02'],
      [{ drivers: { '2027-01': { rate: 10 } } }, '2027-01 rate'],
      [{ drivers: { '2027-01': { newOrdersSen: -1 } } }, '2027-01 New orders'],
      [{ drivers: { '2027-01': { newOrdersSen: 1.5 } } }, '2027-01 New orders'],
      [{ drivers: { '2027-01': { depositBp: 10001 } } }, '2027-01 Deposit %'],
      [{ drivers: { '2027-01': { undatedBp: '5' } } }, '2027-01 No delivery date %'],
      [{ drivers: [] }, 'drivers'],
      [{ autoFill: { '2027-01': 'yes' } }, '2027-01'],
      [{ autoFill: { '2027-03': true } }, '2027-03'],
    ];
    for (const [extra, cell] of cases) {
      const res = await put(app, { months, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'bad_cell', cell });
    }
    expect(sb.tables.acc_forecast_pnl).toEqual([]);
  });
});

/* The item-group bindings give a purchase account its basis (owner 2026-09-29:
   purchase of bedding 应该是根据回他的 sales 的 amount 算，而不是 total sales). */
describe("a purchase account's basis comes from the item-group bindings", () => {
  const BINDINGS: Row[] = [
    { company_id: CO, group_code: 'SOFA', sales_account: '500-0003', purchase_account: '601-0003' },
    { company_id: CO, group_code: 'MATTRESS', sales_account: '500-0001', purchase_account: '601-0001' },   // 601-0001 is not a forecast line here — nothing to stamp
    { company_id: CO, group_code: 'SERVICE', sales_account: '503-0000', purchase_account: '615-0000' },    // 503-0000 is not on the chart — left out, 615 stays on the whole sales
    { company_id: 99, group_code: 'SOFA', sales_account: '500-0001', purchase_account: '601-0003' },       // another company's binding never reaches this one
  ];

  test('GET stamps basis on the bound purchase accounts and nothing else; the figures take a purchase % of its own sales', async () => {
    const { app } = harness(undefined, [{ company_id: CO, month: '2026-10', lines: OCT }], BINDINGS);
    const b = await (await app.request('/accounting/forecast')).json() as { accounts: Array<{ code: string; basis?: string[] }> };
    const basis = Object.fromEntries(b.accounts.map((a) => [a.code, a.basis ?? null]));
    expect(basis['601-0003']).toEqual(['500-0003']);
    expect(basis['615-0000']).toBeNull();
    expect(basis['500-0003']).toBeNull();
    expect(basis['900-T003']).toBeNull();
    const fig = await (await app.request('/accounting/forecast/figures?from=2026-10&to=2026-10')).json() as { months: Array<{ salesSen: number; lines: Array<{ code: string; amountSen: number; basisSen: number }>; totals: { costOfSalesSen: number } }> };
    const oct = fig.months[0]!;
    expect(oct.salesSen).toBe(10_000_000);
    /* 55% of the sofa sales (80,000) = 44,000 — not 55,000 of the whole. */
    expect(oct.lines.find((l) => l.code === '601-0003')).toMatchObject({ amountSen: 4_400_000, basisSen: 8_000_000 });
    expect(oct.lines.find((l) => l.code === '615-0000')).toMatchObject({ amountSen: 100_000, basisSen: 10_000_000 });
    expect(oct.totals.costOfSalesSen).toBe(4_500_000);
  });
});

describe('GET /accounting/forecast/figures', () => {
  test('applies the shared arithmetic month by month inside the range — sales as keyed, percents of the forecast sales, the P&L\'s totals', async () => {
    const { app } = harness(undefined, [
      { company_id: CO, month: '2026-10', lines: OCT },
      { company_id: CO, month: '2026-11', lines: NOV },
      { company_id: CO, month: '2026-12', lines: {} },
      { company_id: 1, month: '2026-10', lines: { '500-0003': { amtSen: 1 } } },   // another company's: never read
    ]);
    const res = await app.request('/accounting/forecast/figures?from=2026-10&to=2026-11');
    expect(res.status).toBe(200);
    const b = await res.json() as { months: Array<{ month: string; salesSen: number; lines: Array<{ code: string; amountSen: number; bp: number | null }>; totals: Record<string, number> }> };
    expect(b.months.map((m) => m.month)).toEqual(['2026-10', '2026-11']);
    const oct = b.months[0]!;
    expect(oct.salesSen).toBe(10_000_000);
    expect(oct.lines.map((l) => [l.code, l.amountSen, l.bp])).toEqual([
      ['500-0001', 2_000_000, 2000], ['500-0003', 8_000_000, 8000], ['601-0003', 5_500_000, 5500], ['615-0000', 100_000, 100], ['900-T003', 120_000, 120], ['950-0000', 300_000, 300],
    ]);
    expect(oct.totals).toEqual({
      tradingIncomeSen: 10_000_000, costOfSalesSen: 5_600_000, grossProfitSen: 4_400_000, otherIncomeSen: 0,
      expensesSen: 120_000, profitBeforeTaxSen: 4_280_000, taxationSen: 300_000, netProfitSen: 3_980_000,
    });
    expect(b.months[1]!.totals.grossProfitSen).toBe(4_050_000);
    /* An empty month inside the range is a month of zeros; a bad range is a 400. */
    const dec = await (await app.request('/accounting/forecast/figures?from=2026-12&to=2026-12')).json() as { months: Array<{ salesSen: number; lines: unknown[] }> };
    expect(dec.months).toEqual([{ month: '2026-12', salesSen: 0, lines: [], totals: { tradingIncomeSen: 0, costOfSalesSen: 0, grossProfitSen: 0, otherIncomeSen: 0, expensesSen: 0, profitBeforeTaxSen: 0, taxationSen: 0, netProfitSen: 0 } }]);
    expect((await app.request('/accounting/forecast/figures?from=2026-11&to=2026-10')).status).toBe(400);
    expect((await app.request('/accounting/forecast/figures?from=2026-1&to=2026-10')).status).toBe(400);
  });
});

/* Step 1 of the Hookka forecast port (2026-11-24): a purchase account's month
   split by supplier. Pinned: which lines are purchase accounts; the supplier
   figures round-trip beside the lines; only the active company's suppliers
   (or Other) are taken; a page that sends no suppliers keeps the stored ones;
   the figures door reads a split line as the sum of its suppliers; each
   supplier comes with the purchase accounts its bills landed on lately, and
   (owner 2026-12-21, 「要，自动填」) what was bought from it over the 3 whole
   months before this one, by which the line is shared out to them.
   Made-up suppliers and figures. */
describe('a purchase account split by supplier', () => {
  const SUPPLIERS: Row[] = [
    { id: 'sup-a', company_id: CO, code: '400-A001', name: 'Alpha Trading', status: 'ACTIVE' },
    { id: 'sup-b', company_id: CO, code: '400-B001', name: 'beta Supplies', status: 'ACTIVE' },
    { id: 'sup-c', company_id: CO, code: '400-C001', name: 'Gamma Works', status: 'INACTIVE' },
    { id: 'sup-x', company_id: 1, code: '400-X001', name: 'Another Company Supplier', status: 'ACTIVE' },
  ];
  const gl = (je: string, date: string, source: string, code: string, dr: number, cr: number, over: Row = {}): Row => ({
    company_id: CO, line_id: `${je}:${code}`, je_no: je, entry_date: date, source_type: source, account_code: code, debit_sen: dr, credit_sen: cr,
    party_type: null, party_code: null, posted: true, reversed: false, reversed_by_je: null, ...over,
  });
  const bill = (je: string, date: string, source: string, code: string, supplier: string, sen: number, over: Row = {}): Row[] => [
    gl(je, date, source, code, sen, 0, over),
    gl(je, date, source, '400-0000', 0, sen, { party_type: 'SUPPLIER', party_code: supplier, ...over }),
  ];
  const LEDGER: Row[] = [
    ...bill('PI-1', '2026-10-05', 'PI', '601-0003', '400-A001', 500_000),                         // Alpha billed sofa purchases lately
    ...bill('API-1', '2026-08-01', 'API', '601-0003', '400-B001', 80_000),                        // beta too, on an AP invoice, the window's first day
    ...bill('PI-2', '2026-11-02', 'PI', '615-0000', '400-B001', 20_000),                          // carriage is not a purchase account
    ...bill('PI-3', '2026-11-03', 'PI', '601-0003', '400-C001', 300_000, { reversed: true }),    // a reversed bill counts nowhere
    ...bill('PI-0', '2026-07-31', 'PI', '601-0003', '400-C001', 100_000),                         // before the window
    ...bill('PI-9', '2026-10-05', 'PI', '601-0003', '400-X001', 100_000, { company_id: 1 }),      // another company's bill
    ...bill('PI-10', '2026-11-05', 'PI', '601-0003', '400-A001', 9_000_000),                      // this month's, not a whole month yet: a supplier of the line, no weight in its parts
    ...bill('PI-11', '2026-10-20', 'PI', '601-0003', '400-C001', 40_000),                         // an inactive supplier's: nothing more is forecast to be bought from it
  ];
  const world = (rows: Row[] = []) => harness(undefined, rows, [], { suppliers: SUPPLIERS, v_gl_entries: LEDGER });

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-11-24T04:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  test('GET marks the purchase accounts and lists the company\'s own suppliers, each with the purchase accounts its bills landed on lately', async () => {
    const { app } = world();
    const b = await (await app.request('/accounting/forecast')).json() as {
      suppliers: Record<string, unknown>;
      accounts: Array<{ code: string; purchase?: boolean }>;
      supplierList: Array<{ id: string; code: string; name: string; active: boolean; recent: string[] }>;
      purchases: unknown;
    };
    expect(b.accounts.filter((a) => a.purchase).map((a) => a.code)).toEqual(['601-0003']);
    expect(b.suppliers).toEqual({});
    expect(b.supplierList).toEqual([
      { id: 'sup-a', code: '400-A001', name: 'Alpha Trading', active: true, recent: ['601-0003'] },
      { id: 'sup-b', code: '400-B001', name: 'beta Supplies', active: true, recent: ['601-0003'] },
      { id: 'sup-c', code: '400-C001', name: 'Gamma Works', active: false, recent: ['601-0003'] },
    ]);
    expect(b.purchases).toEqual({ months: ['2026-08', '2026-09', '2026-10'], lines: { '601-0003': { 'sup-a': { '2026-10': 500_000 }, 'sup-b': { '2026-08': 80_000 } } } });
  });

  test('the window starts on the first day of the month three months back; a bill nets per supplier, account and month', () => {
    expect(recentFrom('2026-11-24')).toBe('2026-08-01');
    expect(recentFrom('2026-02-10')).toBe('2025-11-01');
    expect(recentFrom('2026-03-01')).toBe('2025-12-01');
    const day = { entry_date: '2026-10-05', party_type: null, party_code: null, posted: true };
    const by = (code: string) => ({ party_type: 'SUPPLIER', party_code: code });
    const rows = [
      { ...day, je_no: 'J1', account_code: '601-0003', debit_sen: 100, credit_sen: 0 },
      { ...day, je_no: 'J1', account_code: '400-0000', debit_sen: 0, credit_sen: 100, ...by('S1') },
      { ...day, je_no: 'J2', account_code: '601-0001', debit_sen: 0, credit_sen: 40 },     // a bill that nets to a credit is not a purchase
      { ...day, je_no: 'J2', account_code: '400-0000', debit_sen: 40, credit_sen: 0, ...by('S1') },
      { ...day, je_no: 'J3', account_code: '601-0001', debit_sen: 70, credit_sen: 0 },     // no supplier on the journal: nobody's
      { ...day, je_no: 'J4', account_code: '601-0001', debit_sen: 90, credit_sen: 0, posted: false },    // a draft is not in the books
      { ...day, je_no: 'J4', account_code: '400-0000', debit_sen: 0, credit_sen: 90, ...by('S2'), posted: false },
      { ...day, je_no: 'J5', entry_date: '2026-09-30', account_code: '601-0003', debit_sen: 0, credit_sen: 30 },    // a credit note in another month
      { ...day, je_no: 'J5', entry_date: '2026-09-30', account_code: '400-0000', debit_sen: 30, credit_sen: 0, ...by('S1') },
    ];
    const codes = new Set(['601-0003', '601-0001']);
    expect([...billedBySupplier(rows, codes)].map(([s, on]) => [s, [...on]])).toEqual([['S1', [['601-0003', { '2026-10': 100, '2026-09': -30 }]]]]);

    const master = [{ id: 'one', code: 'S1', name: 'One', status: 'ACTIVE', payment_terms: null }];
    const accounts = [{ code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true }];
    expect(supplierPurchases(master, rows, accounts, ['2026-09', '2026-10'])).toEqual({ months: ['2026-09', '2026-10'], lines: { '601-0003': { one: { '2026-10': 100, '2026-09': -30 } } } });
    /* Over September alone it gave back more than it sold: no part. */
    expect(supplierPurchases(master, rows, accounts, ['2026-09']).lines).toEqual({});
    expect(supplierPurchases([{ ...master[0]!, status: 'INACTIVE' }], rows, accounts, ['2026-09', '2026-10']).lines).toEqual({});
  });

  test('PUT stores the supplier figures beside the lines; GET and the figures read them back; the split line is the sum of its suppliers', async () => {
    const { app, sb } = world();
    const SUP = { '2026-10': { '601-0003': { 'sup-a': { amtSen: 3_000_000 }, 'sup-c': { bp: 1000 }, other: { amtSen: 200_000 } } } };
    const saved = await put(app, { months: { '2026-10': OCT, '2026-11': NOV }, suppliers: SUP });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toMatchObject({ ok: true, suppliers: SUP });
    const rows = sb.tables.acc_forecast_pnl as Row[];
    expect(rows.map((r) => [r.month, r.suppliers])).toEqual([['2026-10', SUP['2026-10']], ['2026-11', {}]]);
    /* The account's own 55% stays stored, superseded while its suppliers carry figures. */
    expect((rows[0]!.lines as Record<string, unknown>)['601-0003']).toEqual({ bp: 5500 });

    const read = await (await app.request('/accounting/forecast')).json() as { months: Record<string, unknown>; suppliers: Record<string, unknown> };
    expect(read.suppliers).toEqual(SUP);
    expect(read.months).toEqual({ '2026-10': OCT, '2026-11': NOV });

    const fig = await (await app.request('/accounting/forecast/figures?from=2026-10&to=2026-11')).json() as { months: Array<{ month: string; lines: Array<{ code: string; amountSen: number; keyed: string; bySupplier: Array<{ supplierId: string; amountSen: number; keyed: string }> }>; totals: { costOfSalesSen: number; grossProfitSen: number } }> };
    const oct = fig.months[0]!;
    /* Sales 100,000.00, the account's own 55% 55,000.00: Alpha typed 30,000.00, Gamma 10% = 10,000.00, Other 2,000.00; beta, not typed, keeps its part,
       80,000 of the 580,000 bought of both over the 3 months: 7,586.21. */
    expect(oct.lines.find((l) => l.code === '601-0003')).toMatchObject({ amountSen: 4_958_621, keyed: 'suppliers' });
    expect(oct.lines.find((l) => l.code === '601-0003')!.bySupplier.map((x) => [x.supplierId, x.amountSen, x.keyed])).toEqual([
      ['sup-a', 3_000_000, 'amount'], ['sup-b', 758_621, 'share'], ['sup-c', 1_000_000, 'percent'], ['other', 200_000, 'amount'],
    ]);
    expect(oct.totals.costOfSalesSen).toBe(4_958_621 + 100_000);
    expect(oct.totals.grossProfitSen).toBe(10_000_000 - 5_058_621);
    /* November has nothing typed for a supplier: its own 55% stands, shared out to the two of them. */
    const nov = fig.months[1]!.lines.find((l) => l.code === '601-0003')!;
    expect(nov).toMatchObject({ amountSen: 4_950_000, keyed: 'percent' });
    expect(nov.bySupplier.map((x) => [x.supplierId, x.amountSen, x.keyed])).toEqual([['sup-a', 4_267_241, 'share'], ['sup-b', 682_759, 'share']]);
  });

  test('PUT refuses by name a supplier of another company, an unknown one, a line that is not a purchase account, a month off the grid — and keeps nothing', async () => {
    const { app, sb } = world([{ company_id: CO, month: '2026-10', lines: OCT, suppliers: { '601-0003': { 'sup-a': { amtSen: 1 } } } }]);
    const cases: Array<[unknown, string]> = [
      [{ '2026-10': { '601-0003': { 'sup-x': { amtSen: 1 } } } }, '2026-10 601-0003 sup-x'],
      [{ '2026-10': { '601-0003': { 'sup-gone': { amtSen: 1 } } } }, '2026-10 601-0003 sup-gone'],
      [{ '2026-10': { '615-0000': { 'sup-a': { amtSen: 1 } } } }, '2026-10 615-0000'],
      [{ '2026-12': { '601-0003': { 'sup-a': { amtSen: 1 } } } }, '2026-12'],
      [{ '2026-10': { '601-0003': { 'sup-a': { amtSen: 1.5 } } } }, '2026-10 601-0003 sup-a amount'],
    ];
    for (const [suppliers, cell] of cases) {
      const res = await put(app, { months: { '2026-10': OCT }, suppliers });
      expect(res.status, JSON.stringify(suppliers)).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'bad_cell', cell });
    }
    expect((sb.tables.acc_forecast_pnl as Row[])[0]!.suppliers).toEqual({ '601-0003': { 'sup-a': { amtSen: 1 } } });
  });

  test('a page that sends no suppliers keeps each kept month\'s supplier figures; sending them empty clears them', async () => {
    const stored = { '601-0003': { 'sup-a': { amtSen: 3_000_000 } } };
    const { app, sb } = world([
      { company_id: CO, month: '2026-10', lines: OCT, suppliers: stored },
      { company_id: CO, month: '2026-11', lines: NOV, suppliers: { '601-0003': { 'sup-b': { amtSen: 5 } } } },
    ]);
    const res = await put(app, { months: { '2026-10': { ...OCT, '900-T003': { bp: 200 } } } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ suppliers: { '2026-10': stored }, removed: ['2026-11'] });
    const rows = sb.tables.acc_forecast_pnl as Row[];
    expect(rows.map((r) => [r.month, r.suppliers])).toEqual([['2026-10', stored]]);
    expect((rows[0]!.lines as Record<string, unknown>)['900-T003']).toEqual({ bp: 200 });
    await put(app, { months: { '2026-10': OCT }, suppliers: {} });
    expect((sb.tables.acc_forecast_pnl as Row[])[0]!.suppliers).toEqual({});
  });
});

/* Owner 2026-12-21 (「然后actual P&L 也要有department P&L」): a figure typed on a department's page is stored beside the
   month's lines. How it counts is forecastActualDepartments.test.ts, over the Department P&L's books departmentPnl.test.ts. */
describe('a figure typed for one department', () => {
  const SETTINGS = { acc_department_settings: [{ company_id: CO, plan: { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom' } } }], acc_logistics_settings: [] };
  const CELLS = { '900-T003': { ga: { bp: 50 }, showroom: { amtSen: 70_000 } }, '500-0003': { showroom: { amtSen: 1 } } };
  const row = (month: string, over: Row = {}): Row => ({ company_id: CO, month, lines: OCT, suppliers: {}, ...over });
  const rowsOf = (sb: { tables: Record<string, Row[]> }) => sb.tables.acc_forecast_pnl!.filter((r) => r.company_id === CO).map((r) => [r.month, r.departments ?? null]);

  test('stored by month, account and department, read back, another company\'s never; a row from before has none', async () => {
    const { app, sb } = harness(undefined, [row('2026-10'), row('2026-10', { company_id: 1, departments: { '900-T003': { ga: { amtSen: 9 } } } })], [], SETTINGS);
    const read = async () => (await (await app.request('/accounting/forecast')).json() as { departments: unknown }).departments;
    expect(await read()).toEqual({});
    const saved = await put(app, { months: { '2026-10': OCT, '2026-11': NOV }, departments: { '2026-10': CELLS, '2026-11': { '900-T003': {} } } });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toMatchObject({ months: { '2026-10': OCT, '2026-11': NOV }, departments: { '2026-10': CELLS } });
    expect(rowsOf(sb)).toEqual([['2026-10', CELLS], ['2026-11', {}]]);
    expect(await read()).toEqual({ '2026-10': CELLS });
  });

  test("a page that sends none keeps each kept month's; sending them empty clears them", async () => {
    const { app, sb } = harness(undefined, [row('2026-10', { departments: CELLS }), row('2026-11', { departments: CELLS })], [], SETTINGS);
    expect(await (await put(app, { months: { '2026-10': NOV } })).json()).toMatchObject({ departments: { '2026-10': CELLS }, removed: ['2026-11'] });
    expect(rowsOf(sb)).toEqual([['2026-10', CELLS]]);
    expect(await (await put(app, { months: { '2026-10': NOV }, departments: {} })).json()).toMatchObject({ departments: {} });
    expect(rowsOf(sb)).toEqual([['2026-10', {}]]);
  });

  test("refused by the name of its box, nothing kept: another company's department, a month off the grid, a % on a sales line, a header", async () => {
    const { app, sb } = harness(undefined, [row('2026-10', { departments: CELLS })], [], SETTINGS);
    const cases: Array<[unknown, string]> = [
      [{ '2026-10': { '900-T003': { operation: { amtSen: 1 } } } }, '2026-10 900-T003 operation'],
      [{ '2026-12': { '900-T003': { ga: { amtSen: 1 } } } }, '2026-12'],
      [{ '2026-10': { '500-0003': { showroom: { bp: 100 } } } }, '2026-10 500-0003 showroom percent'],
      [{ '2026-10': { '500-0000': { showroom: { amtSen: 1 } } } }, '2026-10 500-0000'],
      [[], 'departments'],
    ];
    for (const [departments, cell] of cases) {
      const res = await put(app, { months: { '2026-10': OCT }, departments });
      expect(res.status, JSON.stringify(departments)).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'bad_cell', cell });
    }
    expect(rowsOf(sb)).toEqual([['2026-10', CELLS]]);
  });

  test('for each place of a company that sells in its showrooms: a showroom of its own, Exhibition and Others (owner 2026-12-29)', async () => {
    const { app, sb } = harness(undefined, [], [], SETTINGS);
    const cells = { '900-T003': { 10: { bp: 50 }, exhibition: { amtSen: 0 }, others: { amtSen: 9 }, ga: { amtSen: 1 } }, '500-0003': { 10: { amtSen: 80_000 } } };
    expect((await put(app, { months: { '2026-10': OCT }, departments: { '2026-10': cells } })).status).toBe(200);
    expect(rowsOf(sb)).toEqual([['2026-10', cells]]);
    const stranger = await put(app, { months: { '2026-10': OCT }, departments: { '2026-10': { '900-T003': { 99: { amtSen: 1 } } } } });
    expect([stranger.status, ((await stranger.json()) as { cell: string }).cell]).toEqual([400, '2026-10 900-T003 99']);
    const fairs = harness(undefined, [], [], { ...SETTINGS, acc_department_settings: [] });
    expect((await put(fairs.app, { months: { '2026-10': OCT }, departments: { '2026-10': { '900-T003': { 10: { amtSen: 1 } } } } })).status).toBe(400);
  });

  test('a department the company has since dropped keeps what is stored for it, and can be taken off', async () => {
    const old = { '900-T003': { operation: { amtSen: 5 } } };
    const { app, sb } = harness(undefined, [row('2026-10', { departments: old })], [], SETTINGS);
    expect((await put(app, { months: { '2026-10': OCT }, departments: { '2026-10': { ...old, '615-0000': { ga: { amtSen: 1 } } } } })).status).toBe(200);
    expect(rowsOf(sb)).toEqual([['2026-10', { ...old, '615-0000': { ga: { amtSen: 1 } } }]]);
    expect((await put(app, { months: { '2026-10': OCT }, departments: { '2026-10': { '615-0000': { ga: { amtSen: 1 } } } } })).status).toBe(200);
    expect(rowsOf(sb)).toEqual([['2026-10', { '615-0000': { ga: { amtSen: 1 } } }]]);
  });

  test('with none typed the figures door reads nothing of the departments', async () => {
    const plain = harness(undefined, [row('2026-10')], [], {});
    expect((await plain.app.request('/accounting/forecast/figures?from=2026-10&to=2026-10')).status).toBe(200);
    expect(Object.keys(plain.sb.tables)).not.toContain('acc_department_settings');
  });
});
