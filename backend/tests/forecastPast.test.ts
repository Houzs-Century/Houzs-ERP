/* The Forecast P&L's months gone by, typed (owner 2026-12-23: 「为什么9月到11月不能改吗」, then 「要」). Pinned, with made-up
   figures:
     • the forecast kept for a month stays as it is under what is typed on it: nothing typed, or typed at the figure it had,
       is the month as kept, to the sen;
     • a line typed for the company, a department or a supplier, RM or %, stands in place of what was kept; every line not typed
       keeps its own, a sales line beside a typed one too; the cost of goods and the commission move with typed sales at the
       share of them they had;
     • a month nothing was kept for is what is typed on it;
     • the doors: a save names the months that changed, each whole; one it does not name, or a save that sends none, keeps
       what is stored; a month not gone by is refused and nothing is written; what was typed while a month ran stays;
     • the side-by-side P&L and the Dashboard read the same month the page shows.
   The page is ForecastBeside.test.tsx in the frontend; the kept months themselves forecastKept.test.ts. */
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { buildDashboard, clearDashboardCache } from '../src/scm/routes/accounting-dashboard';
import { forecastGetHandler, forecastPutHandler } from '../src/scm/routes/accounting-forecast';
import { pnlViewsReport, type PnlViewsPayload } from '../src/scm/routes/accounting-pnl-views';
import { clearAutoCache } from '../src/scm/lib/forecast-auto';
import { effectiveForecast, type AutoInputs } from '../src/scm/shared/forecast-auto';
import { actualDepartmentMonth, withDepartments, type DepartmentShares } from '../src/scm/shared/forecast-departments';
import { NO_SHARES, followsSales, pastMonth, pastMonthsTyped, type PastAt, type PastTyped } from '../src/scm/shared/forecast-past';
import { NO_PURCHASES, type DepartmentMonth, type ForecastAccount, type SupplierPurchases } from '../src/scm/shared/forecast-pnl';

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES OF BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '503-0000', name: 'SERVICE INCOME', section: 'SALES', type: 'INCOME' },
  { code: '511-0000', name: 'ADJUSTMENTS', section: 'SALES ADJUSTMENTS', type: 'INCOME' },
  { code: '601-0001', name: 'PURCHASES OF BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0001'] },
  { code: '690-0000', name: 'CLOSING STOCK', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-C001', name: 'COMMISSION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-N001', name: 'NEW LINE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const SHARES: DepartmentShares = {
  months: ['2026-07', '2026-08', '2026-09'],
  columns: [{ key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'logistics', label: 'Logistics' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }],
  selling: 'exhibition',
  service: ['503-0000'], places: null,
  lines: {
    '500-0001': { exhibition: 900_000, ga: 100_000 }, '503-0000': { exhibition: 50_000 }, '511-0000': { exhibition: -30_000 },
    '601-0001': { exhibition: 400_000 }, '590-0000': { operation: 30_000, ga: -10_000 }, '900-C001': { exhibition: 70_000, ga: 30_000 },
    '900-S001': { exhibition: 30_000, operation: 50_000, ga: 20_000 },
  },
  homes: {
    '500-0001': 'exhibition', '503-0000': 'exhibition', '511-0000': 'exhibition', '601-0001': 'exhibition', '690-0000': 'exhibition', '590-0000': 'ga',
    '900-C001': 'exhibition', '900-N001': 'logistics', '900-S001': 'none', '950-0000': 'ga',
  },
  between: [
    { id: 'charge:ga', label: 'G&A', payer: 'exhibition', payee: 'ga', bp: 800, averageSen: 0 },
    { id: 'charge:operation', label: 'Operation', payer: 'exhibition', payee: 'operation', bp: 700, averageSen: 0 },
    { id: 'charge:trips', label: 'Trips', payer: 'operation', payee: 'logistics', bp: null, averageSen: 4_000 },
  ],
};
const BOUGHT: SupplierPurchases = { months: SHARES.months, lines: { '601-0001': { 'sup-a': { '2026-08': 300_000 }, 'sup-b': { '2026-09': 100_000 } } } };
const OCT = '2026-10';
/* October as it was worked out on its 1st: 1,234,567 sen of sales, none of the lines typed. */
const AUTO: AutoInputs = {
  current: OCT, remainingFraction: 1, window: SHARES.months, horizon: [OCT],
  history: {
    revenueByOrderMonth: [{ month: '2026-08', orderMonth: '2026-08', sen: 50 }], ordersByMonth: { '2026-08': 100 }, poolOwedAtStart: {}, lagSen: {},
    openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
  },
  newOrders: { [OCT]: 2_469_134 }, newOrdersFrom: 'average', typedSales: {},
  profile: {
    salesWeights: { '500-0001': 1_000, '503-0000': 50, '511-0000': -30 }, bp: { '601-0001': 3921.5, '900-C001': 980.4 },
    averageSen: { '590-0000': 20_000, '900-S001': 100_000, '950-0000': 7_003 },
    rebates: [],
  },
};
const keptOf = (typed: Partial<PastTyped>): DepartmentMonth => {
  const t = { lines: {}, suppliers: {}, departments: {}, ...typed };
  const base = effectiveForecast({ [OCT]: t.lines }, {}, {}, AUTO, ACCS, { [OCT]: t.suppliers }, BOUGHT);
  const got = withDepartments(base, { [OCT]: t.lines }, { [OCT]: t.departments }, { [OCT]: t.suppliers }, AUTO, ACCS, BOUGHT, SHARES);
  return actualDepartmentMonth(got.grid[OCT]!, t.suppliers, t.departments, got.usual[OCT] ?? {}, ACCS, BOUGHT, SHARES);
};
const KEPT = keptOf({});
/* Today's split, rates and purchases are nothing like October's: a kept month is split by its own. */
const NOW: PastAt = {
  accounts: ACCS, follows: followsSales(AUTO),
  shares: { ...SHARES, lines: { '900-S001': { logistics: 1 } }, between: SHARES.between.map((b) => ({ ...b, bp: b.bp === null ? null : 1, averageSen: 9 })) },
  purchases: { months: ['2026-11'], lines: { '601-0001': { 'sup-z': { '2026-11': 1 } } } },
};
const typedAs = (t: Partial<PastTyped>): PastTyped => ({ lines: {}, suppliers: {}, departments: {}, ...t });
const month = (t: Partial<PastTyped>, kept: DepartmentMonth | null = KEPT, at: PastAt = NOW) => pastMonth(kept, typedAs(t), at);

const amounts = (m: DepartmentMonth) => Object.fromEntries(m.total.lines.map((l) => [l.code, l.amountSen]));
const sen = (m: DepartmentMonth, code: string) => m.total.lines.find((l) => l.code === code)?.amountSen;
const dept = (m: DepartmentMonth, key: string) => m.departments.find((d) => d.key === key)!;
const byDept = (m: DepartmentMonth, code: string) => Object.fromEntries(m.departments.flatMap((d) => d.lines.filter((l) => l.code === code).map((l) => [d.key, l.amountSen])));
const bySupplier = (m: DepartmentMonth, code: string) => Object.fromEntries(m.total.lines.find((l) => l.code === code)!.bySupplier.map((s) => [s.supplierId, [s.amountSen, s.keyed]]));
const charges = (m: DepartmentMonth) => Object.fromEntries(m.departments.map((d) => [d.key, d.between.map((b) => [b.id, b.amountSen])]));
/** Every figure of a month, without how each was got. */
const plain = (m: DepartmentMonth) => ({
  amounts: amounts(m), totals: m.total.totals, base: m.baseSen, sales: m.total.salesSen, charges: charges(m),
  departments: Object.fromEntries(m.departments.map((d) => [d.key, { totals: d.totals, lines: d.lines.map((l) => [l.code, l.amountSen, l.bySupplier.map((s) => [s.supplierId, s.amountSen])]) }])),
});
const TOTAL_KEYS = ['tradingIncomeSen', 'costOfSalesSen', 'grossProfitSen', 'otherIncomeSen', 'expensesSen', 'profitBeforeTaxSen', 'taxationSen', 'netProfitSen'] as const;
const addsUp = (m: DepartmentMonth) => {
  for (const k of TOTAL_KEYS) expect(m.departments.reduce((s, d) => s + d.totals[k], 0), k).toBe(m.total.totals[k]);
  expect(m.departments.reduce((s, d) => s + d.totals.betweenSen, 0)).toBe(0);
  for (const l of m.total.lines) {
    expect(Object.values(byDept(m, l.code)).reduce((s, v) => s + v, 0), l.code).toBe(l.amountSen);
    if (l.bySupplier.length > 0) expect(l.bySupplier.reduce((s, x) => s + x.amountSen, 0), l.code).toBe(l.amountSen);
  }
};

describe('a month gone by with nothing typed on it', () => {
  test('is the month as kept; what was typed while it ran is no mark of its own any more', () => {
    expect(plain(month({}))).toEqual(plain(KEPT));
    const ran = keptOf({ lines: { '900-N001': { amtSen: 500 } }, departments: { '900-S001': { ga: { amtSen: 77_777 } } }, suppliers: { '601-0001': { 'sup-a': { amtSen: 1_111 } } } });
    expect(ran.total.lines.map((l) => l.typed)).toContain('amount');
    const got = month({}, ran);
    expect(plain(got)).toEqual(plain(ran));
    expect([...got.total.lines, ...got.departments.flatMap((d) => d.lines)].filter((l) => l.typed !== null || l.systemSen !== l.amountSen || l.bySupplier.some((s) => s.keyed !== 'share'))).toEqual([]);
  });

  test('typed at the very figure it had, on any line, a department or a supplier, it is still the month as kept to the sen', () => {
    for (const l of KEPT.total.lines) expect(plain(month({ lines: { [l.code]: { amtSen: l.amountSen } } })), l.code).toEqual(plain(KEPT));
    for (const d of KEPT.departments) for (const l of d.lines) expect(plain(month({ departments: { [l.code]: { [d.key]: { amtSen: l.amountSen } } } })), `${d.key} ${l.code}`).toEqual(plain(KEPT));
    for (const s of KEPT.total.lines.find((l) => l.code === '601-0001')!.bySupplier) expect(plain(month({ suppliers: { '601-0001': { [s.supplierId]: { amtSen: s.amountSen } } } })), s.supplierId).toEqual(plain(KEPT));
  });
});

describe('what is typed on a month gone by', () => {
  test('a line of the company, RM or %: it alone changes, split by department as it was; the totals follow', () => {
    const got = month({ lines: { '900-S001': { amtSen: 200_000 } } });
    addsUp(got);
    expect(amounts(got)).toEqual({ ...amounts(KEPT), '900-S001': 200_000 });
    expect(byDept(got, '900-S001')).toEqual({ exhibition: 60_000, operation: 100_000, ga: 40_000 });
    expect(got.total.totals.netProfitSen).toBe(KEPT.total.totals.netProfitSen - 100_000);
    expect(charges(got)).toEqual(charges(KEPT));
    const pct = month({ lines: { '900-S001': { bp: 1_000 } } });
    addsUp(pct);
    expect(sen(pct, '900-S001')).toBe(Math.round(KEPT.total.salesSen / 10));
  });

  test("a line the month did not have goes to its own department; the purchase line's % is of its own group's sales", () => {
    const got = month({ lines: { '900-N001': { amtSen: 9_000 }, '601-0001': { bp: 5_000 } } });
    addsUp(got);
    expect(byDept(got, '900-N001')).toEqual({ logistics: 9_000 });
    expect(sen(got, '601-0001')).toBe(Math.round(sen(KEPT, '500-0001')! / 2));
    const [a, b] = [KEPT, got].map((m) => bySupplier(m, '601-0001'));
    expect(Object.keys(b!)).toEqual(Object.keys(a!));
    expect(Math.abs((b!['sup-a']![0] as number) / sen(got, '601-0001')! - 0.75)).toBeLessThan(0.0001);
  });

  test("a department's part, RM or %: the others keep theirs and the company's is their sum, marked with what it was", () => {
    const got = month({ departments: { '900-S001': { ga: { amtSen: 50_000 }, logistics: { amtSen: 1_000 } }, '900-C001': { exhibition: { bp: 0 } } } });
    addsUp(got);
    expect(byDept(got, '900-S001')).toEqual({ exhibition: 30_000, operation: 50_000, ga: 50_000, logistics: 1_000 });
    expect(got.total.lines.find((l) => l.code === '900-S001')).toMatchObject({ amountSen: 131_000, typed: 'amount', systemSen: 100_000 });
    expect(dept(got, 'ga').lines.find((l) => l.code === '900-S001')).toMatchObject({ amountSen: 50_000, typed: 'amount', systemSen: 20_000 });
    expect(byDept(got, '900-C001').exhibition).toBe(0);
    expect(byDept(got, '900-C001').ga).toBe(byDept(KEPT, '900-C001').ga);
  });

  test("a supplier's part: the others keep theirs, a new one is added, the line and its totals are their sum", () => {
    const was = bySupplier(KEPT, '601-0001');
    const got = month({ suppliers: { '601-0001': { 'sup-a': { amtSen: 5_000 }, 'sup-new': { amtSen: 700 } } } });
    addsUp(got);
    expect(bySupplier(got, '601-0001')).toEqual({ 'sup-a': [5_000, 'amount'], 'sup-b': [was['sup-b']![0], 'share'], 'sup-new': [700, 'amount'] });
    expect(sen(got, '601-0001')).toBe(5_700 + (was['sup-b']![0] as number));
    expect(got.total.lines.find((l) => l.code === '601-0001')!.bySupplier.map((s) => s.shareSen)).toEqual([was['sup-a']![0], was['sup-b']![0], 0]);
  });

  test('typed sales: the cost of goods and the commission move at the share they had, the other lines and the sales line not typed stay', () => {
    const was = KEPT.total.salesSen;
    const got = month({ lines: { '500-0001': { amtSen: 2 * sen(KEPT, '500-0001')! } } });
    addsUp(got);
    expect(sen(got, '503-0000')).toBe(sen(KEPT, '503-0000'));
    expect(sen(got, '511-0000')).toBe(sen(KEPT, '511-0000'));
    for (const code of ['601-0001', '900-C001']) expect(Math.abs(sen(got, code)! / got.total.salesSen - sen(KEPT, code)! / was), code).toBeLessThan(0.00001);
    for (const code of ['900-S001', '590-0000', '950-0000']) expect(sen(got, code), code).toBe(sen(KEPT, code));
    /* The rates between departments are October's: 8% and 7% of the selling department's sales without service. */
    expect(charges(got).ga).toEqual([['charge:ga', Math.round(got.baseSen * 0.08)]]);
    expect(dept(got, 'logistics').between.map((b) => b.amountSen)).toEqual([4_000]);
    /* A department's typed sales are its alone, and count the same way. */
    const own = month({ departments: { '500-0001': { ga: { amtSen: 0 } } } });
    addsUp(own);
    expect(own.total.salesSen).toBe(was - byDept(KEPT, '500-0001').ga!);
  });

  test('a stock line and a line since made inactive keep their figure and do not move with the sales', () => {
    const stock = keptOf({ lines: { '690-0000': { amtSen: -40_000 } } });
    expect(sen(month({ lines: { '500-0001': { amtSen: 1 } } }, stock), '690-0000')).toBe(-40_000);
    const fewer = { ...NOW, accounts: ACCS.filter((a) => a.code !== '900-S001') };
    const got = month({ lines: { '950-0000': { amtSen: 1 } } }, KEPT, fewer);
    addsUp(got);
    expect(amounts(got)).toEqual({ ...amounts(KEPT), '950-0000': 1 });
  });
});

describe('a month nothing was kept for', () => {
  test("is what is typed on it, split as the departments and suppliers are today; nothing typed is no forecast", () => {
    const at: PastAt = { accounts: ACCS, follows: followsSales(AUTO), shares: SHARES, purchases: BOUGHT };
    const got = month({ lines: { '500-0001': { amtSen: 1_000_000 }, '601-0001': { bp: 4_000 }, '900-S001': { amtSen: 100_000 } }, departments: { '900-S001': { ga: { amtSen: 25_000 } } } }, null, at);
    addsUp(got);
    expect(amounts(got)).toEqual({ '500-0001': 1_000_000, '601-0001': 400_000, '900-S001': 105_000 });
    expect(bySupplier(got, '601-0001')).toEqual({ 'sup-a': [300_000, 'share'], 'sup-b': [100_000, 'share'] });
    expect(charges(got).ga).toEqual([['charge:ga', 72_000]]);
    expect(month({}, null, at).total.lines).toEqual([]);
    /* For the company's own lines the split is not needed. */
    expect(month({ lines: { '900-S001': { amtSen: 5 } } }, null, { ...at, shares: NO_SHARES, purchases: NO_PURCHASES }).total.totals.netProfitSen).toBe(-5);
  });

  test('the months with anything typed, in order; an emptied one is none', () => {
    expect(pastMonthsTyped({ months: { '2026-11': { '900-S001': { amtSen: 1 } }, '2026-08': {} }, suppliers: { '2026-09': { '601-0001': { other: { bp: 1 } } } }, departments: {} })).toEqual(['2026-09', '2026-11']);
  });
});

const CO = 2;
const acc = (code: string, name: string, type: string, section: string, over: Row = {}): Row =>
  ({ company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, section, is_active: true, ...over });
const CHART: Row[] = [...ACCS.map((a) => acc(a.code, a.name, a.type, a.section)), acc('900-X999', 'RETIRED', 'EXPENSE', 'EXPENSES', { is_active: false })];
const PLAN = { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom' } };
const world = (more: Record<string, Row[]> = {}) => fakeSb({
  accounts: CHART.map((r) => ({ ...r })), acc_forecast_pnl: [], acc_forecast_kept: [], acc_forecast_past: [], acc_report_layouts: [],
  acc_item_group_accounts: [{ company_id: CO, group_code: 'MATTRESS', sales_account: '500-0001', sales_return_account: null, purchase_account: '601-0001' }],
  acc_department_settings: [{ company_id: CO, plan: PLAN }], acc_logistics_settings: [],
  suppliers: [{ id: 'sup-a', company_id: CO, code: '400-A001', name: 'Alpha Trading', status: 'ACTIVE' }, { id: 'sup-x', company_id: 1, code: '400-X001', name: 'Not ours', status: 'ACTIVE' }],
  ...more,
});
function harness(sb = world()) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { name: 'Chew', permissions_set: new Set(['scm.payment_voucher.post', 'scm.payment_voucher.write']) } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: '2990', name: '2990 Home' }] as never);
    await next();
  });
  app.get('/accounting/forecast', forecastGetHandler as never);
  app.put('/accounting/forecast', forecastPutHandler as never);
  app.get('/accounting/reports/pnl-views', pnlViewsReport as never);
  const noProjects = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } };
  const put = async (body: unknown) => {
    const res = await app.request('/accounting/forecast', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, noProjects);
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const read = async () => ((await (await app.request('/accounting/forecast')).json()) as { past: unknown }).past;
  const views = async (from: string, to: string) => {
    const res = await app.request(`/accounting/reports/pnl-views?from=${from}&to=${to}`);
    const body = await res.json() as PnlViewsPayload & { reason?: string };
    if (res.status !== 200) throw new Error(body.reason ?? String(res.status));
    return body;
  };
  return { sb, put, read, views };
}
const stored = (sb: { tables: Record<string, Row[]> }) => sb.tables.acc_forecast_past!
  .filter((r) => r.company_id === CO).map((r) => [r.month, r.lines, r.suppliers, r.departments]).sort(([a], [b]) => (String(a) < String(b) ? -1 : 1));
