import { describe, expect, it } from 'vitest';
import {
  addMonthsYm, buildPnlCashLegs, forecastMonths, measuredWindow, monthsBetween, parseTermMonths, rebatesOff, receiptMixOf, spreadSen,
  type CashLeg, type PnlCashInput,
} from './cashflow-pnl-forecast';
import { NO_PURCHASES, monthFigures, type ForecastAccount, type ForecastGrid, type SupplierPurchases } from '../scm/shared/forecast-pnl';
import type { MonthRebate } from '../scm/shared/forecast-auto';
import { ratesOf, type CollectionPlan } from './cashflow-collection';
import { PAYMENT_TERMS } from '../scm/shared/pick-lists';

describe('payment terms', () => {
  it("reads the supplier page's choices and the older free text; blank or anything else is a month later and flagged", () => {
    for (const t of ['COD', 'cash', 'C.O.D.', 'Advance Payment', '50/50', '30/70']) expect(parseTermMonths(t), t).toEqual({ months: 0, flagged: false });
    expect(parseTermMonths('NET 7')).toEqual({ months: 0, flagged: false });
    expect(parseTermMonths('NET 14')).toEqual({ months: 0, flagged: false });
    expect(parseTermMonths('NET 30')).toEqual({ months: 1, flagged: false });
    expect(parseTermMonths('NET30')).toEqual({ months: 1, flagged: false });
    expect(parseTermMonths('NET 45')).toEqual({ months: 2, flagged: false });
    expect(parseTermMonths('NET 60')).toEqual({ months: 2, flagged: false });
    expect(parseTermMonths('NET 90')).toEqual({ months: 3, flagged: false });
    expect(parseTermMonths('30 DAYS')).toEqual({ months: 1, flagged: false });
    expect(parseTermMonths('60 Days')).toEqual({ months: 2, flagged: false });
    expect(parseTermMonths('2 MONTHS')).toEqual({ months: 2, flagged: false });
    for (const t of [null, '', '   ', '30 terms', '+60000000000', 'NET 45 with 2% early discount']) expect(parseTermMonths(t), String(t)).toEqual({ months: 1, flagged: true });
  });

  /* The supplier forms pick a term from this list (owner 2026-11-24), so a term
     added to it that the forecast cannot read would quietly pay a month later. */
  it('reads every term the supplier forms offer', () => {
    expect(PAYMENT_TERMS.length).toBeGreaterThan(0);
    for (const t of PAYMENT_TERMS) expect(parseTermMonths(t).flagged, t).toBe(false);
  });
});

describe('months and mixes', () => {
  it('steps months across a year, measures from the 3 complete months before today', () => {
    expect(addMonthsYm('2026-11', 2)).toBe('2027-01');
    expect(addMonthsYm('2026-01', -1)).toBe('2025-12');
    expect(monthsBetween('2026-10', '2027-01')).toBe(3);
    expect(monthsBetween('2026-10', '2026-09')).toBe(-1);
    expect(measuredWindow('2026-11-24')).toEqual({ from: '2026-08-01', to: '2026-10-31' });
    expect(measuredWindow('2027-02-03')).toEqual({ from: '2026-11-01', to: '2027-01-31' });
  });

  it('a receipts mix keeps Deposit and Settlement apart; money before the order month counts in it; nothing to go by is all a deposit in the order month', () => {
    expect(receiptMixOf([
      { kind: 'DEP', months: 0, sen: 600 }, { kind: 'BAL', months: 1, sen: 300 }, { kind: 'BAL', months: 0, sen: 50 }, { kind: 'DEP', months: -1, sen: 50 }, { kind: 'BAL', months: 2, sen: 0 },
    ])).toEqual([{ kind: 'DEP', months: 0, weight: 650 }, { kind: 'BAL', months: 0, weight: 50 }, { kind: 'BAL', months: 1, weight: 300 }]);
    expect(receiptMixOf([])).toEqual([{ kind: 'DEP', months: 0, weight: 1 }]);
  });

  it('a spread in whole sen adds back to the amount exactly, a negative one too', () => {
    const parts = spreadSen(1001, [{ months: 0, weight: 1 }, { months: 1, weight: 1 }, { months: 2, weight: 1 }]);
    expect(parts.map((p) => p.sen)).toEqual([334, 334, 333]);
    expect(spreadSen(-1001, [{ months: 0, weight: 1 }, { months: 1, weight: 1 }, { months: 2, weight: 1 }]).reduce((s, p) => s + p.sen, 0)).toBe(-1001);
    expect(spreadSen(0, [{ months: 0, weight: 1 }])).toEqual([]);
  });
});

