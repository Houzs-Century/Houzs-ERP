/* What Finance types over the Forecast P&L's Performance view (owner 2026-12-15: 「Forecast
   Performance 要可以手动更改，by amount or percentage (for department side那边也是）」, then
   「做第 2 点」). Pinned, with made-up figures:
     • a typed amount or % is one department's, on one line, in one month; the rest stays, and
       All departments is always the departments added up;
     • typed on All departments: given out by the line's usual shares, adding up to it exactly;
     • a typed Sales moves the cost of goods, the commission, the merchandise and the charges
       between departments; rental, booth setup and transport stay; a month whose fairs have no
       sales takes the last 3 months' shares;
     • what each figure goes back to once the typed one is taken off;
     • the doors: Finance's rights, this company's rows, what cannot be typed, one line at a time.
   The table and the all-or-nothing save run on Postgres in tests-pg/forecastTyped.pg.test.ts;
   with nothing typed the view is forecastDepartments.test.ts. */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { forecastTypedGetHandler, forecastTypedPutHandler, saveTyped, type TypedChange } from '../src/scm/routes/accounting-forecast-performance';
import {
  FAIR_LINES, LINE_ID, NO_PURCHASES, departmentMonthFigures, lineOfId, shareOut,
  type FairMonth, type ForecastAccount, type ForecastDepartments, type ForecastLines, type TypedMonth,
} from '../src/scm/shared/forecast-pnl';

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES', section: 'SALES', type: 'INCOME' },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-R032', name: 'RENTAL - EXHIBITION', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-S001', name: 'SALARY', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-W001', name: 'WAREHOUSE RENT', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-N001', name: 'NEW LINE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const REPLACED = new Set(['500-0001', '900-R032']);
const FAIR: FairMonth = {
  month: '2027-01', events: 3, estimated: 2,
  amounts: { sales: 10_000_000, service: 200_000, cogs_matt_sofa: 4_000_000, rental: 800_000, setup: 300_000, transport_setup_dismantle: 150_000, commission: 1_300_000, merchandise: 200_000 },
};
const DEPTS: ForecastDepartments = {
  months: ['2026-09', '2026-10', '2026-11'],
  columns: [
    { key: 'exhibition', label: 'Exhibition' }, { key: 'operation', label: 'Operation' }, { key: 'logistics', label: 'Logistics' },
    { key: 'setupDismantle', label: 'Setup & dismantle' }, { key: 'ga', label: 'G&A' }, { key: 'none', label: 'No department yet' },
  ],
  selling: 'exhibition',
  setupDismantle: 'setupDismantle',
  lines: { '900-S001': { exhibition: 300_000, operation: 500_000, ga: 200_000 }, '900-W001': { operation: 400_000 } },
  homes: { '590-0000': 'ga', '900-S001': 'none', '900-W001': 'operation', '900-N001': 'logistics', '950-0000': 'ga' },
  figures: [
    { id: 'rebate:S1:sponsor', label: 'S1 sponsor rebate (estimate)', block: 'otherIncome', column: 'exhibition', averageSen: 25_000 },
    { id: 'rebate:S1:sponsor', label: 'S1 sponsor rebate (estimate)', block: 'otherIncome', column: 'operation', averageSen: 75_000 },
  ],
  between: [
    { id: 'charge:ga', label: 'G&A', payer: 'exhibition', payee: 'ga', bp: 800, averageSen: 0 },
    { id: 'charge:operation', label: 'Operation', payer: 'exhibition', payee: 'operation', bp: 700, averageSen: 0 },
    { id: 'charge:trips', label: 'Trips', payer: 'setupDismantle', payee: 'logistics', bp: null, averageSen: 40_000 },
  ],
  salesShares: { cogs_matt_sofa: 3000, cogs_bedframe: 1200, commission: 1333.3333, merchandise: 200 },
};
const LINES: ForecastLines = { '950-0000': { bp: 200 } };
const TOTAL_KEYS = ['tradingIncomeSen', 'costOfSalesSen', 'grossProfitSen', 'otherIncomeSen', 'expensesSen', 'profitBeforeTaxSen', 'taxationSen', 'netProfitSen'] as const;

