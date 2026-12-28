import { describe, expect, test } from 'vitest';
import type { CashLeg } from './cashflow-pnl-forecast';
import { openTfDues, type TfDue } from './tf-due';
import { defaultRateBp, interestOf, isFacilityAccount, lenderOf, openDraws, repayYm, supplierDues, tfPlan, type FacilityLine } from './trade-finance-forecast';

describe('the facility and its draws', () => {
  test('a liability named TRADE FINANCE, not its bank account; the lender from the name', () => {
    expect(isFacilityAccount({ name: 'TRADE FINANCE - SAMPLE BANK', type: 'LIABILITY', money: false })).toBe(true);
    expect(isFacilityAccount({ name: 'CASH AT BANK - SAMPLE BANK (TRADE FINANCE)', type: 'ASSET', money: true })).toBe(false);
    expect(isFacilityAccount({ name: 'LOAN - SAMPLE BANK', type: 'LIABILITY', money: false })).toBe(false);
    expect(lenderOf('TRADE FINANCE - SAMPLE BANK')).toBe('SAMPLE BANK');
    expect(lenderOf('TRADE FINANCE')).toBe('TRADE FINANCE');
  });

  test('the repayments that match no draw pay the oldest draws first; the rate is the last six repayments’ interest over principal', () => {
    expect(openDraws([
      { date: '2026-08-31', debitSen: 0, creditSen: 100 },
      { date: '2026-09-14', debitSen: 0, creditSen: 200 },
      { date: '2026-10-20', debitSen: 150, creditSen: 0 },
      { date: '2026-11-05', debitSen: 0, creditSen: 50 },
    ], [], 60)).toEqual([{ date: '2026-09-14', sen: 150, due: null }, { date: '2026-11-05', sen: 50, due: null }]);
    const rep = (date: string, principalSen: number, interestSen: number) => ({ date, principalSen, interestSen });
    expect(defaultRateBp([rep('2026-01-01', 100, 50), ...['02', '03', '04', '05', '06'].map((m) => rep(`2026-${m}-01`, 10_000, 100)), rep('2026-07-01', 10_000, 200), rep('2026-08-01', 10_000, 0)])).toBe(117);
    expect(defaultRateBp([])).toBe(0);
    expect(repayYm('2026-11', 60)).toBe('2027-01');
    expect(repayYm('2026-11', 90)).toBe('2027-02');
    expect(interestOf(900_000, 67)).toBe(6_030);
  });
});

