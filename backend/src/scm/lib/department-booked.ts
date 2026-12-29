// ----------------------------------------------------------------------------
// department-booked — Actual showroom by showroom (owner 2026-12-29: 「Actual PNL
// 也是没有each showroom」): which place (department-showrooms.ts) a company's booked
// sales, purchases and stock are for.
//
//   A SALE (deposit invoice, sales invoice, credit note) is its order's.
//   A SUPPLIER'S INVOICE is the orders' its goods were bought for, in the proportion
//     of their amounts; goods bought for no order (display, stock) are in Others.
//   STOCK is the order's it was bought for until delivered, then leaves the order it
//     was delivered to: a place's opening + purchases - closing is what the goods its
//     customers got cost. Any other stock is in Others.
//   A project written on the ledger line comes before all of these.
//
// Each line is cut into its places' parts before the split, a part named by its line and
// its place, so the parts add up to the line and the places to the company. Pure.
// ----------------------------------------------------------------------------

import { STOCK_BUCKETS, type StockBucket } from './stock-bucket';
import { splitByWeights } from '../shared/forecast-pnl';
import { OTHERS, bookedLineId, placeKey, type OrderAt } from './department-showrooms';
import type { Place } from './department-pnl';
import type { Leg } from './logistics-pnl';

/** The orders behind the books (department-booked-read.ts): each sales journal's; each supplier invoice's goods, by the
    account their group posts to and the order they were bought for (null: none); the stock of goods for an order, in less
    out, by month ('': before the first one asked for) and bucket. */
export type BookedOrders = {
  journals: ReadonlyArray<{ jeNo: string; order: OrderAt }>;
  goods: ReadonlyArray<{ invoiceNo: string; account: string | null; order: OrderAt | null; sen: number }>;
  stock: ReadonlyArray<{ month: string; bucket: StockBucket; order: OrderAt; sen: number }>;
};

type Weights = Record<string, number>;
/** The same by place: a journal's place, an invoice's goods by account and whole, each place's stock. */
export type BookedPlaces = {
  journal: ReadonlyMap<string, string>;
  goods: ReadonlyMap<string, Weights>;
  stock: ReadonlyArray<{ month: string; bucket: StockBucket; key: string; sen: number }>;
};
const goodsKey = (invoiceNo: string, account: string | null): string => `${invoiceNo}|${account ?? ''}`;

/** What `placeOf` says of the orders behind the books. */
export function bookedPlaces(booked: BookedOrders, placeOf: (o: OrderAt) => Place): BookedPlaces {
  const goods = new Map<string, Weights>();
  for (const g of booked.goods) {
    const place = g.order === null ? OTHERS : placeKey(placeOf(g.order));
    for (const key of new Set([goodsKey(g.invoiceNo, g.account), goodsKey(g.invoiceNo, null)])) {
      const w = goods.get(key) ?? {};
      w[place] = (w[place] ?? 0) + g.sen;
      goods.set(key, w);
    }
  }
  return {
    journal: new Map(booked.journals.map((j) => [j.jeNo, placeKey(placeOf(j.order))] as const)),
    goods,
    stock: booked.stock.map((s) => ({ month: s.month, bucket: s.bucket, key: placeKey(placeOf(s.order)), sen: s.sen })),
  };
}

const net = (l: Leg): number => l.debitSen - l.creditSen;
const part = (l: Leg, key: string, sen: number): Leg => ({ ...l, lineId: bookedLineId(l.lineId, key), debitSen: Math.max(sen, 0), creditSen: Math.max(-sen, 0) });

/** The lines on `codes` (sales and cost of sales) cut into their places' parts; any other line, and one whose order is not
    known, as it is. */
export function cutByPlace(legs: readonly Leg[], codes: ReadonlySet<string>, at: BookedPlaces): Leg[] {
  return legs.flatMap((l) => {
    const sen = net(l);
    if (sen === 0 || !codes.has(l.accountCode)) return [l];
    const sold = at.journal.get(l.docNo ?? '');
    if (sold !== undefined) return [part(l, sold, sen)];
    if (l.sourceType !== 'PI' || !l.sourceDocNo) return [l];
    const weights = at.goods.get(goodsKey(l.sourceDocNo, l.accountCode)) ?? at.goods.get(goodsKey(l.sourceDocNo, null));
    const bought = Object.fromEntries(Object.entries(weights ?? {}).filter(([, v]) => v > 0));
    return Object.entries(splitByWeights(sen, bought, OTHERS)).map(([key, v]) => part(l, key, v));
  });
}

/** The accounts the P&L shows a bucket's opening and closing stock on. */
export type StockAccounts = Record<StockBucket, { opening: string; closing: string }>;

/** One place's opening or closing stock, a line on the P&L's own stock account. */
export type StockPart = Leg & { stock: 'opening' | 'closing' };

/** Each place's opening and closing stock over [from, to], whole months: what is left of the P&L's own lines is in Others. */
export function stockByPlace(at: BookedPlaces, from: string, to: string, accounts: StockAccounts): StockPart[] {
  const value = (bucket: StockBucket, counts: (month: string) => boolean): Weights => {
    const out: Weights = {};
    for (const s of at.stock) if (s.bucket === bucket && s.key !== OTHERS && counts(s.month)) out[s.key] = (out[s.key] ?? 0) + s.sen;
    return out;
  };
  const first = from.slice(0, 7);
  const last = to.slice(0, 7);
  return STOCK_BUCKETS.flatMap((bucket) => (['opening', 'closing'] as const).flatMap((kind) => {
    const opening = kind === 'opening';
    const line: Leg = {
      lineId: `stock:${from}:${kind}:${bucket}`, accountCode: accounts[bucket][kind], accountName: null, day: opening ? from : to, debitSen: 0, creditSen: 0, notes: null, docNo: null,
    };
    return Object.entries(value(bucket, (m) => (opening ? m < first : m <= last)))
      .map(([key, sen]) => [key, Math.round(sen) * (opening ? 1 : -1)] as const).filter(([, sen]) => sen !== 0)
      .map(([key, sen]): StockPart => ({ ...part(line, key, sen), stock: kind }));
  }));
}
