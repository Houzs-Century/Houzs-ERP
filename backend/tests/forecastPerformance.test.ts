/* The Forecast P&L's Performance view (owner 2026-12-03: 我的 forecast P&L 也可能
   需要分 actual 和 performance， performance 就是根据 project 的). Pinned: the
   fairs' lines stand in for the sales, the goods purchases and the fair costs, and
   the accounts they stand in for drop out; Finance's other lines stay, a % line
   of the month's Performance sales; the stand-ins come from Finance's own setup
   (every sales line, the item groups' purchase accounts, the chart's event rows,
   the merchandise accounts); the fairs add up under the month they start; an
   event reads the column and the layers Project Overview reads; the door needs
   the statements' key, a range of 24 months at most, and offers the view only to
   a company that sells at fairs. The page half is
   frontend/src/pages/scm-v2/ForecastPnl.test.tsx. */
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import {
  FAIR_LINES, NO_PURCHASES, monthFigures, performanceMonthFigures, standInCodes,
  type FairMonth, type ForecastAccount, type ForecastLines,
} from '../src/scm/shared/forecast-pnl';
import { fairStandIns } from '../src/scm/lib/forecast-fairs';
import { eventPnl } from '../src/services/eventPnl';
import type { PnlWithLines } from '../src/services/eventPnlBatch';
import { columnOf, layerEvent, type LayerProject } from '../src/services/eventLayers';

const fairsRead = vi.fn();
vi.mock('../src/services/fairForecastMonths', async (importOriginal) => ({
  ...(await importOriginal() as object),
  fairForecastByMonth: (...a: unknown[]) => fairsRead(...a),
}));
const { addUpFairMonths, fairLinesOf, startMonthOf } = await import('../src/services/fairForecastMonths');
const { forecastFairsHandler, forecastGetHandler } = await import('../src/scm/routes/accounting-forecast');

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES OF BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '511-0000', name: 'DEPOSIT SALES', section: 'SALES ADJUSTMENTS', type: 'INCOME' },
  { code: '601-0001', name: 'PURCHASES OF BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', basis: ['500-0001'], purchase: true },
  { code: '603-0000', name: 'PURCHASE - TRANSPORT', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-R032', name: 'RENTAL - EXHIBITION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-A001', name: 'ADVERT', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const LINES: ForecastLines = {
  '500-0001': { amtSen: 10_000_000 }, '511-0000': { amtSen: -500_000 }, '601-0001': { bp: 6000 }, '603-0000': { bp: 100 },
  '590-0000': { amtSen: 50_000 }, '900-R032': { amtSen: 300_000 }, '900-S001': { amtSen: 2_000_000 }, '900-A001': { bp: 500 }, '950-0000': { bp: 300 },
};
const REPLACED = new Set(['500-0001', '511-0000', '601-0001', '900-R032']);
const FAIR: FairMonth = {
  month: '2026-12', events: 4, estimated: 3,
  amounts: { sales: 20_000_000, service: 100_000, cogs_matt_sofa: 7_000_000, cogs_bedframe: 1_000_000, rental: 1_500_000, commission: 2_000_000, merchandise: 400_000 },
};

