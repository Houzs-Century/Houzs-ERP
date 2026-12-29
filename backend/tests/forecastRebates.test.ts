/* A supplier's rebates on the Forecast P&L's Actual (owner 2026-12-28: they follow the mattresses bought from it in the month,
   not a 3-month average, nor a share of the sales; 「做」). Pinned, with a made-up supplier, terms and figures:
     • a month's rebates are its terms on the goods bought from it: the sponsor rebate, and the sales rebate at the tier its base
       reaches; none on nothing bought;
     • the goods are what is typed for it on the purchase line, or its part of the line; what it bills of accessories is not;
     • its line of other income is the average of the line's other bookings and the month's rebates; a figure typed on the line
       wins; a month with the worked-out figures switched off has none;
     • from the books: the terms as Finance typed them, what each rebate was given on over the 3 finished months, the line its
       notes are on; its own notes of those months out of the average, another supplier's in; another company's never read.
   A department's figures are in forecastActualDepartments.test.ts, the Performance view in forecastDepartments.test.ts, the
   money in cashFlowCollection.test.ts and src/acc's own tests. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { effectiveForecast, type AutoHistory, type AutoInputs, type LineRebate } from '../src/scm/shared/forecast-auto';
import { workRebates, type RebateTerms } from '../src/scm/shared/forecast-rebates';
import { NO_PURCHASES, monthFigures, type ForecastAccount, type ForecastGrid, type SupplierGrid, type SupplierPurchases } from '../src/scm/shared/forecast-pnl';
import { loadLineRebates } from '../src/scm/lib/forecast-line-rebates';
import { parseSupplierRebates } from '../src/scm/lib/supplier-rebates';

const booksRead = vi.fn();
vi.mock('../src/scm/lib/forecast-auto-read', () => ({ readAutoHistory: (...a: unknown[]) => booksRead(...a) }));
const { clearAutoCache, loadAutoInputs } = await import('../src/scm/lib/forecast-auto');

const RULE = {
  supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, namedWords: ['ALPHA'], accessoryWords: ['PILLOW'],
  salesTiers: [{ fromSen: 8_000_000, bp: 200 }, { fromSen: 16_000_000, bp: 400 }, { fromSen: 24_000_000, bp: 600 }], displayDiscountBp: 4000,
};
const TERMS: RebateTerms = { supplierCode: '400-R001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: RULE.salesTiers, sponsorOnBp: 9000, salesOnBp: 8000 };
const INCOME = '591-0000';
const REBATE: LineRebate = { ...TERMS, supplierId: 'sup-r', account: INCOME, goods: ['601-0001'] };

describe("a month's rebates", () => {
  test('the sponsor rebate on its share of the goods, the sales rebate on its own at the tier that share reaches', () => {
    expect(workRebates(TERMS, 20_000_000)).toEqual({
      goodsSen: 20_000_000, sponsorBaseSen: 18_000_000, sponsorSen: 2_160_000, salesBaseSen: 16_000_000, salesBp: 400, salesSen: 640_000,
    });
    expect(workRebates(TERMS, 19_999_998)).toMatchObject({ salesBaseSen: 15_999_998, salesBp: 200, salesSen: 320_000 });
    expect(workRebates(TERMS, 5_000_000)).toMatchObject({ sponsorSen: 540_000, salesBp: 0, salesSen: 0 });
  });

  test('nothing bought, or less than nothing, gives none', () => {
    const none = { goodsSen: 0, sponsorBaseSen: 0, sponsorSen: 0, salesBaseSen: 0, salesBp: 0, salesSen: 0 };
    expect(workRebates(TERMS, 0)).toEqual(none);
    expect(workRebates(TERMS, -5_000_000)).toEqual(none);
  });
});

const ACCS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES OF BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '601-0001', name: 'PURCHASES OF BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true, basis: ['500-0001'] },
  { code: '602-0000', name: 'PURCHASES OF ACCESSORIES', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true },
  { code: INCOME, name: 'SPONSORSHIP', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
];
const MONTH = '2027-01';
const NO_HISTORY: AutoHistory = {
  revenueByOrderMonth: [], ordersByMonth: {}, poolOwedAtStart: {}, lagSen: {}, openBook: { datedSen: {}, undatedSen: 0, receivedNotBookedSen: 0 },
};
/* The line's other bookings come to 1,000.00 a month; the bedding purchases usually take 40% of the sales. */
const inputs = (rebates: LineRebate[]): AutoInputs => ({
  current: MONTH, remainingFraction: 1, window: ['2026-10', '2026-11', '2026-12'], horizon: [MONTH, '2027-02'], history: NO_HISTORY,
  newOrders: {}, newOrdersFrom: 'average', typedSales: {}, profile: { salesWeights: { '500-0001': 1 }, bp: { '601-0001': 4000 }, averageSen: { [INCOME]: 100_000 }, rebates },
});
const SALES = 80_000_000;
const counted = (over: { typed?: ForecastGrid; suppliers?: SupplierGrid; purchases?: SupplierPurchases; autoFill?: Record<string, boolean>; rebates?: LineRebate[] }) =>
  effectiveForecast(
    over.typed ?? { [MONTH]: { '500-0001': { amtSen: SALES } } }, over.autoFill ?? {}, {}, inputs(over.rebates ?? [REBATE]), ACCS, over.suppliers ?? {}, over.purchases ?? NO_PURCHASES,
  );
