/* Where a company's booked sales, purchases and stock count, showroom by showroom (owner 2026-12-29: 「Actual PNL 也是没有each
   showroom」). Pinned, with made-up figures:
     • a sale is its order's; a supplier's line is cut by what its goods were bought for, to the sen, its other lines by the
       whole invoice; a line of neither is left whole;
     • stock is the place's it was bought for until delivered, the opening the day before the period, the closing its end;
     • a project written on the line, and a department Finance gave the account, still come first. */

import { describe, expect, test } from 'vitest';
import { bookedPlaces, cutByPlace, stockByPlace, type BookedOrders, type StockAccounts } from './department-booked';
import { OTHERS, bookedLineId, bookedPartOf, placerOf, type OrderAt } from './department-showrooms';
import type { Place } from './department-pnl';
import type { Leg } from './logistics-pnl';
import { STOCK_BUCKETS } from './stock-bucket';

const order = (at: string): OrderAt => ({ project_id: null, venue: at, so_date: '2026-09-05', company_id: 2 });
const placeOf = (o: OrderAt): Place => (o.venue === 'fair' ? { dept: 'exhibition', unit: null } : { dept: 'showroom', unit: String(o.venue) });
const leg = (lineId: string, accountCode: string, debitSen: number, creditSen: number, over: Partial<Leg> = {}): Leg => ({
  lineId, accountCode, accountName: null, day: '2026-09-10', debitSen, creditSen, notes: null, docNo: `JE-${lineId}`, sourceType: 'MANUAL', sourceDocNo: null, ...over,
});
const bill = (lineId: string, accountCode: string, sen: number, invoice: string): Leg => leg(lineId, accountCode, sen, 0, { sourceType: 'PI', sourceDocNo: invoice });
const BOOKED: BookedOrders = {
  journals: [{ jeNo: 'JE-si', order: order('10') }, { jeNo: 'JE-di', order: order('fair') }, { jeNo: 'JE-lost', order: order('others') }],
  goods: [
    { invoiceNo: 'PI-1', account: '601', order: order('10'), sen: 200 }, { invoiceNo: 'PI-1', account: '601', order: order('11'), sen: 100 },
    { invoiceNo: 'PI-1', account: '602', order: null, sen: 300 }, { invoiceNo: 'PI-2', account: null, order: order('fair'), sen: 50 },
    { invoiceNo: 'PI-3', account: '601', order: order('10'), sen: 100 }, { invoiceNo: 'PI-3', account: '601', order: order('11'), sen: -100 },
  ],
  stock: [
    { month: '', bucket: 'customer', order: order('10'), sen: 1_000.4 }, { month: '2026-09', bucket: 'customer', order: order('10'), sen: -400 },
    { month: '2026-09', bucket: 'customer', order: order('fair'), sen: 70 }, { month: '2026-10', bucket: 'customer', order: order('10'), sen: -900 },
    { month: '2026-09', bucket: 'display', order: order('11'), sen: 30 }, { month: '2026-09', bucket: 'display', order: order('others'), sen: 5_000 },
  ],
};
const CODES = new Set(['500', '601', '602', '603']);
const ACCOUNTS = Object.fromEntries(STOCK_BUCKETS.map((b) => [b, { opening: `open-${b}`, closing: `close-${b}` }])) as StockAccounts;
const at = bookedPlaces(BOOKED, placeOf);
const cut = (l: Leg) => cutByPlace([l], CODES, at).map((x) => [x.lineId, x.debitSen - x.creditSen]);