const ACC: ForecastAccount[] = [
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '520-0000', name: 'DISCOUNT ALLOWED', section: 'SALES ADJUSTMENTS', type: 'INCOME' },
  { code: '601-0003', name: 'PURCHASE OF SOFA', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true },
  { code: '601-0001', name: 'PURCHASES OF BEDDING', section: 'COST OF GOODS SOLD', type: 'EXPENSE', purchase: true },
  { code: '615-0000', name: 'CARRIAGE INWARDS', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '619-0000', name: 'COST OF PURCHASE BASED ON DEPOSIT (34%)', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '620-0001', name: 'STOCKS AT THE END OF YEAR - CUSTOMER', section: 'COST OF GOODS SOLD', type: 'EXPENSE' },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '900-S100', name: 'STAFF SALARIES & OVERTIME', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-R001', name: 'RENTAL', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '900-D001', name: 'DEPRECIATION OF FURNITURE', section: 'EXPENSES', type: 'EXPENSE' },
  { code: '950-0000', name: 'TAXATION', section: 'TAXATION', type: 'EXPENSE' },
];
const TERMS: Record<string, string | null> = { 'sup-a': 'NET 30', 'sup-b': null, 'sup-c': 'COD', 'sup-d': 'NET 60' };
const input = (o: Partial<PnlCashInput> = {}): PnlCashInput => ({
  grid: {}, suppliers: {}, purchases: NO_PURCHASES, timedSales: {}, rebates: {}, accounts: ACC, arCode: '300-0000',
  receiptMix: [{ kind: 'DEP', months: 0, weight: 60 }, { kind: 'BAL', months: 1, weight: 40 }],
  supplierTerm: (id) => parseTermMonths(TERMS[id] ?? null),
  supplierName: (id) => `Supplier ${id.slice(4).toUpperCase()}`,
  supplierCode: (id) => `400-${id.slice(4).toUpperCase()}001`,
  salaryCodes: new Set(['900-S100']),
  neverPaidCodes: new Set(['619-0000']),
  collection: null,
  ...o,
});
const brief = (legs: CashLeg[]) => legs.map((l) => [l.ym, l.flow, l.key, l.sen]).sort((a, b) => String(a.join()).localeCompare(String(b.join())));