const typedFor = (cells: SupplierGrid[string][string], line = '601-0001'): SupplierGrid => ({ [MONTH]: { [line]: cells } });

describe('on Actual the rebates follow what is bought from the supplier in the month', () => {
  test("what is typed for it, as a % of the bedding sales: the month's rebates beside the average of the line's other bookings, moving with the sales", () => {
    const suppliers = typedFor({ 'sup-r': { bp: 2500 }, 'sup-x': { bp: 1000 } });
    const got = counted({ suppliers });
    expect(got.rebates[MONTH]).toEqual([{ ...REBATE, ...workRebates(TERMS, 20_000_000), on: '601-0001', lineSen: 2_900_000 }]);
    expect(got.grid[MONTH]![INCOME]).toEqual({ amtSen: 100_000 + 2_160_000 + 640_000 });
    expect(monthFigures(got.grid[MONTH]!, suppliers[MONTH]!, ACCS, NO_PURCHASES).totals.otherIncomeSen).toBe(2_900_000);
    const twice = counted({ suppliers, typed: { [MONTH]: { '500-0001': { amtSen: 2 * SALES } } } });
    expect(twice.grid[MONTH]![INCOME]).toEqual({ amtSen: 100_000 + 4_320_000 + 1_920_000 });
  });

  test("with none typed, its part of the line by what was bought lately; typed at nothing, the line's average alone", () => {
    const purchases: SupplierPurchases = { months: ['2026-10'], lines: { '601-0001': { 'sup-r': { '2026-10': 300 }, 'sup-x': { '2026-10': 100 } } } };
    const got = counted({ purchases });
    expect(got.rebates[MONTH]![0]).toMatchObject({ goodsSen: 24_000_000, sponsorSen: 2_592_000, salesBp: 400, salesSen: 768_000, on: '601-0001' });
    expect(got.grid[MONTH]![INCOME]).toEqual({ amtSen: 3_460_000 });
    const none = counted({ purchases, suppliers: typedFor({ 'sup-r': { amtSen: 0 } }) });
    expect(none.grid[MONTH]![INCOME]).toEqual({ amtSen: 100_000 });
    expect(none.rebates[MONTH]![0]).toMatchObject({ goodsSen: 0, sponsorSen: 0, salesSen: 0 });
  });

  test("another supplier's purchases and its own accessories are not its goods; two suppliers on one line add up", () => {
    const suppliers: SupplierGrid = { [MONTH]: { '601-0001': { 'sup-x': { amtSen: 30_000_000 } }, '602-0000': { 'sup-r': { amtSen: 9_000_000 } } } };
    expect(counted({ suppliers }).grid[MONTH]![INCOME]).toEqual({ amtSen: 100_000 });
    const both = counted({ rebates: [REBATE, { ...REBATE, supplierCode: '400-X001', supplierId: 'sup-x', salesTiers: [] }], suppliers: typedFor({ 'sup-r': { amtSen: 20_000_000 }, 'sup-x': { amtSen: 10_000_000 } }) });
    expect(both.grid[MONTH]![INCOME]).toEqual({ amtSen: 100_000 + 2_800_000 + 1_080_000 });
    expect(both.rebates[MONTH]!.map((r) => [r.supplierId, r.sponsorSen + r.salesSen, r.lineSen])).toEqual([['sup-r', 2_800_000, 3_980_000], ['sup-x', 1_080_000, 3_980_000]]);
  });

  test('a figure typed on the line stays as typed, the rebates still known; a month with the worked-out figures off, or outside them, has none', () => {
    const suppliers = typedFor({ 'sup-r': { bp: 2500 } });
    const own = counted({ suppliers, typed: { [MONTH]: { '500-0001': { amtSen: SALES }, [INCOME]: { amtSen: 5 } } } });
    expect(own.grid[MONTH]![INCOME]).toEqual({ amtSen: 5 });
    expect(own.rebates[MONTH]![0]).toMatchObject({ sponsorSen: 2_160_000, salesSen: 640_000, lineSen: 2_900_000 });
    const past = { '2026-12': { '500-0001': { amtSen: SALES } }, [MONTH]: { '500-0001': { amtSen: SALES } } };
    const off = counted({ typed: past, autoFill: { [MONTH]: false }, suppliers: { ...suppliers, '2026-12': suppliers[MONTH]! } });
    expect([off.grid, Object.keys(off.rebates)]).toEqual([{ ...past, '2027-02': { [INCOME]: { amtSen: 100_000 } } }, ['2027-02']]);
  });

  test('without a supplier that gives rebates the line is its average, as before', () => {
    const got = counted({ rebates: [], suppliers: typedFor({ 'sup-r': { bp: 2500 } }) });
    expect([got.grid[MONTH]![INCOME], got.rebates]).toEqual([{ amtSen: 100_000 }, {}]);
  });
});

