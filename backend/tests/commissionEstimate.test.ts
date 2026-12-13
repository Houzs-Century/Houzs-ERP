/* The commission the P&L shows as an estimate (owner 2026-12-07: 「不能根据我的 event commission 的 amount
   放过来吗？」, then 「只显示估算」): a month whose bill is not on the books stands in at what the Event
   Commission pays its orders, released as they sell like a billed month; the estimate is the release worked
   out less what the release has posted. Made-up figures. */
import { describe, expect, test } from 'vitest';
import { monthsWithoutBill, releaseEstimates, releaseWorked, type ReleaseSource } from '../src/acc/commission-estimate';
import type { PlanInput, PlanOrder, PlanSale } from '../src/acc/commission-release-plan';
import { estimatesOn, type AccountRow, type ReportSources } from '../src/scm/routes/accounting-reports';

const order = (docNo: string, soDate: string, totalSen: number): PlanOrder => ({ docNo, soDate, status: 'CONFIRMED', totalSen, endedOn: null });
const sale = (docNo: string, day: string, amountSen: number): PlanSale => ({ docNo, day, amountSen });

/* October is billed and closed; November and December are not billed. O1 sells half in October and the rest
   in November; N1 (November) half in November, the rest in December; N2 nothing yet; D1 (December) whole. */
const INPUT: PlanInput = {
  booksStart: '2026-09', through: '2026-12',
  prepaid: [{ month: '2026-10', amountSen: 100_000, docNo: 'BILL-OCT' }],
  closes: [{ month: '2026-10', perOrder: [['O1', 100_000]] }],
  orders: [order('O1', '2026-10-05', 1_000_000), order('N1', '2026-11-03', 500_000), order('N2', '2026-11-20', 300_000), order('D1', '2026-12-02', 200_000)],
  sales: [
    sale('O1', '2026-10-15', 500_000), sale('O1', '2026-11-10', 500_000),
    sale('N1', '2026-11-20', 250_000), sale('N1', '2026-12-03', 250_000),
    sale('D1', '2026-12-05', 200_000),
  ],
  goodsAt: () => 0,
};
const STAND_INS = [
  { month: '2026-11', perOrder: [['N1', 50_000], ['N2', 30_000]] as Array<[string, number]> },
  { month: '2026-12', perOrder: [['D1', 20_000]] as Array<[string, number]> },
];

describe('the months standing in', () => {
  test('a month no bill names, or whose bill and its credit add up to nothing; never a billed one', () => {
    const prepaid = [
      { month: '2026-09', amountSen: 40_000 }, { month: '2026-09', amountSen: -40_000 },
      { month: '2026-10', amountSen: 100_000 }, { month: null, amountSen: 900_000 },
    ];
    expect(monthsWithoutBill(prepaid, '2026-09', '2026-12')).toEqual(['2026-09', '2026-11', '2026-12']);
  });
});

describe('the release worked out with the stand-ins', () => {
  test('each stand-in releases its orders\' Event Commission as they sell, beside the billed months', () => {
    const worked = releaseWorked(INPUT, STAND_INS);
    expect(Object.fromEntries(worked)).toEqual({ '2026-09': 0, '2026-10': 50_000, '2026-11': 75_000, '2026-12': 45_000 });
  });

  test('with no stand-in it is the release as the nightly run posts it', () => {
    expect(Object.fromEntries(releaseWorked(INPUT, []))).toEqual({ '2026-09': 0, '2026-10': 50_000, '2026-11': 50_000, '2026-12': 0 });
  });
});