describe('performanceMonthFigures — the fairs stand in, Finance keeps the rest', () => {
  test('the fairs carry the sales, the goods and the fair costs; the accounts they stand in for drop out; a kept % is of the fairs\' sales', () => {
    const p = performanceMonthFigures(LINES, {}, ACCS, NO_PURCHASES, FAIR, REPLACED, null);
    expect(p.salesSen).toBe(20_100_000);
    expect(p.lines.map((l) => [l.code, l.amountSen, l.keyed])).toEqual([
      ['603-0000', 201_000, 'percent'], ['590-0000', 50_000, 'amount'], ['900-S001', 2_000_000, 'amount'], ['900-A001', 1_005_000, 'percent'], ['950-0000', 603_000, 'percent'],
    ]);
    expect(p.fairs.map((x) => x.key)).toEqual(FAIR_LINES.map((l) => l.key));
    expect(Object.fromEntries(p.fairs.filter((x) => x.amountSen !== 0).map((x) => [x.key, x.amountSen]))).toEqual(FAIR.amounts);
    expect(p.totals).toEqual({
      tradingIncomeSen: 20_100_000, costOfSalesSen: 8_201_000, grossProfitSen: 11_899_000, otherIncomeSen: 50_000,
      expensesSen: 6_905_000, profitBeforeTaxSen: 5_044_000, taxationSen: 603_000, netProfitSen: 4_441_000,
    });
    expect([p.events, p.estimated]).toEqual([4, 3]);
  });

  test('a month with no fair keeps Finance\'s other lines at zero sales', () => {
    const p = performanceMonthFigures(LINES, {}, ACCS, NO_PURCHASES, null, REPLACED, null);
    expect(p.salesSen).toBe(0);
    expect(p.fairs.every((x) => x.amountSen === 0)).toBe(true);
    expect(p.totals).toMatchObject({ tradingIncomeSen: 0, costOfSalesSen: 0, expensesSen: 2_000_000, profitBeforeTaxSen: -1_950_000, taxationSen: 0, netProfitSen: -1_950_000 });
    expect([p.events, p.estimated]).toEqual([0, 0]);
  });

  test('a kept purchase line split by supplier is their sum on the fairs\' sales; a stood-in one counts nowhere', () => {
    const p = performanceMonthFigures(LINES, { '603-0000': { S1: { bp: 50 }, other: { amtSen: 10_000 } }, '601-0001': { S1: { amtSen: 9_999_999 } } }, ACCS, NO_PURCHASES, FAIR, REPLACED, null);
    const t = p.lines.find((l) => l.code === '603-0000')!;
    expect([t.keyed, t.amountSen, t.bySupplier.map((s) => [s.supplierId, s.amountSen])]).toEqual(['suppliers', 110_500, [['S1', 100_500], ['other', 10_000]]]);
    expect(p.lines.some((l) => l.code === '601-0001')).toBe(false);
    expect(p.totals.costOfSalesSen).toBe(8_110_500);
  });

  test('a kept purchase line nobody split is shared out by what was bought from each lately, the total as it was', () => {
    const plain = performanceMonthFigures(LINES, {}, ACCS, NO_PURCHASES, FAIR, REPLACED, null);
    const p = performanceMonthFigures(LINES, {}, ACCS, { months: ['2026-11'], lines: { '603-0000': { S1: { '2026-11': 300 }, S2: { '2026-11': 100 } }, '601-0001': { S1: { '2026-11': 9 } } } }, FAIR, REPLACED, null);
    expect(p.totals).toEqual(plain.totals);
    expect(p.lines.find((l) => l.code === '603-0000')!.bySupplier.map((s) => [s.supplierId, s.amountSen, s.keyed])).toEqual([['S1', 150_750, 'share'], ['S2', 50_250, 'share']]);
    expect(p.lines.some((l) => l.code === '601-0001')).toBe(false);
  });

  test('Actual is untouched: the grid\'s own figures, the totals the statement\'s arithmetic', () => {
    const a = monthFigures(LINES, {}, ACCS, NO_PURCHASES);
    expect(a.salesSen).toBe(9_500_000);
    expect(a.totals).toEqual({
      tradingIncomeSen: 9_500_000, costOfSalesSen: 6_095_000, grossProfitSen: 3_405_000, otherIncomeSen: 50_000,
      expensesSen: 2_775_000, profitBeforeTaxSen: 680_000, taxationSen: 285_000, netProfitSen: 395_000,
    });
  });
});