/* The supplier's bills over October to December: 440,000.00 of goods, 40,000.00 of them the product the sponsor rebate leaves
   out, and 20,000.00 of accessories; its display note stands for 100,000.00 of display sets. So the sponsor rebate was given on
   400,000.00 / 440,000.00 of the goods and the sales rebate on 360,000.00 / 440,000.00. */
const CO = 1;
const pi = (id: string, date: string, over: Row = {}): Row => ({ id, company_id: CO, supplier_id: 'sup-r', invoice_number: `PI-${id}`, invoice_date: date, status: 'POSTED', ...over });
const item = (id: string, bill: string, code: string, sen: number, over: Row = {}): Row => ({ id, company_id: CO, purchase_invoice_id: bill, item_code: code, material_name: code, description: null, line_total_sen: sen, ...over });
const note = (id: string, date: string, over: Row = {}): Row => ({
  id, company_id: CO, kind: 'SCN', status: 'POSTED', supplier_id: 'sup-r', note_number: `SCN-${id}`, note_date: date, je_no: `JE-${id}`, reason: 'SPONSORSHIP', total_sen: 0, ...over,
});
const noteLine = (id: string, account_code: string, over: Row = {}): Row => ({ id: `l-${id}`, company_id: CO, note_id: id, account_code, amount_sen: 0, ...over });
const gl = (je: string, date: string, account_code: string, credit_sen: number, over: Row = {}): Row => ({
  company_id: CO, line_id: `${je}:${account_code}`, je_no: je, entry_date: date, account_code, debit_sen: 0, credit_sen, posted: true, reversed: false, reversed_by_je: null, ...over,
});
const tables = (more: Record<string, Row[]> = {}): Record<string, Row[]> => ({
  suppliers: [
    { id: 'sup-r', company_id: CO, code: '400-R001' }, { id: 'sup-x', company_id: CO, code: '400-X001' }, { id: 'sup-z', company_id: 2, code: '400-R001' },
  ],
  purchase_invoices: [
    pi('p1', '2026-10-05'), pi('p2', '2026-11-20'), pi('p3', '2026-11-21', { status: 'CANCELLED' }), pi('p4', '2026-12-02', { status: 'DRAFT' }),
    pi('p5', '2026-09-30'), pi('px', '2026-10-05', { supplier_id: 'sup-x' }), pi('pz', '2026-10-05', { company_id: 2, supplier_id: 'sup-z' }),
  ],
  purchase_invoice_items: [
    item('i1', 'p1', 'RC-MAT-K', 20_000_000), item('i2', 'p1', 'RC-ALPHA-Q', 4_000_000), item('i3', 'p1', 'RC-CUSHION', 2_000_000), item('i4', 'p2', 'RC-MAT-K', 20_000_000),
    ...['p3', 'p4', 'p5', 'px'].map((p) => item(`o-${p}`, p, 'RC-MAT-K', 70_000_000)), item('o-pz', 'pz', 'RC-MAT-K', 70_000_000, { company_id: 2 }),
  ],
  mfg_products: [
    { company_id: CO, code: 'RC-MAT-K', category: 'MATTRESS' }, { company_id: CO, code: 'RC-ALPHA-Q', category: 'MATTRESS' }, { company_id: CO, code: 'RC-CUSHION', category: 'ACCESSORY' },
  ],
  ap_invoices: [], ap_invoice_lines: [],
  acc_credit_notes: [
    note('d1', '2026-10-31', { reason: 'DISPLAY DISCOUNT - OCT', total_sen: 4_000_000 }), note('n1', '2026-10-31'), note('n0', '2026-09-30'),
    note('n2', '2026-11-30', { status: 'DRAFT', je_no: null }), note('n3', '2026-12-05', { status: 'CANCELLED' }), note('nx', '2026-11-15', { supplier_id: 'sup-x' }), note('nz', '2026-10-31', { company_id: 2, supplier_id: 'sup-z' }),
  ],
  acc_credit_note_lines: [
    noteLine('d1', '610-0001'), noteLine('n0', INCOME), noteLine('n1', INCOME), noteLine('n2', INCOME), noteLine('n3', '590-0000'), noteLine('nx', INCOME), noteLine('nz', '590-0000', { company_id: 2 }),
  ],
  v_gl_entries: [
    gl('JE-d1', '2026-10-31', '610-0001', 4_000_000), gl('JE-n1', '2026-10-31', INCOME, 2_500_000), gl('JE-n0', '2026-09-30', INCOME, 900_000), gl('JE-nx', '2026-11-15', INCOME, 300_000),
    gl('JE-n1', '2026-10-31', INCOME, 700_000, { line_id: 'gone', reversed: true }), gl('JE-n1', '2026-10-31', INCOME, 800_000, { line_id: 'z', company_id: 2 }),
  ],
  ...more,
});
const WINDOW = { from: '2026-10-01', to: '2026-12-31', months: ['2026-10', '2026-11', '2026-12'] };
const load = (more: Record<string, Row[]> = {}, rules: unknown = [RULE]) => {
  const sb = fakeSb(tables(more));
  return { sb, got: loadLineRebates(sb, CO, { rules: parseSupplierRebates(rules), accounts: ACCS, accessories: ['602-0000'], window: WINDOW }) };
};
const READ: LineRebate = { ...REBATE, sponsorOnBp: (40 / 44) * 10_000, salesOnBp: (36 / 44) * 10_000 };