const month = (typed: TypedMonth, fair: FairMonth | null = FAIR) => {
  const got = departmentMonthFigures(LINES, {}, {}, ACCS, NO_PURCHASES, fair, REPLACED, DEPTS, typed);
  const dept = (key: string) => got.departments.find((d) => d.key === key)!;
  const marks = (x: { amountSen: number; typed: string | null; systemSen: number } | undefined) => (x ? [x.amountSen, x.typed, x.systemSen] : null);
  return {
    ...got, dept,
    line: (code: string, key?: string) => marks((key ? dept(key) : got.total).lines.find((l) => l.code === code)),
    fair: (line: string, key?: string) => marks((key ? dept(key) : got.total).fairs.find((x) => x.key === line)),
    figure: (id: string, key?: string) => marks((key ? dept(key) : got.total).figures.find((x) => x.id === id)),
    charge: (id: string, key: string) => dept(key).between.find((b) => b.id === id)?.amountSen,
  };
};
const addsUp = (got: ReturnType<typeof month>) => {
  for (const k of TOTAL_KEYS) expect(got.departments.reduce((s, d) => s + d.totals[k], 0), k).toBe(got.total.totals[k]);
  expect(got.departments.reduce((s, d) => s + d.totals.betweenSen, 0)).toBe(0);
  for (const l of got.total.lines) expect(got.departments.reduce((s, d) => s + d.lines.filter((x) => x.code === l.code).reduce((a, x) => a + x.amountSen, 0), 0), l.code).toBe(l.amountSen);
};

describe('a figure typed for one department', () => {
  test('stands in place of its own figure; the other departments keep theirs and All departments follows', () => {
    const got = month({ 'acc:900-S001': { operation: { amtSen: 700_000 } } });
    expect(got.line('900-S001', 'operation')).toEqual([700_000, 'amount', 500_000]);
    expect(got.line('900-S001', 'ga')).toEqual([200_000, null, 200_000]);
    expect(got.line('900-S001')).toEqual([1_200_000, 'amount', 1_000_000]);
    expect(got.total.totals.expensesSen).toBe(month({}).total.totals.expensesSen + 200_000);
    addsUp(got);
  });

  test("a % is of the month's sales; the line keeps the % as typed", () => {
    const got = month({ 'acc:900-W001': { operation: { bp: 250 } } });
    expect(got.line('900-W001', 'operation')).toEqual([255_000, 'percent', 400_000]);
    expect(got.dept('operation').lines.find((l) => l.code === '900-W001')!.bp).toBe(250);
    expect(got.total.lines.find((l) => l.code === '900-W001')!.bp).toBe(250);
    addsUp(got);
  });

  test('on a department the line has no figure in, on a line with no figure at all, below zero, and zero itself', () => {
    const got = month({
      'acc:900-W001': { ga: { amtSen: 50_000 } }, 'acc:900-N001': { logistics: { amtSen: 9_000 } },
      'acc:590-0000': { ga: { amtSen: -3_000 } }, 'acc:900-S001': { exhibition: { amtSen: 0 } },
    });
    expect(got.line('900-W001', 'ga')).toEqual([50_000, 'amount', 0]);
    expect(got.line('900-W001')).toEqual([450_000, 'amount', 400_000]);
    expect(got.line('900-N001')).toEqual([9_000, 'amount', 0]);
    expect(got.line('590-0000')).toEqual([-3_000, 'amount', 0]);
    expect(got.line('900-S001', 'exhibition')).toEqual([0, 'amount', 300_000]);
    expect(got.total.lines.map((l) => l.code)).toEqual(['590-0000', '900-S001', '900-W001', '900-N001', '950-0000']);
    addsUp(got);
  });

  test("a line Finance keyed on Actual is typed over too, its other departments' parts as they were", () => {
    const got = departmentMonthFigures({ '900-S001': { amtSen: 1_100_000 } }, {}, {}, ACCS, NO_PURCHASES, FAIR, REPLACED, DEPTS, { 'acc:900-S001': { ga: { amtSen: 1 } } });
    const of = (key: string) => got.departments.find((d) => d.key === key)!.lines.find((l) => l.code === '900-S001')!.amountSen;
    expect([of('exhibition'), of('operation'), of('ga')]).toEqual([330_000, 550_000, 1]);
    expect(got.total.lines.find((l) => l.code === '900-S001')!.amountSen).toBe(880_001);
  });

  test('an estimate that is no account: typed for a department, the other part stays', () => {
    const got = month({ 'fig:rebate:S1:sponsor': { exhibition: { bp: 100 } } });
    expect(got.figure('rebate:S1:sponsor', 'exhibition')).toEqual([102_000, 'percent', 25_000]);
    expect(got.figure('rebate:S1:sponsor')).toEqual([177_000, 'percent', 100_000]);
    addsUp(got);
  });

  test('some departments an amount, some a %: All departments says both', () => {
    expect(month({ 'acc:900-S001': { operation: { amtSen: 1 }, ga: { bp: 100 } } }).line('900-S001')).toEqual([300_000 + 1 + 102_000, 'mixed', 1_000_000]);
  });

  test('a line the fairs stand in for, one no longer on the chart and an estimate that is gone are left out', () => {
    const got = month({ 'acc:900-R032': { exhibition: { amtSen: 5 } }, 'acc:900-X999': { ga: { amtSen: 5 } }, 'fig:rebate:S9:sales': { ga: { amtSen: 5 } } });
    expect(got.total).toEqual(month({}).total);
    expect(got.departments).toEqual(month({}).departments);
  });
});