describe('fairStandIns — from Finance\'s own setup', () => {
  test('every sales line, the item groups\' purchase lines, the chart\'s event rows but the transport fee\'s and the merchandise accounts; only lines the forecast carries', () => {
    const accounts: ForecastAccount[] = [
      ...ACCS,
      { code: '900-T030', name: 'TRANSPORT FAIR - SETUP&DISMANTLE', section: 'EXPENSES', type: 'EXPENSE' },
      { code: '900-T005', name: 'TRANSPORT - OUTSOURCED', section: 'EXPENSES', type: 'EXPENSE' },
      { code: '900-C003', name: 'COMMISSION ( EVENT )', section: 'EXPENSES', type: 'EXPENSE' },
      { code: '900-T009', name: 'TERMINAL INTEREST CHARGES', section: 'EXPENSES', type: 'EXPENSE' },
    ];
    const got = fairStandIns(accounts, {
      pmsRows: [
        { account_code: '900-R032', pms_row: 'rental' }, { account_code: '360-0010', pms_row: 'rental' },
        { account_code: '900-T030', pms_row: 'transport_setup_dismantle' }, { account_code: '900-C003', pms_row: 'commission' },
        { account_code: '900-A001', pms_row: 'not-a-row' }, { account_code: '900-T005', pms_row: 'transport_fee' },
      ],
      goods: ['601-0001', '604-0000'],
      merchandise: ['900-T009'],
    });
    expect(got).toEqual({
      sales: ['500-0001', '511-0000'], goods: ['601-0001'], rental: ['900-R032'],
      transport_setup_dismantle: ['900-T030'], commission: ['900-C003'], merchandise: ['900-T009'],
    });
    expect([...standInCodes(got)].sort()).toEqual(['500-0001', '511-0000', '601-0001', '900-C003', '900-R032', '900-T009', '900-T030']);
  });
});

describe('the fairs by the month they start', () => {
  test('the month is the start\'s; a fair with no start counts nowhere', () => {
    expect(startMonthOf('2026-12-05')).toBe('2026-12');
    expect(startMonthOf('2026-12-30 00:00:00')).toBe('2026-12');
    expect(startMonthOf(null)).toBeNull();
    expect(startMonthOf('2026-13-01')).toBeNull();
  });

  test('each month adds up its fairs\' lines, counts them and those with an estimate; months in order', () => {
    const zero = Object.fromEntries(FAIR_LINES.map((l) => [l.key, 0])) as Record<(typeof FAIR_LINES)[number]['key'], number>;
    const got = addUpFairMonths([
      { start_date: '2027-01-09', lines: { ...zero, sales: 300 }, estimated: false },
      { start_date: '2026-12-30', lines: { ...zero, sales: 100, rental: 7 }, estimated: true },
      { start_date: '2026-12-01', lines: { ...zero, sales: 200 }, estimated: true },
      { start_date: null, lines: { ...zero, sales: 999 }, estimated: true },
    ]);
    expect(got.map((m) => [m.month, m.events, m.estimated, m.amounts.sales, m.amounts.rental])).toEqual([
      ['2026-12', 2, 2, 300, 7], ['2027-01', 1, 0, 300, 0],
    ]);
  });
});