describe('from the books of the 3 finished months', () => {
  test("the terms, what each rebate was given on, the line its notes are on and its goods' purchase lines; its own posted notes of those months", async () => {
    const got = await load().got;
    expect(got).toEqual({ ok: true, rebates: [{ ...READ, sponsorOnBp: expect.closeTo(READ.sponsorOnBp, 6), salesOnBp: expect.closeTo(READ.salesOnBp, 6) }], drByAccount: { [INCOME]: -2_500_000 } });
    if (!got.ok) return;
    const back = workRebates(got.rebates[0]!, 44_000_000);
    expect([back.sponsorBaseSen, back.salesBaseSen]).toEqual([40_000_000, 36_000_000]);
  });

  test('a note still a draft names the line and books nothing; with no note on other income there is no line to be on', async () => {
    const draftOnly = { acc_credit_notes: [note('n2', '2026-11-30', { status: 'DRAFT', je_no: null })], v_gl_entries: [gl('JE-nx', '2026-11-15', INCOME, 300_000)] };
    expect(await load(draftOnly).got).toMatchObject({ ok: true, rebates: [{ supplierId: 'sup-r', account: INCOME }], drByAccount: {} });
    expect(await load({ acc_credit_notes: [note('d1', '2026-10-31', { reason: 'DISPLAY DISCOUNT - OCT' })] }).got).toEqual({ ok: true, rebates: [], drByAccount: {} });
  });

  test('a rule with a display discount alone is no line of other income: the books keep it in the cost of goods, and nothing is read', async () => {
    const { sb, got } = load({}, [{ ...RULE, sponsorBp: 0, salesTiers: [] }]);
    expect(await got).toEqual({ ok: true, rebates: [], drByAccount: {} });
    expect(sb.reads).toEqual([]);
  });

  test('a read that fails is said, never counted as no rebate', async () => {
    const sb = fakeSb(tables(), { suppliers: ['code'] });
    expect(await loadLineRebates(sb, CO, { rules: parseSupplierRebates([RULE]), accounts: ACCS, accessories: [], window: WINDOW }))
      .toEqual({ ok: false, reason: 'suppliers: column suppliers.code does not exist' });
  });
});