describe('the Forecast P&L as cash', () => {
  it('sales arrive by the receipts mix, each part a Deposit or a Settlement on the debtor control; a discount reduces them', () => {
    const r = buildPnlCashLegs(input({ grid: { '2026-12': { '500-0003': { amtSen: 10_100_000 }, '520-0000': { amtSen: -100_000 } } } }));
    expect(brief(r.legs)).toEqual([
      ['2026-12', 'in', '300-0000:DEP:FC', 6_000_000],
      ['2027-01', 'in', '300-0000:BAL:FC', 4_000_000],
    ]);
    expect(r.legs[0]).toMatchObject({ code: '300-0000', group: { id: 'DEP', label: 'Deposit' }, party: 'Forecast sales', who: { kind: 'customer', code: 'FC' }, fromYm: '2026-12' });
    expect(r.legs[1]).toMatchObject({ group: { id: 'BAL', label: 'Settlement' } });
  });

  it('a month whose sales are worked out from the orders brings its deposits and its balances in that month, not by the receipts mix', () => {
    const r = buildPnlCashLegs(input({
      grid: { '2026-12': { '500-0003': { amtSen: 10_100_000 }, '520-0000': { amtSen: -100_000 } }, '2027-01': { '500-0003': { amtSen: 3_000_000 } } },
      timedSales: { '2026-12': { depositSen: 7_000_000, balanceSen: 3_000_000 } },
    }));
    expect(brief(r.legs)).toEqual([
      ['2026-12', 'in', '300-0000:BAL:FC', 3_000_000],
      ['2026-12', 'in', '300-0000:DEP:FC', 7_000_000],
      ['2027-01', 'in', '300-0000:DEP:FC', 1_800_000],
      ['2027-02', 'in', '300-0000:BAL:FC', 1_200_000],
    ]);
    expect(r.legs.find((l) => l.fromYm === '2026-12' && l.group?.id === 'DEP')!.note).toBe("Dec 2026 Forecast P&L sales · deposit · deposits on the month's new orders");
  });

  it("a purchase split by supplier pays each after its own term; Other a month later; a supplier with no term a month later, and named", () => {
    const r = buildPnlCashLegs(input({
      grid: { '2026-12': { '500-0003': { amtSen: 10_000_000 }, '601-0003': { bp: 5500 } } },
      suppliers: { '2026-12': { '601-0003': { 'sup-a': { amtSen: 3_000_000 }, 'sup-b': { bp: 1000 }, 'sup-c': { amtSen: 500_000 }, 'sup-d': { amtSen: 200_000 }, other: { amtSen: 100_000 } } } },
      receiptMix: [{ kind: 'DEP', months: 0, weight: 1 }],
    }));
    const out = r.legs.filter((l) => l.flow === 'out');
    expect(out.map((l) => [l.ym, l.key, l.sen, l.party])).toEqual([
      ['2027-01', '601-0003', 3_000_000, 'Supplier A'],
      ['2027-01', '601-0003', 1_000_000, 'Supplier B'],
      ['2026-12', '601-0003', 500_000, 'Supplier C'],
      ['2027-02', '601-0003', 200_000, 'Supplier D'],
      ['2027-01', '601-0003', 100_000, 'Other (new suppliers)'],
    ]);
    expect(out.map((l) => l.who)).toEqual([...['400-A001', '400-B001', '400-C001', '400-D001'].map((code) => ({ kind: 'supplier', code })), { kind: 'supplier', code: 'NEW' }]);
    expect(out.reduce((s, l) => s + l.sen, 0)).toBe(4_800_000);
    expect(r.flagged).toEqual(['sup-b']);
    expect(out[0]!.note).toBe('Dec 2026 Forecast P&L · paid a month later');
    expect(out[1]!.note).toBe('Dec 2026 Forecast P&L · paid a month later (no payment term set)');
    expect(out[3]!.note).toBe('Dec 2026 Forecast P&L · paid 2 months later');
  });

  /* Owner 2026-12-21: 「要，自动填」. */
  const BOUGHT: SupplierPurchases = {
    months: ['2026-09', '2026-10', '2026-11'],
    lines: { '601-0001': { 'sup-b': { '2026-10': 100 }, 'sup-c': { '2026-09': 50, '2026-11': 50 }, 'sup-d': { '2026-11': 200 } } },
  };

  it('a purchase nobody split pays each supplier its part, by what was bought from each lately, after its own term; the parts are the line', () => {
    const r = buildPnlCashLegs(input({ grid: { '2026-12': { '601-0001': { amtSen: 1_000_001 } } }, purchases: BOUGHT }));
    expect(r.legs.map((l) => [l.ym, l.key, l.sen, l.party, l.who?.code])).toEqual([
      ['2027-01', '601-0001', 250_000, 'Supplier B', '400-B001'],
      ['2026-12', '601-0001', 250_000, 'Supplier C', '400-C001'],
      ['2027-02', '601-0001', 500_001, 'Supplier D', '400-D001'],
    ]);
    expect(r.legs.map((l) => l.note)).toEqual([
      'Dec 2026 Forecast P&L · its part by the last 3 months of purchases · paid a month later (no payment term set)',
      'Dec 2026 Forecast P&L · its part by the last 3 months of purchases · paid the same month',
      'Dec 2026 Forecast P&L · its part by the last 3 months of purchases · paid 2 months later',
    ]);
    expect(r.flagged).toEqual(['sup-b']);
  });

  it('one supplier typed on it pays what is typed, the others their part', () => {
    const r = buildPnlCashLegs(input({
      grid: { '2026-12': { '601-0001': { amtSen: 1_000_000 } } }, purchases: BOUGHT, suppliers: { '2026-12': { '601-0001': { 'sup-d': { amtSen: 700_000 } } } },
    }));
    expect(r.legs.map((l) => [l.ym, l.party, l.sen])).toEqual([['2027-01', 'Supplier B', 250_000], ['2026-12', 'Supplier C', 250_000], ['2027-02', 'Supplier D', 700_000]]);
  });

  it('a purchase line nobody billed lately is paid a month later, no one\'s', () => {
    const r = buildPnlCashLegs(input({ grid: { '2026-12': { '601-0003': { amtSen: 90_000 } } }, purchases: BOUGHT }));
    expect(r.legs).toMatchObject([{ ym: '2027-01', key: '601-0003', sen: 90_000, party: 'PURCHASE OF SOFA', who: null, note: 'Dec 2026 Forecast P&L · paid a month later (no supplier billed it in the last 3 months)' }]);
    expect(r.flagged).toEqual([]);
  });

  it('salaries the month after; other income in, carriage, rent and tax out in their month; depreciation and stock left out and named', () => {
    const r = buildPnlCashLegs(input({
      grid: { '2026-12': {
        '900-S100': { amtSen: 2_000_000 }, '900-R001': { amtSen: 500_000 }, '590-0000': { amtSen: 80_000 }, '615-0000': { amtSen: 30_000 },
        '950-0000': { amtSen: 120_000 }, '900-D001': { amtSen: 70_000 }, '620-0001': { amtSen: -900_000 },
      } },
    }));
    expect(brief(r.legs)).toEqual([
      ['2026-12', 'in', '590-0000', 80_000],
      ['2026-12', 'out', '615-0000', 30_000],
      ['2026-12', 'out', '900-R001', 500_000],
      ['2026-12', 'out', '950-0000', 120_000],
      ['2027-01', 'out', '900-S100', 2_000_000],
    ]);
    expect(r.nonCash).toEqual([{ code: '620-0001', name: 'STOCKS AT THE END OF YEAR - CUSTOMER' }, { code: '900-D001', name: 'DEPRECIATION OF FURNITURE' }]);
    expect(r.legs.find((l) => l.key === '900-S100')!.note).toBe('Dec 2026 Forecast P&L · paid the month after');
  });

  /* Owner 2026-12-24: 「拿掉」. */
  it('the deposit cost, which the books accrue and never pay, moves no money however it is typed; left out and named', () => {
    const lines = { '500-0003': { amtSen: 10_000_000 }, '900-R001': { amtSen: 500_000 } };
    const without = buildPnlCashLegs(input({ grid: { '2026-12': lines } }));
    expect(without.nonCash).toEqual([]);
    for (const cell of [{ amtSen: 70_000 }, { amtSen: -70_000 }, { bp: 340 }]) {
      const r = buildPnlCashLegs(input({ grid: { '2026-12': { ...lines, '619-0000': cell } } }));
      expect(r.legs, JSON.stringify(cell)).toEqual(without.legs);
      expect(r.nonCash).toEqual([{ code: '619-0000', name: 'COST OF PURCHASE BASED ON DEPOSIT (34%)' }]);
    }
  });

  /* Owner 2026-12-28. Supplier D's rebates on 5,000.00 of bedding are 620.00, on a line of other income whose other bookings
     come to 800.00 a month. */
  const REBATE: MonthRebate = {
    supplierCode: '400-D001', label: 'REBATE CO', sponsorBp: 1200, salesTiers: [{ fromSen: 300_000, bp: 200 }], sponsorOnBp: 9000, salesOnBp: 8000,
    supplierId: 'sup-d', account: '590-0000', goods: ['601-0001'],
    goodsSen: 500_000, sponsorBaseSen: 450_000, sponsorSen: 54_000, salesBaseSen: 400_000, salesBp: 200, salesSen: 8_000, on: '601-0001', lineSen: 142_000,
  };
  const month = (income: number, over: Partial<MonthRebate> = {}) => buildPnlCashLegs(input({
    grid: { '2026-12': { '590-0000': { amtSen: income } } }, suppliers: { '2026-12': { '601-0001': { 'sup-d': { amtSen: 500_000 } } } }, rebates: { '2026-12': [{ ...REBATE, ...over }] },
  }));

  it("a supplier's rebates in a line of other income are never received: the rest of the line comes in, and the supplier is paid that much less when the month's purchases are", () => {
    const r = month(142_000);
    expect(r.legs.map((l) => [l.ym, l.flow, l.key, l.sen, l.party])).toEqual([
      ['2027-02', 'out', '601-0001', 500_000, 'Supplier D'],
      ['2026-12', 'in', '590-0000', 80_000, 'RENT RECEIVED'],
      ['2027-02', 'out', '601-0001', -62_000, 'Supplier D'],
    ]);
    expect(r.legs[2]).toMatchObject({ fromYm: '2026-12', source: 'pnl', code: '601-0001', name: 'PURCHASES OF BEDDING', who: { kind: 'supplier', code: '400-D001' }, note: "Dec 2026 Forecast P&L · REBATE CO's rebates, off what it is paid 2 months later" });
    expect(month(142_000, { supplierId: 'sup-c' }).legs[2]).toMatchObject({ ym: '2026-12', note: "Dec 2026 Forecast P&L · REBATE CO's rebates, off what it is paid the same month" });
  });

  it('a figure typed on the line carries the rebates at their share of it; typed at nothing, or with nothing bought, none come off', () => {
    const off = (r: ReturnType<typeof month>) => r.legs.slice(1).map((l) => [l.flow, l.key, l.sen]);
    expect(off(month(71_000))).toEqual([['in', '590-0000', 40_000], ['out', '601-0001', -31_000]]);
    expect(off(month(0))).toEqual([]);
    const nothingBought = { goodsSen: 0, sponsorBaseSen: 0, sponsorSen: 0, salesBaseSen: 0, salesBp: 0, salesSen: 0, on: null };
    expect(off(month(80_000, { ...nothingBought, lineSen: 80_000 }))).toEqual([['in', '590-0000', 80_000]]);
    const grid: ForecastGrid[string] = { '590-0000': { amtSen: 9_000 } };
    expect(rebatesOff(monthFigures(grid, {}, ACC, NO_PURCHASES).lines, [{ ...REBATE, ...nothingBought, lineSen: 0 }])).toEqual([]);
  });

  it('a month with nothing keyed moves no money', () => {
    expect(buildPnlCashLegs(input({ grid: { '2026-12': {} } }))).toEqual({ legs: [], nonCash: [], flagged: [], collected: [] });
  });
});