describe('the estimate: the release worked out less what it posted', () => {
  const worked = releaseWorked(INPUT, STAND_INS);
  test('the month before shows the stand-in\'s part; the running month, posted the night it ends, all of it', () => {
    const out = releaseEstimates({ code: '900-C003', months: ['2026-11', '2026-12'], worked, posted: new Map([['2026-11', 50_000]]), standIn: ['2026-11', '2026-12'] });
    expect(out).toEqual([
      { code: '900-C003', team: null, ym: '2026-11', sen: 25_000, fromYm: '2026-11', partly: true, release: { standIn: ['2026-11'] } },
      { code: '900-C003', team: null, ym: '2026-12', sen: 45_000, fromYm: '2026-12', partly: false, release: { standIn: ['2026-11', '2026-12'] } },
    ]);
  });

  test('once the bill is keyed and the month posted again, nothing is left to estimate', () => {
    const billed = { ...INPUT, prepaid: [...INPUT.prepaid, { month: '2026-11', amountSen: 80_000, docNo: 'BILL-NOV' }], closes: [...INPUT.closes, { month: '2026-11', perOrder: STAND_INS[0]!.perOrder }] };
    const again = releaseWorked(billed, [STAND_INS[1]!]);
    expect(releaseEstimates({ code: '900-C003', months: ['2026-11'], worked: again, posted: new Map([['2026-11', 75_000]]), standIn: ['2026-12'] })).toEqual([]);
  });

  test('a month the copy does not reach is not estimated', () => {
    expect(releaseEstimates({ code: '900-C003', months: ['2027-01'], worked, posted: new Map(), standIn: [] })).toEqual([]);
  });
});

describe('the P&L\'s estimates: the commission account by the release, the rest by last month\'s amount', () => {
  const ACCOUNTS: AccountRow[] = [
    { account_code: '900-A001', account_name: 'ADVERT', account_type: 'EXPENSE', section: 'EXPENSES' },
    { account_code: '900-C003', account_name: 'COMMISSION', account_type: 'EXPENSE', section: 'EXPENSES' },
  ];
  const SUMS = new Map([
    ['2026-08', new Map([['900-A001', 12_000], ['900-C003', 30_000]])],
    ['2026-09', new Map([['900-A001', 12_000], ['900-C003', 30_000]])],
    ['2026-10', new Map([['900-A001', 12_000], ['900-C003', 30_000]])],
    ['2026-11', new Map([['900-C003', 50_000]])],
  ]);
  const unused = (): never => { throw new Error('not read by the estimates'); };
  const sources = (release: ReleaseSource): ReportSources => ({
    sums: unused, accounts: unused, roles: unused, stockByBucket: unused, closingBooked: unused, layout: unused,
    monthSums: async () => ({ ok: true, sums: SUMS, teams: new Map(), bills: new Map() }),
    booksOpening: async () => ({ ok: true, opening: null }),
    release,
  });
  const READ: ReleaseSource = async () => ({
    ok: true,
    read: { code: '900-C003', worked: new Map([['2026-11', 75_000], ['2026-12', 45_000]]), standIn: ['2026-11', '2026-12'], standInSen: new Map([['2026-11', 60_000], ['2026-12', 45_000]]), posted: new Map([['2026-11', 50_000]]) },
  });
  const brief = (r: Awaited<ReturnType<typeof estimatesOn>>) =>
    (r.ok ? r.estimates : []).map((e) => [e.code, e.ym, e.sen, e.release ? 'release' : 'last month'])
      .sort((a, b) => `${a[0]} ${a[1]}`.localeCompare(`${b[0]} ${b[1]}`));

  test('the release replaces last month\'s amount on the commission account only', async () => {
    expect(brief(await estimatesOn(sources(READ), ACCOUNTS, '2026-12-07'))).toEqual([
      ['900-A001', '2026-11', 12_000, 'last month'],
      ['900-A001', '2026-12', 12_000, 'last month'],
      ['900-C003', '2026-11', 25_000, 'release'],
      ['900-C003', '2026-12', 45_000, 'release'],
    ]);
  });

  test('a company that releases no commission, or a release that cannot be read, keeps last month\'s amount', async () => {
    const lastMonth = [
      ['900-A001', '2026-11', 12_000, 'last month'],
      ['900-A001', '2026-12', 12_000, 'last month'],
      ['900-C003', '2026-12', 50_000, 'last month'],
    ];
    // the commission keyed for November is copied into December, as before
    expect(brief(await estimatesOn(sources(async () => ({ ok: true, read: null })), ACCOUNTS, '2026-12-07'))).toEqual(lastMonth);
    expect(brief(await estimatesOn(sources(async () => ({ ok: false, reason: 'down' })), ACCOUNTS, '2026-12-07'))).toEqual(lastMonth);
  });
});