const NOTHING = { months: {}, suppliers: {}, departments: {} };

describe('the P&L views side by side', () => {
  test('they say when the layout they are laid on was saved (owner 2026-12-28)', async () => {
    const tree = { version: 1, blocks: { tradingIncome: [], costOfSales: [], otherIncome: [], expenses: [], taxation: [] } };
    const { views } = harness(world({ acc_report_layouts: [{ report: 'pnl', tree, updated_at: '2026-09-14T10:00:00Z', updated_by: 'T' }] }));
    expect((await views('2026-10-01', '2026-10-31')).layoutAsOf).toBe('2026-09-14T10:00:00Z');
  });
});

describe('the doors', () => {
  beforeEach(() => { clearAutoCache(); clearDashboardCache(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-23T04:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  test('a save keeps each month it names whole, with who typed it; one it does not name stays, and so does everything when it sends none', async () => {
    const { sb, put, read } = harness(world({ acc_forecast_past: [{ company_id: 1, month: '2026-10', lines: { '900-S001': { amtSen: 9 } }, suppliers: {}, departments: {} }] }));
    expect(await read()).toEqual(NOTHING);
    const OCTOBER = { '500-0001': { amtSen: 800 }, '900-S001': { bp: 250 } };
    const first = { months: { '2026-10': OCTOBER, '2026-09': {} }, suppliers: { '2026-10': { '601-0001': { 'sup-a': { amtSen: 5 }, other: { bp: 10 } } } }, departments: { '2026-09': { '900-S001': { ga: { amtSen: 7 } } } } };
    const saved = await put({ months: {}, past: first });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.past).toEqual(first);
    expect(stored(sb)).toEqual([['2026-09', {}, {}, { '900-S001': { ga: { amtSen: 7 } } }], ['2026-10', OCTOBER, first.suppliers['2026-10'], {}]]);
    expect(sb.tables.acc_forecast_past!.find((r) => r.company_id === CO && r.month === '2026-10')).toMatchObject({ updated_by: 'Chew', updated_at: '2026-12-23T04:00:00.000Z' });
    expect(await read()).toEqual({ months: { '2026-10': OCTOBER }, suppliers: first.suppliers, departments: first.departments });

    expect((await put({ months: { '2026-12': {} } })).status).toBe(200);
    expect(stored(sb)).toHaveLength(2);
    /* September emptied, October not named. */
    expect((await put({ months: {}, past: { ...NOTHING, months: { '2026-09': {} } } })).status).toBe(200);
    expect(stored(sb).map(([m]) => m)).toEqual(['2026-10']);
    expect(sb.tables.acc_forecast_past!.filter((r) => r.company_id === 1)).toHaveLength(1);
  });

  test('refused by the name of its box and nothing written, the grid neither: this month, a header or an inactive account, a % on sales, a stranger', async () => {
    const at = { months: { '2026-10': { '900-S001': { amtSen: 1 } } }, suppliers: {}, departments: {} };
    const { sb, put } = harness(world({ acc_forecast_past: [{ company_id: CO, month: '2026-10', ...{ lines: at.months['2026-10'], suppliers: {}, departments: {} } }] }));
    const cases: Array<[unknown, string]> = [
      [{ ...at, months: { '2026-12': {} } }, '2026-12'],
      [{ ...at, months: { '2027-01': { '900-S001': { amtSen: 1 } } } }, '2027-01'],
      [{ ...at, months: { '2026-10': { '900-X999': { amtSen: 1 } } } }, '2026-10 900-X999'],
      [{ ...at, months: { '2026-10': { '500-0001': { bp: 1 } } } }, '2026-10 500-0001 percent'],
      [{ ...at, suppliers: { '2026-10': { '601-0001': { 'sup-x': { amtSen: 1 } } } } }, '2026-10 601-0001 sup-x'],
      [{ ...at, departments: { '2026-10': { '900-S001': { operation: { amtSen: 1 } } } } }, '2026-10 900-S001 operation'],
      [{ ...at, departments: { '2026-11': { '900-S001': { ga: { amtSen: 1 } } } } }, '2026-11'],
      [{ months: {} }, 'suppliers'],
      [[], 'past'],
      [null, 'past'],
    ];
    for (const [past, cell] of cases) {
      const res = await put({ months: { '2026-12': { '900-S001': { amtSen: 5 } } }, past });
      expect([res.status, res.body.error, res.body.cell], JSON.stringify(past)).toEqual([400, 'bad_cell', cell]);
    }
    expect(stored(sb)).toEqual([['2026-10', { '900-S001': { amtSen: 1 } }, {}, {}]]);
    expect(sb.tables.acc_forecast_pnl).toEqual([]);
  });

  test('what was typed on a month while it ran stays when the page leaves it out; a month ahead left out is removed', async () => {
    const row = (m: string): Row => ({ company_id: CO, month: m, lines: { '900-S001': { amtSen: 3 } }, suppliers: {}, departments: {} });
    const { sb, put } = harness(world({ acc_forecast_pnl: [row('2026-11'), row('2026-12'), row('2027-01')] }));
    expect((await put({ months: { '2026-12': {} } })).body).toMatchObject({ removed: ['2027-01'] });
    expect(sb.tables.acc_forecast_pnl!.map((r) => [r.month, r.lines])).toEqual([['2026-11', { '900-S001': { amtSen: 3 } }], ['2026-12', {}]]);
  });

  test('a department since dropped can keep its figure and be taken off; a figure on an account made inactive counts nowhere', async () => {
    const { sb, put, read } = harness(world({
      acc_forecast_past: [{ company_id: CO, month: '2026-10', lines: { '900-X999': { amtSen: 4 }, '900-S001': { amtSen: 1 } }, suppliers: {}, departments: { '900-S001': { operation: { amtSen: 6 } } } }],
    }));
    expect(await read()).toEqual({ months: { '2026-10': { '900-S001': { amtSen: 1 } } }, suppliers: {}, departments: { '2026-10': { '900-S001': { operation: { amtSen: 6 } } } } });
    expect((await put({ months: {}, past: { months: { '2026-10': {} }, suppliers: {}, departments: { '2026-10': { '900-S001': { operation: { amtSen: 8 } } } } } })).status).toBe(200);
    expect(stored(sb)).toEqual([['2026-10', {}, {}, { '900-S001': { operation: { amtSen: 8 } } }]]);
  });
});

describe('the reports read the month the page shows', () => {
  beforeEach(() => { clearAutoCache(); clearDashboardCache(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-12-23T04:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  /* October kept in the company's own departments. */
  const OWN: DepartmentShares = {
    ...SHARES, selling: 'showroom', columns: [{ key: 'showroom', label: 'Showroom' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' }],
    lines: { '500-0001': { showroom: 1_000_000 }, '601-0001': { showroom: 400_000 }, '900-S001': { showroom: 30_000, ga: 70_000 } },
    homes: Object.fromEntries(ACCS.map((a) => [a.code, a.section === 'EXPENSES' ? 'ga' : 'showroom'])), between: [],
  };
  const october = actualDepartmentMonth(
    { '500-0001': { amtSen: 1_000_000 }, '601-0001': { amtSen: 400_000 }, '900-S001': { amtSen: 100_000 } }, {}, {}, {}, ACCS, { months: [], lines: { '601-0001': { 'sup-a': { x: 3 }, 'sup-b': { x: 1 } } } }, OWN,
  );
  const kept = (m: string): Row => ({ company_id: CO, month: m, kept_on: '2026-12-22', rebuilt: true, figures: october, revenue: null });
  const past = (m: string, t: Partial<PastTyped>): Row => ({ company_id: CO, month: m, ...typedAs(t) });
  const totalsIn = async (h: ReturnType<typeof harness>, m: string) => {
    const views = (await h.views(`${m}-01`, `${m}-28`)).forecast?.totals ?? null;
    clearDashboardCache();
    const board = await buildDashboard(h.sb, CO, [CO], { granularity: 'month', periods: 2, from: m, to: m }, '2026-12-23', null, null);
    if (!board.ok) throw new Error(board.reason);
    return { views, board: board.payload.periods.find((p) => p.months.includes(m))!.forecast };
  };

  test('a month as kept, typed for the company, for a department, for a supplier, and one nothing was kept for', async () => {
    const h = harness(world({
      acc_forecast_kept: ['2026-08', '2026-09', '2026-10', '2026-11'].map(kept),
      acc_forecast_past: [
        past('2026-09', { lines: { '900-S001': { amtSen: 60_000 } } }),
        past('2026-10', { departments: { '900-S001': { ga: { amtSen: 10_000 } } }, lines: { '950-0000': { amtSen: 1_000 } } }),
        past('2026-11', { suppliers: { '601-0001': { 'sup-a': { amtSen: 50_000 } } } }),
        past('2026-07', { lines: { '500-0001': { amtSen: 10_000 }, '900-S001': { bp: 1_000 } } }),
      ],
      acc_forecast_pnl: [{ company_id: CO, month: '2026-10', lines: { '900-S001': { amtSen: 1 } }, suppliers: {}, departments: {} }],
    }));
    const net = async (m: string) => {
      const got = await totalsIn(h, m);
      expect(got.board, m).toMatchObject({ salesSen: got.views!.tradingIncomeSen, costOfSalesSen: got.views!.costOfSalesSen, netProfitSen: got.views!.netProfitSen });
      return got.views!.netProfitSen;
    };
    expect(await net('2026-09')).toBe(540_000);
    /* The showroom's 30,000 stays beside G&A's 10,000. */
    expect(await net('2026-10')).toBe(559_000);
    /* Beta's 100,000 stays beside Alpha's 50,000. */
    expect(await net('2026-11')).toBe(750_000);
    expect(await net('2026-07')).toBe(9_000);
  });

  test('a month with nothing typed is counted as kept without reading how a line is split', async () => {
    const h = harness(world({ acc_forecast_kept: [kept('2026-10')] }));
    expect((await totalsIn(h, '2026-10')).views).toMatchObject({ tradingIncomeSen: 1_000_000, costOfSalesSen: 400_000, netProfitSen: 500_000 });
  });
});