describe('a typed Sales', () => {
  test('moves the cost of goods, the commission, the merchandise and the charges; rental, booth setup and transport stay', () => {
    const got = month({ 'fair:sales': { exhibition: { amtSen: 5_000_000 } } });
    expect(got.fair('sales')).toEqual([5_000_000, 'amount', 10_000_000]);
    expect(got.fair('cogs_matt_sofa')).toEqual([2_000_000, null, 2_000_000]);
    expect(got.fair('commission')).toEqual([650_000, null, 650_000]);
    expect(got.fair('merchandise')).toEqual([100_000, null, 100_000]);
    expect([got.fair('service'), got.fair('rental'), got.fair('setup')].map((x) => x![0])).toEqual([200_000, 800_000, 300_000]);
    expect(got.fair('transport_setup_dismantle', 'setupDismantle')![0]).toBe(150_000);
    expect(got.total.salesSen).toBe(5_200_000);
    expect(got.line('950-0000')).toEqual([104_000, null, 104_000]);
    expect([got.charge('charge:ga', 'ga'), got.charge('charge:operation', 'exhibition'), got.charge('charge:trips', 'logistics')]).toEqual([400_000, -350_000, 40_000]);
    addsUp(got);
  });

  test('a cost typed as well stays as typed, and goes back to the moved one', () => {
    const got = month({ 'fair:sales': { exhibition: { amtSen: 5_000_000 } }, 'fair:cogs_matt_sofa': { exhibition: { amtSen: 1_234_500 } }, 'fair:commission': { exhibition: { bp: 1000 } } });
    expect(got.fair('cogs_matt_sofa')).toEqual([1_234_500, 'amount', 2_000_000]);
    expect(got.fair('commission')).toEqual([520_000, 'percent', 650_000]);
    addsUp(got);
  });

  test("in a month whose fairs have no sales, the last 3 months' shares", () => {
    for (const fair of [null, { month: '2027-08', events: 9, estimated: 0, amounts: {} }]) {
      const got = month({ 'fair:sales': { exhibition: { amtSen: 3_000_000 } } }, fair);
      expect(['cogs_matt_sofa', 'cogs_bedframe', 'cogs_other', 'commission', 'merchandise', 'rental'].map((k) => got.fair(k)![0])).toEqual([900_000, 360_000, 0, 400_000, 60_000, 0]);
      expect(got.charge('charge:ga', 'ga')).toBe(240_000);
      addsUp(got);
    }
  });

  test('the same sales typed moves nothing; service typed moves only the sales each % is of', () => {
    const same = month({ 'fair:sales': { exhibition: { amtSen: 10_000_000 } } });
    expect(same.total.totals).toEqual(month({}).total.totals);
    const service = month({ 'fair:service': { exhibition: { amtSen: 0 } } });
    expect(service.fair('commission')![0]).toBe(1_300_000);
    expect([service.total.salesSen, service.line('950-0000')![0]]).toEqual([10_000_000, 200_000]);
  });

  test('an income line takes no %: one stored is left out', () => {
    expect(month({ 'fair:sales': { exhibition: { bp: 5000 } } }).total).toEqual(month({}).total);
  });
});