/* Owner 2026-12-21: a draw whose voucher has a due date typed is repaid on it, with the interest typed there. */
describe('the draws with a due date typed on their voucher', () => {
  const draw = (date: string, creditSen: number): FacilityLine => ({ date, debitSen: 0, creditSen });
  const repayment = (date: string, debitSen: number): FacilityLine => ({ date, debitSen, creditSen: 0 });
  const voucher = (pvNumber: string, voucherDate: string, dueDate: string, amountSen: number, interestSen: number | null = null): TfDue =>
    ({ pvId: pvNumber, pvNumber, payee: 'Supplier A', paidFrom: '310-0100', voucherDate, dueDate, amountSen, interestSen });
  const TODAY = '2026-12-24';
  const open = (lines: FacilityLine[], vouchers: TfDue[]) =>
    openDraws(lines, openTfDues(vouchers, lines.map((l) => ({ date: l.date, amountSen: l.debitSen, ref: '' })), TODAY), 60);
  const brief = (lines: FacilityLine[], vouchers: TfDue[]) => open(lines, vouchers).map((d) => `${d.date} ${d.sen} ${d.due ? `${d.due.pvNumber} ${d.due.date}` : 'tenor'}`);
  const balance = (lines: FacilityLine[]) => lines.reduce((s, l) => s + l.creditSen - l.debitSen, 0);

  test('each voucher takes the draw of its own amount, the nearest by date; a draw no voucher names stays on the tenor', () => {
    expect(open(
      [draw('2026-07-01', 500), repayment('2026-08-30', 500), draw('2026-11-03', 500), draw('2026-11-20', 700)],
      [voucher('PV-A', '2026-11-06', '2027-01-21', 500, 9)],
    )).toEqual([
      { date: '2026-11-03', sen: 500, due: { date: '2027-01-21', interestSen: 9, pvNumber: 'PV-A' } },
      { date: '2026-11-20', sen: 700, due: null },
    ]);
  });

  test('a later draw repaid before an older one: the older one stays owed on its own date', () => {
    const lines = [draw('2026-11-03', 900), draw('2026-11-06', 300), draw('2026-11-17', 400), repayment('2026-12-24', 300)];
    const vouchers = [voucher('PV-A', '2026-11-03', '2027-01-21', 900), voucher('PV-B', '2026-11-06', '2026-12-24', 300), voucher('PV-C', '2026-11-17', '2027-01-08', 400)];
    expect(brief(lines, vouchers)).toEqual(['2026-11-03 900 PV-A 2027-01-21', '2026-11-17 400 PV-C 2027-01-08']);
  });

  test('a draw with no date typed, repaid out of turn, is the one that goes', () => {
    const lines = [draw('2026-11-03', 900), draw('2026-11-06', 300), repayment('2026-12-20', 300)];
    expect(brief(lines, [])).toEqual(['2026-11-03 900 tenor']);
  });

  const VOUCHERS = [voucher('PV-A', '2026-10-09', '2027-01-08', 500), voucher('PV-B', '2026-10-30', '2026-12-29', 900), voucher('PV-C', '2026-11-27', '2026-12-24', 200)];
  const OVERPAID = [draw('2026-10-28', 500), draw('2026-10-30', 900), repayment('2026-11-02', 390), draw('2026-11-27', 200), draw('2026-12-23', 600)];

  test('a repayment of no draw’s amount comes off the soonest due made by then, never one drawn after it while an older one is owed; the draws add up to the balance', () => {
    expect(brief(OVERPAID, VOUCHERS)).toEqual(['2026-10-28 500 PV-A 2027-01-08', '2026-10-30 510 PV-B 2026-12-29', '2026-11-27 200 PV-C 2026-12-24', '2026-12-23 600 tenor']);
    expect(open(OVERPAID, VOUCHERS).reduce((s, d) => s + d.sen, 0)).toBe(balance(OVERPAID));
  });

  test('with the older draws repaid since, what was overpaid comes off the soonest due that is left; the draws add up to the balance', () => {
    const lines = [...OVERPAID, repayment('2026-12-24', 500), repayment('2026-12-24', 900)];
    expect(brief(lines, VOUCHERS)).toEqual(['2026-12-23 410 tenor']);
    expect(open(lines, VOUCHERS).reduce((s, d) => s + d.sen, 0)).toBe(balance(lines));
  });

  test('two draws of one amount, one repaid: the one whose voucher is due nearest the repayment is gone', () => {
    const lines = [draw('2026-09-01', 500), draw('2026-11-01', 500), repayment('2026-12-01', 500)];
    const vouchers = [voucher('PV-A', '2026-09-01', '2027-01-15', 500), voucher('PV-B', '2026-11-01', '2026-12-01', 500)];
    expect(brief(lines, vouchers)).toEqual(['2026-09-01 500 PV-A 2027-01-15']);
  });
});