describe('into the worked-out forecast', () => {
  const settings = (supplier_rebates: unknown): Record<string, Row[]> => ({
    acc_department_settings: [
      { company_id: CO, plan: { departments: ['showroom', 'ga'], selling: 'showroom' }, charges: null, supplier_rebates },
      { company_id: 2, plan: null, charges: null, supplier_rebates: null },
    ],
    accounts: [], acc_item_group_accounts: [
      { company_id: CO, group_code: 'MATTRESS', purchase_account: '601-0001' }, { company_id: CO, group_code: 'ACCESSORY', purchase_account: '602-0000' },
    ],
  });
  beforeEach(() => {
    clearAutoCache();
    booksRead.mockReset().mockResolvedValue({ ok: true, history: NO_HISTORY, drByAccount: { '500-0001': -300_000_000, '601-0001': 120_000_000, [INCOME]: -2_800_000 } });
  });

  test("the supplier's own notes are out of the line's average, another supplier's stay in it; a month then follows what is bought", async () => {
    const got = await loadAutoInputs({} as never, fakeSb(tables(settings([RULE]))), CO, ACCS, '2027-01-04');
    expect(got.ok && got.inputs.profile).toMatchObject({ averageSen: { [INCOME]: 100_000 }, rebates: [{ supplierId: 'sup-r', account: INCOME, goods: ['601-0001'] }] });
    if (!got.ok) return;
    const month = effectiveForecast({ [MONTH]: { '500-0001': { amtSen: SALES } } }, {}, {}, got.inputs, ACCS, typedFor({ 'sup-r': { amtSen: 22_000_000 } }), NO_PURCHASES);
    expect(month.rebates[MONTH]![0]).toMatchObject({ sponsorBaseSen: 20_000_000, sponsorSen: 2_400_000, salesBaseSen: 18_000_000, salesSen: 720_000 });
    expect(month.grid[MONTH]![INCOME]).toEqual({ amtSen: 100_000 + 2_400_000 + 720_000 });
  });

  test('a company with no such terms keeps the whole average and reads no bill', async () => {
    const sb = fakeSb(tables(settings(null)));
    const got = await loadAutoInputs({} as never, sb, CO, ACCS, '2027-01-04');
    expect(got.ok && [got.inputs.profile.averageSen[INCOME], got.inputs.profile.rebates]).toEqual([933_333, []]);
    expect(sb.reads.map((r) => r.table)).not.toContain('purchase_invoices');
  });
});
