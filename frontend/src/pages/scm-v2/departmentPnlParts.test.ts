import { describe, expect, test } from 'vitest';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';
import { notAsBooked, ordersFromWords, withEstimateMeta } from './departmentPnlParts';

const rates = (merchandiseBp: number) => ({ gaBp: 800, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp });
const BILLS = "its commission at the month's commission bills (a month with no bill keyed yet at its orders' Event Commission amounts, an estimate)";
const MERCHANDISE = 'merchandise at its rate in place of the terminal charges';
const BOOTH = "its booth setup at Project Overview's Setup, each fair in the month it starts (one with no cost recorded yet at its typed Forecast, else at the last same fair's amount, an estimate)";

describe('notAsBooked', () => {
  test('one, two or all three, joined as words; nothing for a company as booked', () => {
    const boothSetup = { code: '900-B003' };
    const none = { boothSetup: null, operating: null };
    expect(notAsBooked({ ...none, commissionBills: true, rates: rates(200), boothSetup })).toBe(`${BILLS}, ${MERCHANDISE} and ${BOOTH}`);
    expect(notAsBooked({ ...none, commissionBills: true, rates: rates(200) })).toBe(`${BILLS} and ${MERCHANDISE}`);
    expect(notAsBooked({ ...none, commissionBills: false, rates: rates(0), boothSetup })).toBe(BOOTH);
    expect(notAsBooked({ ...none, commissionBills: false, rates: rates(0) })).toBe('');
  });

  test('operating and logistics at their rate (owner 2026-12-29); at 0% as booked, and nothing said', () => {
    const at = (rateBp: number, above: { sen: number; bp: number } | null) => notAsBooked({ commissionBills: false, rates: rates(0), boothSetup: null, operating: { rateBp, above, accounts: ['900-O001'] } });
    const said = "operating and logistics at the month's rate of sales excluding service in place of their bills";
    expect([at(1600, { sen: 40_000_000, bp: 1400 }), at(1600, null), at(0, { sen: 40_000_000, bp: 1400 }), at(0, null)]).toEqual([said, said, said, '']);
  });
});

describe('ordersFromWords', () => {
  test('the first day whose orders count (owner 2026-12-30); nothing where every one does', () => {
    expect(ordersFromWords('2026-09-01')).toMatch(/^Only orders sold from 2026\/09\/01, the day the books start, are counted: /);
    expect(ordersFromWords(null)).toBe('');
  });
});

describe('withEstimateMeta', () => {
  const sheet: ReportSheet = { title: 'T', subtitle: 'S', meta: [{ label: 'Months', value: 'Oct 2026' }], tables: [] };
  const said = (estimates: boolean, booth: boolean) => withEstimateMeta(sheet, estimates, booth).meta.slice(1).map((m) => m.value);

  test("says how the estimates are made, the fairs' booth setup only where it is each fair's", () => {
    expect(said(false, true)).toEqual([]);
    expect(said(true, false)).toEqual(["Includes monthly costs not recorded yet, at last month's amount, and commission still to be released, worked out from sales (not posted)"]);
    expect(said(true, true)[0]).toContain("; the booth setup of a fair with no cost recorded yet at its typed Forecast, else at the last same fair's amount");
  });
});