describe('the sales and purchases, cut by place', () => {
  test("a sale is its order's, whichever way it runs", () => {
    expect(cut(leg('si', '500', 0, 900))).toEqual([['si@10', -900]]);
    expect(cut(leg('di', '500', 25, 0))).toEqual([['di@exhibition', 25]]);
    expect(cut(leg('lost', '500', 0, 7))).toEqual([['lost@others', -7]]);
  });

  test('a purchase by what its goods were bought for, adding up to the line', () => {
    expect(cut(bill('a', '601', 1_000, 'PI-1'))).toEqual([['a@10', 667], ['a@11', 333]]);
    expect(cut(bill('b', '602', 1_000, 'PI-1'))).toEqual([['b@others', 1_000]]);
    expect(cut(leg('c', '601', 0, 10, { sourceType: 'PI', sourceDocNo: 'PI-1' }))).toEqual([['c@10', -7], ['c@11', -3]]);
  });

  test("on an account none of its goods post to, by the whole invoice; goods taken off weigh nothing; an invoice not found is no place's", () => {
    expect(cut(bill('d', '603', 600, 'PI-1'))).toEqual([['d@10', 200], ['d@11', 100], ['d@others', 300]]);
    expect(cut(bill('e', '601', 80, 'PI-2'))).toEqual([['e@exhibition', 80]]);
    expect(cut(bill('f', '601', 80, 'PI-3'))).toEqual([['f@10', 80]]);
    expect(cut(bill('g', '601', 80, 'PI-9'))).toEqual([['g@others', 80]]);
  });

  test('any other line stays whole', () => {
    const whole = [leg('manual', '500', 0, 40), leg('si', '900', 40, 0), bill('h', '900', 40, 'PI-1'), leg('pv', '601', 40, 0, { sourceType: 'PV', sourceDocNo: 'PI-1' }), leg('di', '500', 0, 0)];
    expect(cutByPlace(whole, CODES, at)).toEqual(whole);
  });
});

describe('the stock, by place', () => {
  const shown = (from: string, to: string) => stockByPlace(at, from, to, ACCOUNTS).map((l) => [l.accountCode, bookedPartOf(l.lineId)?.place, l.debitSen - l.creditSen, l.stock, l.day]);
  const EAST = { dept: 'showroom', unit: '10' };
  const WEST = { dept: 'showroom', unit: '11' };
  const FAIR = { dept: 'exhibition', unit: null };

  test('a month opens with what came before it and closes with what is left; what is in no showroom is not named', () => {
    expect(shown('2026-09-01', '2026-09-30')).toEqual([
      ['open-customer', EAST, 1_000, 'opening', '2026-09-01'], ['close-customer', EAST, -600, 'closing', '2026-09-30'], ['close-customer', FAIR, -70, 'closing', '2026-09-30'],
      ['close-display', WEST, -30, 'closing', '2026-09-30'],
    ]);
    expect(shown('2026-10-01', '2026-10-31')).toEqual([
      ['open-customer', EAST, 600, 'opening', '2026-10-01'], ['open-customer', FAIR, 70, 'opening', '2026-10-01'],
      ['close-customer', EAST, 300, 'closing', '2026-10-31'], ['close-customer', FAIR, -70, 'closing', '2026-10-31'],
      ['open-display', WEST, 30, 'opening', '2026-10-01'], ['close-display', WEST, -30, 'closing', '2026-10-31'],
    ]);
  });

  test("a range opens where its first month did and closes where its last did, each place's cost the months' added up", () => {
    const cost = (rows: ReturnType<typeof shown>, unit: string | null) => rows.filter((r) => (r[1] as Place).unit === unit).reduce((s, r) => s + (r[2] as number), 0);
    const range = shown('2026-09-01', '2026-10-31');
    const months = [...shown('2026-09-01', '2026-09-30'), ...shown('2026-10-01', '2026-10-31')];
    for (const unit of ['10', '11', null]) expect(cost(range, unit), String(unit)).toBe(cost(months, unit));
  });
});

describe('where a cut line counts', () => {
  const place = placerOf({ unitOf: new Map([[10, '10'], [11, '11']]), projectOfLine: new Map([['w', 11], ['x', 77]]), unitOfAccount: new Map(), placeOfFee: new Map(), fairOn: () => true });
  const of = (lineId: string, natural: 'showroom' | 'ga') => place('601', leg(lineId, '601', 1, 0), natural);

  test("its place's; a project written on the line before that; an account Finance gave another department stays there", () => {
    expect([of(bookedLineId('a', '10'), 'showroom'), of(bookedLineId('a', 'exhibition'), 'showroom'), of('a', 'showroom')])
      .toEqual([{ dept: 'showroom', unit: '10' }, { dept: 'exhibition', unit: null }, { dept: 'showroom', unit: OTHERS }]);
    expect([of(bookedLineId('w', '10'), 'showroom'), of(bookedLineId('x', '10'), 'showroom')]).toEqual([{ dept: 'showroom', unit: '11' }, { dept: 'exhibition', unit: null }]);
    expect(of(bookedLineId('a', '10'), 'ga')).toEqual({ dept: 'ga', unit: null });
  });
});