/* One event read the way Project Overview reads it (services/eventLayers.ts). */
describe('an event\'s column and layers', () => {
  const ev = (o: Partial<LayerProject> & { id: number }): LayerProject => ({
    company_id: 1, organizer: 'ORG', venue: 'MITEC', brand: 'AKEMI', start_date: null, end_date: null, income: 0, ...o,
  });
  const pnlOf = (lines: Array<{ kind: string; category: string; amount: number }>, soSalesRm: number | null): PnlWithLines => ({
    lines,
    booksRows: [],
    pnl: eventPnl({
      lines, booksRows: new Set(), lumpSales: null, rate: null,
      so: soSalesRm == null ? null : { count: 1, salesRm: soSalesRm, serviceRm: 0, serviceCostRm: 0, costRm: { mattSofa: 0, bedframe: 0, accessories: 0, others: 0 } },
    }),
  });

  test('an event that ended before the orders became the record, with typed sales, reads its typed column; a later one its orders', () => {
    const before = ev({ id: 1, start_date: '2026-08-08', end_date: '2026-08-10', income: 150_000 });
    const after = ev({ id: 2, start_date: '2026-10-09', end_date: '2026-10-12', income: 150_000 });
    const pnls = new Map([
      [1, pnlOf([{ kind: 'income', category: 'sales', amount: 150_000 }], 4_000)],
      [2, pnlOf([{ kind: 'income', category: 'sales', amount: 150_000 }], 90_000)],
    ]);
    expect(columnOf(before, pnls)?.col.sales).toBe(150_000);
    expect(columnOf(before, pnls)?.fromOrders).toBe(false);
    expect(columnOf(after, pnls)?.col.sales).toBe(90_000);
    expect(columnOf(after, pnls)?.fromOrders).toBe(true);
    expect(columnOf(ev({ id: 3 }), pnls)).toBeNull();
  });

  test('a coming fair with no figures of its own takes the last same fair\'s actual', () => {
    const last = ev({ id: 10, start_date: '2026-08-08', end_date: '2026-08-10', income: 120_000 });
    const coming = ev({ id: 11, start_date: '2026-12-12', end_date: '2026-12-14' });
    const pnls = new Map([
      [10, pnlOf([{ kind: 'income', category: 'sales', amount: 120_000 }, { kind: 'cost', category: 'rental', amount: 9_000 }], null)],
      [11, pnlOf([], null)],
    ]);
    const got = layerEvent(coming, { pnls, forecasts: new Map(), lastOf: new Map([[11, last]]), today: '2026-12-03' })!;
    expect(got.last?.id).toBe(10);
    expect([got.layers.lines.sales.amount, got.layers.lines.sales.source]).toEqual([120_000, 'last_event']);
    expect(got.layers.lines.rental.amount).toBe(9_000);
    expect(got.layers.estimated).toBe(true);
    const sen = fairLinesOf(got);
    expect([sen.sales, sen.rental, sen.service, sen.cogs_other]).toEqual([12_000_000, 900_000, 0, 0]);
    expect(Object.keys(sen)).not.toContain('transport_fee');
  });

  test('a typed forecast wins over the last fair', () => {
    const last = ev({ id: 20, start_date: '2026-08-08', end_date: '2026-08-10', income: 120_000 });
    const coming = ev({ id: 21, start_date: '2026-12-12', end_date: '2026-12-14' });
    const pnls = new Map([[20, pnlOf([{ kind: 'income', category: 'sales', amount: 120_000 }], null)], [21, pnlOf([], null)]]);
    const got = layerEvent(coming, { pnls, forecasts: new Map([[21, { sales: 200_000 }]]), lastOf: new Map([[21, last]]), today: '2026-12-03' })!;
    expect([got.layers.lines.sales.amount, got.layers.lines.sales.source]).toEqual([200_000, 'forecast']);
  });
});