describe('typed on All departments', () => {
  test("an account is given out by its 3-month averages, a fairs' line to its own department, an estimate by its own parts", () => {
    expect(shareOut(DEPTS, 'acc:900-S001', { amtSen: 1_000_001 })).toEqual({ exhibition: { amtSen: 300_000 }, operation: { amtSen: 500_001 }, ga: { amtSen: 200_000 } });
    expect(shareOut(DEPTS, 'acc:900-N001', { amtSen: 900 })).toEqual({ logistics: { amtSen: 900 } });
    expect(shareOut(DEPTS, 'acc:900-Z001', { amtSen: 900 })).toEqual({ none: { amtSen: 900 } });
    expect(shareOut(DEPTS, 'fair:rental', { bp: 450 })).toEqual({ exhibition: { bp: 450 } });
    expect(shareOut(DEPTS, 'fair:transport_setup_dismantle', { amtSen: 900 })).toEqual({ setupDismantle: { amtSen: 900 } });
    expect(shareOut({ ...DEPTS, setupDismantle: null }, 'fair:transport_setup_dismantle', { amtSen: 900 })).toEqual({ exhibition: { amtSen: 900 } });
    expect(shareOut(DEPTS, 'fig:rebate:S1:sponsor', { amtSen: 1_000 })).toEqual({ exhibition: { amtSen: 250 }, operation: { amtSen: 750 } });
  });

  test('zero is given out as zero to each of them', () => {
    expect(shareOut(DEPTS, 'acc:900-S001', { amtSen: 0 })).toEqual({ exhibition: { amtSen: 0 }, operation: { amtSen: 0 }, ga: { amtSen: 0 } });
  });

  test('whatever is typed, All departments shows it to the sen and to the %', () => {
    const thirds: ForecastDepartments = { ...DEPTS, lines: { '900-S001': { exhibition: 1, operation: 1, ga: 1 } } };
    const fair: FairMonth = { ...FAIR, amounts: { ...FAIR.amounts, sales: 10_000_001, service: 0 } };
    for (const bp of [1, 45, 1000, 1234, 3333, 4500, 9999, -250]) {
      const typed = { 'acc:900-S001': shareOut(thirds, 'acc:900-S001', { bp }) };
      const got = departmentMonthFigures(LINES, {}, {}, ACCS, NO_PURCHASES, fair, REPLACED, thirds, typed);
      const line = got.total.lines.find((l) => l.code === '900-S001')!;
      const whole = (10_000_001 * bp) / 10_000;
      expect([line.bp, line.amountSen, line.typed], String(bp)).toEqual([bp, Math.sign(whole) * Math.round(Math.abs(whole)), 'percent']);
      expect(got.departments.reduce((s, d) => s + (d.lines.find((l) => l.code === '900-S001')?.amountSen ?? 0), 0)).toBe(line.amountSen);
    }
    for (const amtSen of [1, 2, 100, 987_654_321]) {
      const got = departmentMonthFigures(LINES, {}, {}, ACCS, NO_PURCHASES, fair, REPLACED, thirds, { 'acc:900-S001': shareOut(thirds, 'acc:900-S001', { amtSen }) });
      expect(got.total.lines.find((l) => l.code === '900-S001')!.amountSen).toBe(amtSen);
    }
  });
});

describe('the name of a line', () => {
  test('reads back to what it names, and nothing else does', () => {
    for (const l of FAIR_LINES) expect(lineOfId(LINE_ID.fair(l.key))).toEqual({ kind: 'fair', line: l });
    expect(lineOfId(LINE_ID.account('900-S001'))).toEqual({ kind: 'account', code: '900-S001' });
    expect(lineOfId(LINE_ID.figure('rebate:S1:sponsor'))).toEqual({ kind: 'figure', id: 'rebate:S1:sponsor' });
    for (const id of ['', 'fair', 'fair:', 'fair:nothing', 'acc:', 'total:expenses', 'between:charge:ga', ':x']) expect(lineOfId(id), id).toBeNull();
  });
});