describe('the plan', () => {
  test("a chosen supplier's dues: an owed bill in its month, a past one in the current month; Forecast P&L figures from the current month on; a year at most", () => {
    expect(supplierDues({
      currentYm: '2026-11', lastYm: '2027-10', chosen: new Set(['A']),
      bills: [{ supplierId: 'A', ym: '2026-09', sen: 10 }, { supplierId: 'A', ym: '2026-12', sen: 20 }, { supplierId: 'B', ym: '2026-12', sen: 99 }, { supplierId: 'A', ym: '2028-01', sen: 5 }],
      forecast: [{ supplierId: 'A', ym: '2026-12', sen: 30 }, { supplierId: 'A', ym: '2026-10', sen: 7 }],
    })).toEqual({ A: { '2026-11': { billSen: 10, forecastSen: 0 }, '2026-12': { billSen: 20, forecastSen: 30 } } });
  });

  test("a supplier's rebate comes off its dues of the month, so less is drawn for it", () => {
    const dues = supplierDues({
      currentYm: '2026-11', lastYm: '2027-10', chosen: new Set(['A']), bills: [{ supplierId: 'A', ym: '2026-12', sen: 20_000 }, { supplierId: 'A', ym: '2027-01', sen: -500 }],
      forecast: [{ supplierId: 'A', ym: '2026-12', sen: 30_000 }, { supplierId: 'A', ym: '2026-12', sen: -4_000 }, { supplierId: 'B', ym: '2026-12', sen: -9_000 }],
    });
    expect(dues).toEqual({ A: { '2026-12': { billSen: 20_000, forecastSen: 26_000 } } });
    const { schedule } = tfPlan({ ...base, open: [], dues, off: {} }, months);
    expect(schedule.map((m) => [m.drawSen, m.repaySen])).toEqual([[0, 0], [46_000, 0], [0, 0], [0, 46_000], [0, 0]]);
  });

  const brief = (legs: CashLeg[]) => legs.map((l) => `${l.ym} ${l.flow} ${l.key} ${l.sen}`).sort();
  const base = {
    currentYm: '2026-11', facility: { code: '460-0009', name: 'TRADE FINANCE - SAMPLE BANK', lender: 'SAMPLE BANK' },
    interest: { code: '900-L004', name: 'LOAN INTEREST' }, tenorDays: 60, rateBp: 100,
    supplierName: (id: string) => `Supplier ${id}`,
  };
  const months = ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03'];

  test('the owed draws repaid a tenor after them, a past-due one in the current month, each with its interest; the planned draws as ticked', () => {
    const r = tfPlan({
      ...base,
      open: [{ date: '2026-08-20', sen: 40_000, due: null }, { date: '2026-11-05', sen: 50_000, due: null }],
      dues: { A: { '2026-12': { billSen: 900_000, forecastSen: 0 }, '2027-01': { billSen: 0, forecastSen: 300_000 } }, B: { '2026-12': { billSen: 0, forecastSen: 100_000 } } },
      off: { '2027-01': ['A'] },
    }, months);
    expect(brief(r.legs)).toEqual([
      '2026-11 out 460-0009 40000', '2026-11 out 900-L004 400',
      '2026-12 in 460-0009:PLAN 1000000',
      '2027-01 out 460-0009 50000', '2027-01 out 900-L004 500',
      '2027-02 out 460-0009 1000000', '2027-02 out 900-L004 10000',
    ]);
    expect(r.legs.find((l) => l.key === '460-0009:PLAN')).toMatchObject({ name: 'Drawdown — planned', party: 'SAMPLE BANK', source: 'tf', note: 'pays Supplier A, Supplier B · forecast only' });
    expect(r.legs.find((l) => l.ym === '2026-11' && l.key === '460-0009')?.note).toBe('drawn 2026-08-20, repaid 2 months after (past due)');
    expect(r.schedule).toEqual([
      { ym: '2026-11', drawSen: 0, repaySen: 40_000, interestSen: 400, owedSen: 50_000 },
      { ym: '2026-12', drawSen: 1_000_000, repaySen: 0, interestSen: 0, owedSen: 1_050_000 },
      { ym: '2027-01', drawSen: 0, repaySen: 50_000, interestSen: 500, owedSen: 1_000_000 },
      { ym: '2027-02', drawSen: 0, repaySen: 1_000_000, interestSen: 10_000, owedSen: 0 },
      { ym: '2027-03', drawSen: 0, repaySen: 0, interestSen: 0, owedSen: 0 },
    ]);
  });

  test('a due date typed sets the month and the interest typed is what is paid, else the rate; one past due is repaid in the current month', () => {
    const typed = (date: string, interestSen: number | null, pvNumber: string) => ({ date, interestSen, pvNumber });
    const r = tfPlan({
      ...base,
      open: [
        { date: '2026-09-15', sen: 20_000, due: typed('2026-10-30', null, 'PV-A') },
        { date: '2026-11-05', sen: 50_000, due: typed('2026-12-29', 480, 'PV-B') },
        { date: '2026-11-06', sen: 30_000, due: typed('2027-02-10', null, 'PV-C') },
        { date: '2026-11-07', sen: 10_000, due: typed('2027-02-12', 0, 'PV-D') },
      ],
      dues: {}, off: {},
    }, months);
    expect(r.legs.map((l) => `${l.ym} ${l.key} ${l.sen} ${l.note}`)).toEqual([
      '2026-11 460-0009 20000 drawn 2026-09-15, due 2026-10-30 as typed on PV-A (past due)',
      '2026-11 900-L004 200 interest on it · drawn 2026-09-15, due 2026-10-30 as typed on PV-A (past due)',
      '2026-12 460-0009 50000 drawn 2026-11-05, due 2026-12-29 as typed on PV-B',
      '2026-12 900-L004 480 interest on it · drawn 2026-11-05, due 2026-12-29 as typed on PV-B',
      '2027-02 460-0009 30000 drawn 2026-11-06, due 2027-02-10 as typed on PV-C',
      '2027-02 900-L004 300 interest on it · drawn 2026-11-06, due 2027-02-10 as typed on PV-C',
      '2027-02 460-0009 10000 drawn 2026-11-07, due 2027-02-12 as typed on PV-D',
    ]);
    expect(r.schedule.map((m) => [m.ym, m.repaySen, m.interestSen, m.owedSen])).toEqual([
      ['2026-11', 20_000, 200, 90_000], ['2026-12', 50_000, 480, 40_000], ['2027-01', 0, 0, 40_000], ['2027-02', 40_000, 300, 0], ['2027-03', 0, 0, 0],
    ]);
  });

  test('no interest account, no interest leg; nothing chosen, nothing drawn', () => {
    const r = tfPlan({ ...base, interest: null, open: [{ date: '2026-10-01', sen: 10, due: null }], dues: {}, off: {} }, months);
    expect(brief(r.legs)).toEqual(['2026-12 out 460-0009 10']);
  });
});