const CO = 1;
function harness(perms: string[], settings: Row | null) {
  const sb = fakeSb({
    accounts: [
      ...ACCS.map((a) => ({ company_id: CO, account_code: a.code, account_name: a.name, account_type: a.type, parent_code: null, section: a.section, is_active: true, pms_row: a.code === '900-R032' ? 'rental' : null })),
      { company_id: CO, account_code: '360-0010', account_name: 'ADVANCE RENTAL', account_type: 'ASSET', parent_code: null, section: 'CURRENT ASSETS', is_active: true, pms_row: 'rental' },
      { company_id: 2, account_code: '900-S001', account_name: 'SALARY', account_type: 'EXPENSE', parent_code: null, section: 'EXPENSES', is_active: true, pms_row: 'others' },
    ],
    acc_item_group_accounts: [
      { company_id: CO, group_code: 'BEDFRAME', sales_account: '500-0001', purchase_account: '601-0001' },
      { company_id: 2, group_code: 'SOFA', sales_account: '500-0001', purchase_account: '603-0000' },
    ],
    acc_department_settings: settings ? [{ company_id: CO, ...settings }] : [],
    acc_forecast_pnl: [], acc_report_layouts: [], suppliers: [], v_gl_entries: [],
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
  app.get('/accounting/forecast', forecastGetHandler as never);
  app.get('/accounting/forecast/fairs', forecastFairsHandler as never);
  return app;
}
const READ = ['scm.payment_voucher.post'];
const AT_FAIRS = { plan: { departments: ['exhibition', 'ga'], selling: 'exhibition' }, charges: { merchandise: ['900-S001'], merchandiseBp: 200 } };
const IN_SHOWROOM = { plan: { departments: ['showroom', 'ga'], selling: 'showroom' }, charges: null };

describe('GET /accounting/forecast/fairs', () => {
  beforeEach(() => { fairsRead.mockReset(); });

  test('reading needs the statements\' key', async () => {
    expect((await harness([], AT_FAIRS).request('/accounting/forecast/fairs?from=2026-12&to=2027-11')).status).toBe(403);
  });

  test('a range is whole months, from on or before to, 24 at most', async () => {
    const app = harness(READ, AT_FAIRS);
    for (const q of ['from=2026-12&to=2026-11', 'from=2026-12', 'from=Dec-2026&to=2027-01', 'from=2026-01&to=2028-01']) {
      expect((await app.request(`/accounting/forecast/fairs?${q}`)).status, q).toBe(400);
    }
    expect(fairsRead).not.toHaveBeenCalled();
  });

  test('a company that sells in its showroom has no Performance view: nothing about fairs is read', async () => {
    const res = await harness(READ, IN_SHOWROOM).request('/accounting/forecast/fairs?from=2026-12&to=2027-11');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ from: '2026-12', to: '2027-11', sellsAtFairs: false, standIns: {}, months: [] });
    expect(fairsRead).not.toHaveBeenCalled();
  });

  test('a company that sells at fairs gets each month\'s fairs and what each fairs\' line stands in for, in its own company', async () => {
    fairsRead.mockResolvedValue({ ok: true, months: [FAIR] });
    const res = await harness(READ, AT_FAIRS).request('/accounting/forecast/fairs?from=2026-12&to=2027-11');
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toEqual({
      from: '2026-12', to: '2027-11', sellsAtFairs: true,
      standIns: { sales: ['500-0001', '511-0000'], goods: ['601-0001'], rental: ['900-R032'], merchandise: ['900-S001'] },
      months: [FAIR],
    });
    expect(fairsRead).toHaveBeenCalledTimes(1);
    expect(fairsRead.mock.calls[0]!.slice(1, 4)).toEqual([CO, '2026-12', '2027-11']);
  });

  test('a failed read of the fairs says why', async () => {
    fairsRead.mockResolvedValue({ ok: false, reason: 'the fairs\' figures: boom' });
    const res = await harness(READ, AT_FAIRS).request('/accounting/forecast/fairs?from=2026-12&to=2026-12');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'load_failed', reason: 'the fairs\' figures: boom' });
  });

  test('the grid\'s read says how the company sells: at fairs, as with no plan of its own (the default sells through Exhibition), or in its showrooms', async () => {
    const read = async (settings: Row | null) => {
      const r = (await (await harness(READ, settings).request('/accounting/forecast')).json()) as { sellsAtFairs: boolean; sellsInShowrooms: boolean };
      return [r.sellsAtFairs, r.sellsInShowrooms];
    };
    expect(await read(AT_FAIRS)).toEqual([true, false]);
    expect(await read(null)).toEqual([true, false]);
    expect(await read(IN_SHOWROOM)).toEqual([false, true]);
    expect(await read({ plan: { departments: ['exhibition', 'showroom', 'ga'], selling: 'showroom' }, charges: null })).toEqual([false, false]);
  });
});