const CO = 1;
const READ = 'scm.payment_voucher.post';
const WRITE = 'scm.payment_voucher.write';
const stored = (over: Row): Row => ({ company_id: CO, month: '2027-01', department: 'ga', line: 'acc:900-S001', amount_sen: null, pct_bp: null, updated_by: 'Finance', ...over });

function harness(perms: readonly string[] = [READ, WRITE], companyId: number | null = CO) {
  const chart = (code: string, name: string, section: string, over: Row = {}): Row => ({
    company_id: CO, account_code: code, account_name: name, account_type: section === 'SALES' ? 'INCOME' : 'EXPENSE', parent_code: null, section, is_active: true,
    department_row: null, logistics_row: null, pms_row: null, ...over,
  });
  const plan = { departments: ['exhibition', 'operation', 'logistics', 'ga'], selling: 'exhibition', folds: { showroom: 'ga' } };
  const tables: Record<string, Row[]> = {
    accounts: [
      chart('500-0001', 'SALES', 'SALES'), chart('900-R032', 'RENTAL - EXHIBITION', 'EXPENSES', { pms_row: 'rental' }),
      chart('900-S001', 'SALARY', 'EXPENSES'), chart('900-O001', 'OLD LINE', 'EXPENSES', { is_active: false }),
    ],
    acc_department_settings: [
      { company_id: CO, plan, charges: { merchandiseBp: 200, merchandise: [], setupDismantle: ['900-T030'] }, supplier_rebates: [{ supplierCode: 'S1', label: 'S1', sponsorBp: 100 }] },
      { company_id: 2, plan: { departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom' } }, charges: null, supplier_rebates: null },
    ],
    acc_logistics_settings: [], acc_item_group_accounts: [],
    acc_forecast_performance: [
      stored({ amount_sen: '125000' }), stored({ department: 'operation', pct_bp: '1250.5000' }), stored({ month: '2027-02', line: 'fair:sales', department: 'exhibition', amount_sen: 0 }),
      stored({ company_id: 2, amount_sen: 999 }),
    ],
  };
  const sb = fakeSb(tables);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, companyId as never);
    c.set('houzsUser' as never, { name: 'Finance', permissions_set: perms } as never);
    await next();
  });
  app.get('/typed', forecastTypedGetHandler as never);
  app.put('/typed', forecastTypedPutHandler as never);
  app.put('/save', (async (c: { req: { json: () => Promise<TypedChange> } }) => saveTyped(c as never, sb as never, CO, 'Finance', await c.req.json())) as never);
  const send = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } }, {});
    return { status: res.status, body: await res.json() as any };
  };
  return { send, rows: () => tables.acc_forecast_performance!.map((r) => [r.company_id, r.month, r.line, r.department, r.amount_sen, r.pct_bp]) };
}

describe('GET /accounting/forecast/performance', () => {
  test("this company's typed figures by month, line and department; the statements' right and a company needed", async () => {
    const r = await harness([READ]).send('GET', '/typed');
    expect(r).toEqual({
      status: 200,
      body: { months: { '2027-01': { 'acc:900-S001': { ga: { amtSen: 125_000 }, operation: { bp: 1250.5 } } }, '2027-02': { 'fair:sales': { exhibition: { amtSen: 0 } } } } },
    });
    expect((await harness([WRITE]).send('GET', '/typed')).status).toBe(403);
    expect((await harness([READ], null).send('GET', '/typed')).status).toBe(409);
  });
});