describe('the months a forecast column covers', () => {
  const leg = (ym: string): CashLeg => ({ ym, fromYm: '2026-11', ref: null, source: 'pnl', flow: 'out', code: 'x', key: 'x', name: 'x', sen: 1, party: 'x', who: null, note: 'x' });
  it("the range; reaching the current month, every later month the money reaches, a year at most", () => {
    expect(forecastMonths('2026-09', '2026-11', '2026-11', [leg('2027-02'), leg('2026-10'), leg('2028-01')])).toEqual([
      { month: '2026-09', future: false }, { month: '2026-10', future: false }, { month: '2026-11', future: false },
      { month: '2026-12', future: true }, { month: '2027-01', future: true }, { month: '2027-02', future: true },
    ]);
    expect(forecastMonths('2026-08', '2026-09', '2026-11', [leg('2027-02')]).map((m) => m.month)).toEqual(['2026-08', '2026-09']);
    expect(forecastMonths('2026-11', '2026-11', '2026-11', [])).toEqual([{ month: '2026-11', future: false }]);
  });
});

/* Owner 2026-12-22: his model — deposits are the month's new orders times the deposit rate, settlements the month's
   Forecast P&L sales times the settlement rate, both in the month; the fairs' costs from the Performance view, each paid
   as Finance pays it (「照各自习惯」). Before the current month nothing changes. Made-up figures. */
describe('from the current month on, the collection plan', () => {
  const measured = { depositBp: 6360, settlementBp: 3400 };
  const plan = (o: Partial<CollectionPlan> = {}): CollectionPlan => ({
    from: '2026-12',
    newOrders: { '2026-12': 2_000_000, '2027-01': 1_000_000 },
    salesAsOrders: new Set(),
    rates: (m) => ratesOf(m, { '2027-01': { depositBp: 5000, settlementBp: null } }, measured),
    fairs: null,
    ...o,
  });
  const sales = (sen: number) => ({ '500-0003': { amtSen: sen } });

  it("brings the deposits in as new orders times the deposit rate and the settlements as Forecast P&L sales times the settlement rate, in the month; a typed rate wins; before the plan's month, and a month with no new orders, by the receipts mix", () => {
    const r = buildPnlCashLegs(input({
      grid: { '2026-11': sales(1_000_000), '2026-12': sales(3_000_000), '2027-01': sales(2_000_000), '2027-02': sales(500_000) },
      collection: plan(),
    }));
    expect(brief(r.legs)).toEqual([
      ['2026-11', 'in', '300-0000:DEP:FC', 600_000],
      ['2026-12', 'in', '300-0000:BAL:FC', 1_020_000],
      ['2026-12', 'in', '300-0000:BAL:FC', 400_000],
      ['2026-12', 'in', '300-0000:DEP:FC', 1_272_000],
      ['2027-01', 'in', '300-0000:BAL:FC', 680_000],
      ['2027-01', 'in', '300-0000:DEP:FC', 500_000],
      ['2027-02', 'in', '300-0000:DEP:FC', 300_000],
      ['2027-03', 'in', '300-0000:BAL:FC', 200_000],
    ]);
    expect(r.collected).toEqual([
      { month: '2026-12', newOrdersSen: 2_000_000, onTypedSales: false, depositBp: 6360, depositTyped: false, depositSen: 1_272_000, salesSen: 3_000_000, settlementBp: 3400, settlementTyped: false, settlementSen: 1_020_000 },
      { month: '2027-01', newOrdersSen: 1_000_000, onTypedSales: false, depositBp: 5000, depositTyped: true, depositSen: 500_000, salesSen: 2_000_000, settlementBp: 3400, settlementTyped: false, settlementSen: 680_000 },
    ]);
    const note = (ym: string, kind: string) => r.legs.find((l) => l.fromYm === ym && l.group?.id === kind)!.note;
    expect(note('2026-12', 'DEP')).toBe("Dec 2026 Forecast P&L sales · deposit · 63.6% of the month's new orders");
    expect(note('2027-01', 'DEP')).toBe("Jan 2027 Forecast P&L sales · deposit · 50.0% (typed) of the month's new orders");
    expect(note('2027-01', 'BAL')).toBe("Jan 2027 Forecast P&L sales · settlement · 34.0% of the month's Forecast P&L sales");
  });

  it("stands a month's deposits on its typed sales when the plan says so (owner 2026-12-22: 「有的话就跟着手打这些」)", () => {
    const r = buildPnlCashLegs(input({ grid: { '2026-12': sales(3_000_000), '2027-01': sales(2_000_000) }, collection: plan({ salesAsOrders: new Set(['2026-12']) }) }));
    expect(r.collected.map((c) => [c.month, c.newOrdersSen, c.onTypedSales, c.depositSen, c.settlementSen])).toEqual([
      ['2026-12', 3_000_000, true, 1_908_000, 1_020_000],
      ['2027-01', 1_000_000, false, 500_000, 680_000],
    ]);
    expect(r.legs.find((l) => l.fromYm === '2026-12' && l.group?.id === 'DEP')!.note)
      .toBe("Dec 2026 Forecast P&L sales · deposit · 63.6% of the month's typed sales, as its new orders");
  });

  it('keeps the receipts mix in a month with no rate to go by', () => {
    const r = buildPnlCashLegs(input({ grid: { '2026-12': sales(1_000_000) }, collection: plan({ rates: (m) => ratesOf(m, {}, { depositBp: null, settlementBp: 3400 }) }) }));
    expect(brief(r.legs)).toEqual([['2026-12', 'in', '300-0000:DEP:FC', 600_000], ['2027-01', 'in', '300-0000:BAL:FC', 400_000]]);
    expect(r.collected).toEqual([]);
  });

  const FAIR_ACC: ForecastAccount[] = [
    ...ACC,
    { code: '900-R031', name: 'RENTAL - ROADSHOW', section: 'EXPENSES', type: 'EXPENSE' },
    { code: '900-R032', name: 'RENTAL - EXHIBITION', section: 'EXPENSES', type: 'EXPENSE' },
    { code: '900-C003', name: 'COMMISSION ( EVENT )', section: 'EXPENSES', type: 'EXPENSE' },
    { code: '900-B003', name: 'BOOTH SET UP', section: 'EXPENSES', type: 'EXPENSE' },
  ];
  const fairs = {
    through: '2027-01',
    months: { '2026-12': { rental: 300_000, commission: 100_000, setup: 50_000 }, '2027-01': { rental: 200_000 } },
    accounts: {
      rental: [{ code: '900-R031', name: 'RENTAL - ROADSHOW' }, { code: '900-R032', name: 'RENTAL - EXHIBITION' }],
      commission: [{ code: '900-C003', name: 'COMMISSION ( EVENT )' }],
      setup: [{ code: '900-B003', name: 'BOOTH SET UP' }],
    },
  };

  it("pays the fairs' costs from the Performance view, rental in the fair's month, commission a month later, booth setup two months later, in place of the Forecast P&L lines they stand for", () => {
    const r = buildPnlCashLegs(input({
      accounts: FAIR_ACC,
      grid: {
        '2026-11': { '900-R032': { amtSen: 100 }, '900-C003': { amtSen: 40 } },
        '2026-12': { '900-R031': { amtSen: 10_000 }, '900-R032': { amtSen: 90_000 }, '900-C003': { amtSen: 20_000 }, '900-B003': { amtSen: 30_000 }, '900-R001': { amtSen: 5_000 } },
        '2027-01': {},
        '2027-02': { '900-R032': { amtSen: 70_000 } },
      },
      collection: plan({ fairs }),
    }));
    const out = r.legs.filter((l) => l.flow === 'out');
    expect(brief(out)).toEqual([
      ['2026-11', 'out', '900-C003', 40],
      ['2026-11', 'out', '900-R032', 100],
      ['2026-12', 'out', '900-R001', 5_000],
      ['2026-12', 'out', '900-R032', 300_000],
      ['2027-01', 'out', '900-C003', 100_000],
      ['2027-01', 'out', '900-R031', 200_000],
      ['2027-02', 'out', '900-B003', 50_000],
      ['2027-02', 'out', '900-R032', 70_000],
    ]);
    expect(out.find((l) => l.key === '900-B003')).toMatchObject({
      fromYm: '2026-12', source: 'pnl', name: 'BOOTH SET UP', note: 'Dec 2026 fairs, Forecast Performance · Booth setup · paid 2 months later',
    });
    expect(out.find((l) => l.key === '900-C003' && l.fromYm === '2026-12')!.note).toBe('Dec 2026 fairs, Forecast Performance · Commission · paid a month later');
  });

  it('leaves the Forecast P&L lines alone with no fairs to go by', () => {
    const r = buildPnlCashLegs(input({ accounts: FAIR_ACC, grid: { '2026-12': { '900-R032': { amtSen: 90_000 } } }, collection: plan() }));
    expect(brief(r.legs.filter((l) => l.flow === 'out'))).toEqual([['2026-12', 'out', '900-R032', 90_000]]);
  });
});