describe('PUT /accounting/forecast/performance', () => {
  const put = (h: ReturnType<typeof harness>, body: unknown) => h.send('PUT', '/typed', body);
  const typing = (line: string, cells: unknown, m: unknown = '2027-01') => ({ month: m, line, cells });

  test('needs the right to write, and a company that sells at fairs', async () => {
    const body = typing('acc:900-S001', { ga: { amtSen: 1 } });
    expect((await put(harness([READ]), body)).status).toBe(403);
    expect((await put(harness([READ, WRITE], null), body)).status).toBe(409);
    expect((await put(harness([READ, WRITE], 2), body)).body.error).toBe('no_performance_view');
  });

  test('not a month, not a line, nothing typed, not a number, an income line as a % or below zero', async () => {
    const bad: Array<[unknown, RegExp]> = [
      [typing('acc:900-S001', { ga: { amtSen: 1 } }, '2027-13'), /Which month/], [typing('total:expenses', { ga: { amtSen: 1 } }), /not a line/], [typing('acc:900-S001', {}), /Nothing was typed/],
      ...[{}, 'x', 5, { amtSen: 1.5 }, { amtSen: '5' }, { amtSen: 2e12 }, { bp: 1.23456 }, { bp: 2_000_000 }, { bp: 1, amtSen: 1 }, { bp: 1, note: 'x' }]
        .map((cell): [unknown, RegExp] => [typing('acc:900-S001', { ga: cell }), /Enter a number/]),
      [typing('fair:sales', { exhibition: { bp: 100 } }), /Sales takes an amount/], [typing('fair:service', { exhibition: { amtSen: -1 } }), /Service charges takes an amount/],
    ];
    for (const [body, message] of bad) {
      const r = await put(harness(), body);
      expect([r.status, r.body.error], JSON.stringify(body)).toEqual([400, 'bad_cell']);
      expect(r.body.message).toMatch(message);
    }
  });

  test("a department or a line the company does not have, an account in the fairs' lines, a fairs' line for another department", async () => {
    const refused: Array<[string, string, RegExp]> = [
      ['acc:900-S001', 'showroom', /showroom is not a department/], ['acc:900-R032', 'exhibition', /900-R032 is in the fairs' own lines/], ['acc:500-0001', 'exhibition', /fairs' own lines/],
      ['acc:900-O001', 'ga', /900-O001 is not a line/], ['fig:rebate:S9:sponsor', 'ga', /no longer on the forecast/], ['fair:rental', 'ga', /Rental is typed for its own department only/],
      ['fair:transport_setup_dismantle', 'exhibition', /its own department only/],
    ];
    for (const [line, department, message] of refused) {
      const h = harness();
      const r = await put(h, typing(line, { [department]: { amtSen: 1 } }));
      expect([r.status, r.body.error], line).toEqual([400, 'bad_line']);
      expect(r.body.message).toMatch(message);
      expect(h.rows()).toHaveLength(4);
    }
  });

  test('what may be typed, and taking a figure off a line or a department that has gone, reach the write', async () => {
    const ok: Array<[string, Record<string, unknown>]> = [
      ['acc:900-S001', { ga: { amtSen: -5 }, none: { bp: 12.5 }, setupDismantle: null }], ['fair:rental', { exhibition: { bp: 450 } }], ['fair:sales', { exhibition: { amtSen: 0 } }],
      ['fair:transport_setup_dismantle', { setupDismantle: { amtSen: 9 } }], ['fig:rebate:S1:display', { operation: { amtSen: 9 } }],
      ['acc:900-O001', { showroom: null }], ['fig:rebate:S9:sponsor', { ga: null }],
    ];
    for (const [line, cells] of ok) expect((await put(harness(), typing(line, cells))).status, line).toBe(503);
  });

  test("the write: one line's departments put in, changed and taken off together; nothing of another month, line or company", async () => {
    const h = harness();
    const r = await h.send('PUT', '/save', { month: '2027-01', line: 'acc:900-S001', cells: { ga: { bp: 300 }, operation: null, exhibition: { amtSen: 700 } } });
    expect(r).toEqual({ status: 200, body: { month: '2027-01', line: 'acc:900-S001', cells: { exhibition: { amtSen: 700 }, ga: { bp: 300 } } } });
    expect(h.rows()).toEqual([
      [1, '2027-01', 'acc:900-S001', 'ga', null, 300], [1, '2027-02', 'fair:sales', 'exhibition', 0, null],
      [2, '2027-01', 'acc:900-S001', 'ga', 999, null], [1, '2027-01', 'acc:900-S001', 'exhibition', 700, null],
    ]);
    expect((await h.send('PUT', '/save', { month: '2027-01', line: 'acc:900-S001', cells: { ga: null, exhibition: null } })).body.cells).toEqual({});
    expect(h.rows()).toHaveLength(2);
  });
});
