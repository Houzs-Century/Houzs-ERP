// ----------------------------------------------------------------------------
// collection-money — the Collection & merchant report's By salesman, Deposit and
// Balance views (owner 2026-12-07: Collection balance = Cash flow settlement
// amount, Collection Deposit = Cash flow deposit; 会根据 sales order 的 method 来
// 分类，然后再分 detail，就分成多个 level; then 在一个界面要可以 by sales man,
// 点开 by 大类，然后再 by 小类, and 先看到 by salesman). By salesman opens a salesman
// to the methods, a method to its detail (a card's bank, its plan named after
// it; a transfer's type), the detail to the payments, Deposit and Balance side
// by side; Deposit and Balance open at the method. The order payments paid in the period, by
// the day paid, each Deposit or Balance by the Cash Flow's own rule
// (acc/order-payment-kind), so each view's total is the Cash Flow's Deposit or
// Settlement. A refund's row on the order is Deposit, as the Cash Flow counts
// the refund voucher. A payment sits under the method it was keyed with (the
// company's own names and order), then its bank and plan (card) or its
// transfer type, then the payment itself. A voucher, a conversion between
// orders and AutoCount money are listed in no total: no bank received them,
// and the Cash Flow leaves them out too. A payment matched to a card line in
// Merchant Recon is card money whatever it was keyed as; its charge is its
// share of the lines' cost (payment-charges-read), and card money without a
// match is not matched yet.
// ----------------------------------------------------------------------------

import type { PaymentKind } from '../../acc/order-payment-kind';
import { isVoucherPayment } from '../../acc/voucher-payment';
import {
  PAYMENT_METHOD_CODES, PAYMENT_METHOD_CODE_TO_VALUE, PAYMENT_METHOD_DEFAULT_LABELS, type PaymentMethodCode,
} from '../shared/payment-methods';

/** One of the company's dropdown rows (so_dropdown_options), on or off. */
export type ListOption = { value: string; label: string | null; sort_order: number | null; active: boolean | null };
export type CompanyLists = { methods: ListOption[]; banks: ListOption[]; plans: ListOption[]; onlineTypes: ListOption[] };

/** One order payment paid in the period, as the report reads it. refundVoucher: on a refund voucher's row on the order,
 *  the voucher's number, or '' when it could not be read; null = no refund. orderTotalSen / orderPaidSen: the order's
 *  value, and everything paid on it up to the period's end (every row, refunds and moves included). paidOrders: the
 *  orders its money is on (paymentOrders). */
export type CollectionPaymentFact = {
  id: string; docNo: string; paidOn: string; amountSen: number;
  method: string; provider: string | null; months: number | null; onlineType: string | null;
  kind: PaymentKind;
  refundVoucher: string | null;
  movedTo: string | null; movedFrom: string | null;
  salespersonId: string | null; salesperson: string; customer: string | null; orderCancelled: boolean;
  orderTotalSen: number; orderPaidSen: number;
  paidOrders: readonly PaidOrder[];
};

/** An order a payment's money is on, with the order's value. */
export type PaidOrder = { docNo: string; totalSen: number };
/** A payment row as paymentOrders reads it: movedTo names the order a negative row's money moved on to. */
export type OrderMoneyRow = { id: string; docNo: string; day: string; createdAt: string; amountSen: number; movedTo: string | null };

/** The orders each payment's money is on, by the payment's id: its own order while any of it stays there, and every order
 *  part of it was moved on to (a customer's one transfer for two orders, or a changed order's deposit). A move comes out
 *  of the payment in by its day with exactly that much left, else the latest with enough; none, and it touches no payment. */
export function paymentOrders(rows: readonly OrderMoneyRow[]): Map<string, string[]> {
  const inOrder = [...rows].sort((a, b) =>
    a.day.localeCompare(b.day) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const paid = inOrder.filter((r) => r.amountSen > 0).map((row) => ({ row, left: row.amountSen, movedOn: [] as string[] }));
  for (const move of inOrder) {
    if (move.amountSen >= 0 || !move.movedTo) continue;
    const need = -move.amountSen;
    const able = paid.filter((p) => p.row.docNo === move.docNo && p.row.day <= move.day && p.left >= need);
    const from = able.filter((p) => p.left === need).at(-1) ?? able.at(-1);
    if (!from) continue;
    from.left -= need;
    from.movedOn.push(move.movedTo);
  }
  return new Map(paid.map((p) => [p.row.id, [...new Set([...(p.left > 0 ? [p.row.docNo] : []), ...p.movedOn])]]));
}

/** A payment on the report. kind: the Cash Flow's Deposit or Balance. chargeSen: what the card money cost; null = card
 *  money not matched yet, 0 = money that costs nothing. orderPaidPct / under (deposits): the order's paid share at the
 *  period's end, and whether it is under the line. salesSen: the value of the orders it paid, and salesPct its share of
 *  that; null for a refund and for money in no total. */
export type CollectionLine = {
  id: string; docNo: string; paidOn: string; salesperson: string; customer: string | null; kind: 'deposit' | 'balance';
  amountSen: number; chargeSen: number | null; chargePct: number | null; note: string;
  orderPaidPct: number | null; under: boolean;
  salesSen: number | null; salesPct: number | null;
};
/** A salesman, method, bank, plan or transfer type, added up; amountSen = depositSen + balanceSen. outside: listed in no
 *  total (a voucher, a move between orders, AutoCount money), so the level above leaves it out. under: the orders under
 *  the line, each once. depositSalesSen / balanceSalesSen: the value of the orders the deposits / balances came in on,
 *  each once whatever month it was taken in, and depositPct / balancePct the money over it (null = no such order). */
export type CollectionNode = {
  key: string; label: string; outside: boolean;
  payments: number; depositSen: number; balanceSen: number; amountSen: number;
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  under: number;
  depositSalesSen: number; depositPct: number | null; balanceSalesSen: number; balancePct: number | null;
  children: CollectionNode[]; lines: CollectionLine[];
};
export type CollectionView = { groups: CollectionNode[]; outside: CollectionNode[]; total: CollectionNode };
export type CollectionMoneyReport = {
  from: string; to: string; thresholdPct: number;
  salespeople: Array<{ id: string; name: string }>;
  bySalesman: CollectionView; deposit: CollectionView; balance: CollectionView;
};

export type MethodNames = { labelOf: (method: string) => string; rankOf: (method: string) => number };

export const CONVERTED = 'converted';
export const IMPORTED = 'imported';
export const REFUND = 'refund';
const VOUCHER = 'voucher';
const FALLBACK_RANK: Readonly<Record<string, number>> = { merchant: 1, transfer: 2, installment: 3, cash: 4, voucher: 5 };

const isCode = (m: string): m is PaymentMethodCode => (PAYMENT_METHOD_CODES as readonly string[]).includes(m);
const pct1 = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const pct2 = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 10_000) / 100 : 0);
const shareOf = (part: number, whole: number): number | null => (whole > 0 ? pct1(part, whole) : null);
const labelOfOption = (o: ListOption): string => (o.label ?? '').trim() || o.value.trim();
const byListOrder = (a: ListOption, b: ListOption): number =>
  Number(b.active !== false) - Number(a.active !== false) || (a.sort_order ?? 999) - (b.sort_order ?? 999) || a.value.localeCompare(b.value);

/** How the report names and orders the methods: the company's own label and place for a method it lists, on or off, the app's otherwise. */
export function methodNames(options: readonly ListOption[]): MethodNames {
  const byValue = new Map(options.map((o) => [String(o.value), o]));
  const labelOf = (method: string): string => {
    if (method === CONVERTED) return 'Convert from another SO';
    if (method === IMPORTED) return 'From AutoCount';
    if (method === REFUND) return 'Refunds';
    if (!isCode(method)) return method ? method.charAt(0).toUpperCase() + method.slice(1) : 'Not keyed';
    return byValue.get(PAYMENT_METHOD_CODE_TO_VALUE[method])?.label?.trim() || PAYMENT_METHOD_DEFAULT_LABELS[method];
  };
  const rankOf = (method: string): number => {
    if (method === REFUND) return 850;
    if (method === CONVERTED) return 900;
    if (method === IMPORTED) return 901;
    if (!isCode(method)) return 800;
    const at = byValue.get(PAYMENT_METHOD_CODE_TO_VALUE[method])?.sort_order;
    return at != null && Number.isFinite(Number(at)) ? Number(at) : (FALLBACK_RANK[method] ?? 800);
  };
  return { labelOf, rankOf };
}

/** Names one bank goes by (owner 2026-10-21: Pinelabs = AEON); Merchant Recon's acquirer codes too. */
const BANK_ALIASES: Readonly<Record<string, string>> = {
  pinelabs: 'aeon', pbb: 'public', 'public bank': 'public', maybank: 'mbb', 'hong leong': 'hlb', hlbb: 'hlb',
};
export const bankKeyOf = (name: string): string => {
  const k = name.trim().toLowerCase();
  return BANK_ALIASES[k] ?? k;
};

type Step = { key: string; label: string; rank: number };

const isAliasRow = (o: ListOption): boolean => o.value.trim().toLowerCase() in BANK_ALIASES;

function bankSteps(options: readonly ListOption[]): (keyed: string) => Step {
  const sorted = [...options].sort(byListOrder);
  return (keyed) => {
    const key = bankKeyOf(keyed);
    const rows = sorted.filter((o) => bankKeyOf(o.value) === key);
    const own = rows.find((o) => !isAliasRow(o)) ?? rows.at(0);
    return own ? { key: `bank:${key}`, label: labelOfOption(own), rank: sorted.indexOf(own) } : { key: `bank:${key}`, label: keyed.trim(), rank: 1000 };
  };
}

const monthsIn = (value: string): number | null => {
  const m = /^\s*(\d+)\s*months?\s*$/i.exec(value);
  return m ? Number(m[1]) : null;
};

function planSteps(options: readonly ListOption[]): (months: number | null) => Step {
  const sorted = [...options].sort(byListOrder);
  return (months) => {
    const n = months != null && months > 0 ? months : 0;
    const own = sorted.find((o) => (n > 0 ? monthsIn(o.value) === n : !/\d/.test(o.value)));
    const label = own ? labelOfOption(own) : n > 0 ? `${n} months` : 'One shot';
    return { key: n > 0 ? `plan:${n}` : 'plan:once', label, rank: own ? sorted.indexOf(own) : 1000 + n };
  };
}

function typeSteps(options: readonly ListOption[]): (keyed: string | null) => Step {
  const sorted = [...options].sort(byListOrder);
  return (keyed) => {
    const v = (keyed ?? '').trim();
    if (!v) return { key: 'type:none', label: 'Type not keyed', rank: 2000 };
    const own = sorted.find((o) => o.value.trim().toLowerCase() === v.toLowerCase());
    return { key: `type:${v.toLowerCase()}`, label: own ? labelOfOption(own) : v, rank: own ? sorted.indexOf(own) : 1000 };
  };
}

type Place = { view: 'deposit' | 'balance'; outside: boolean; path: Step[]; notes: string[]; card: boolean; refund: boolean };
type Charge = { chargeSen: number; acquirer: string | null };

function placeOf(
  p: CollectionPaymentFact, charge: Charge | null, names: MethodNames,
  bank: (keyed: string) => Step, plan: (months: number | null) => Step, type: (keyed: string | null) => Step,
): Place {
  const view = p.kind === 'BAL' ? 'balance' : 'deposit';
  const top = (method: string): Step => ({ key: method, label: names.labelOf(method), rank: names.rankOf(method) });
  const plain = (path: Step[], outside: boolean, notes: string[] = []): Place => ({ view, outside, path, notes, card: false, refund: false });
  if (p.refundVoucher != null) {
    return { view: 'deposit', outside: false, path: [top(REFUND)], notes: [p.refundVoucher ? `Refunded by ${p.refundVoucher}` : 'Refund'], card: false, refund: true };
  }
  if (p.method === IMPORTED) return plain([top(IMPORTED)], true);
  if (p.method === CONVERTED) return plain([top(CONVERTED)], true, [p.movedTo ? `Moved to ${p.movedTo}` : p.movedFrom ? `From ${p.movedFrom}` : '']);
  if (isVoucherPayment(p.method, p.onlineType)) {
    return plain([top(VOUCHER)], true, p.method === VOUCHER ? [] : [`keyed as ${names.labelOf(p.method)} · ${p.onlineType ?? ''}`]);
  }
  if (charge || p.method === 'merchant' || p.method === 'installment') {
    const head = p.method === 'installment' ? 'installment' : 'merchant';
    const keyedBank = (p.provider ?? '').trim() || (charge?.acquirer ?? '').trim();
    const at = keyedBank ? bank(keyedBank) : { key: 'bank:none', label: 'Bank not keyed', rank: 2000 };
    const notes: string[] = [];
    if (keyedBank && at.label.toLowerCase() !== keyedBank.toLowerCase()) notes.push(`keyed as ${keyedBank}`);
    if (head === 'merchant' && p.method !== 'merchant') notes.push(`keyed as ${names.labelOf(p.method)}`);
    return { view, outside: false, path: [top(head), at, plan(p.months)], notes, card: true, refund: false };
  }
  if (p.method === 'transfer') return plain([top('transfer'), type(p.onlineType)], false);
  return plain([top(p.method)], false);
}

type Placed = { line: CollectionLine; orders: readonly PaidOrder[] };
type Building = { step: Step; outside: boolean; children: Map<string, Building>; lines: Placed[] };
const building = (step: Step, outside: boolean): Building => ({ step, outside, children: new Map(), lines: [] });

type SideSales = Record<CollectionLine['kind'], Map<string, number>>;
type Finished = { node: CollectionNode; underDocs: Set<string>; sales: SideSales };

const noSales = (): SideSales => ({ deposit: new Map(), balance: new Map() });
const addSales = (into: SideSales, from: SideSales): void => {
  from.deposit.forEach((sen, doc) => into.deposit.set(doc, sen));
  from.balance.forEach((sen, doc) => into.balance.set(doc, sen));
};
const sumOf = (orders: Iterable<number>): number => [...orders].reduce((sum, sen) => sum + sen, 0);
const setSales = (node: CollectionNode, sales: SideSales): void => {
  node.depositSalesSen = sumOf(sales.deposit.values());
  node.balanceSalesSen = sumOf(sales.balance.values());
  node.depositPct = shareOf(node.depositSen, node.depositSalesSen);
  node.balancePct = shareOf(node.balanceSen, node.balanceSalesSen);
};

const emptyNode = (key: string, label: string, outside: boolean): CollectionNode => ({
  key, label, outside, payments: 0, depositSen: 0, balanceSen: 0, amountSen: 0, chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0,
  under: 0, depositSalesSen: 0, depositPct: null, balanceSalesSen: 0, balancePct: null, children: [], lines: [],
});

const addUp = (into: CollectionNode, n: CollectionNode): void => {
  into.payments += n.payments;
  into.depositSen += n.depositSen;
  into.balanceSen += n.balanceSen;
  into.amountSen += n.amountSen;
  into.chargeSen += n.chargeSen;
  into.notMatched += n.notMatched;
  into.notMatchedSen += n.notMatchedSen;
};

function finish(b: Building): Finished {
  const kids = [...b.children.values()]
    .sort((x, y) => Number(x.outside) - Number(y.outside) || x.step.rank - y.step.rank || x.step.label.localeCompare(y.step.label))
    .map(finish);
  const lines = b.lines.map((p) => p.line)
    .sort((x, y) => x.paidOn.localeCompare(y.paidOn) || x.docNo.localeCompare(y.docNo) || x.id.localeCompare(y.id));
  const sales = noSales();
  for (const { line, orders } of b.lines) for (const o of orders) sales[line.kind].set(o.docNo, o.totalSen);
  const underDocs = new Set<string>(lines.filter((l) => l.under).map((l) => l.docNo));
  const node = emptyNode(b.step.key, b.step.label, b.outside);
  node.children = kids.map((k) => k.node);
  node.lines = lines;
  for (const l of lines) {
    node.payments += 1;
    if (l.kind === 'deposit') node.depositSen += l.amountSen; else node.balanceSen += l.amountSen;
    node.amountSen += l.amountSen;
    if (l.chargeSen == null) { node.notMatched += 1; node.notMatchedSen += l.amountSen; } else node.chargeSen += l.chargeSen;
  }
  for (const k of kids) {
    if (k.node.outside && !b.outside) continue;
    addUp(node, k.node);
    addSales(sales, k.sales);
    k.underDocs.forEach((d) => underDocs.add(d));
  }
  node.under = underDocs.size;
  node.chargePct = pct2(node.chargeSen, node.amountSen);
  setSales(node, sales);
  return { node, underDocs, sales };
}

function viewOf(groups: Map<string, Building>, outside: Map<string, Building>, order: 'list' | 'money'): CollectionView {
  const byList = (m: Map<string, Building>): Finished[] =>
    [...m.values()].sort((x, y) => x.step.rank - y.step.rank || x.step.label.localeCompare(y.step.label)).map(finish);
  const inTotal = order === 'list'
    ? byList(groups)
    : [...groups.values()].map(finish).sort((x, y) => y.node.amountSen - x.node.amountSen || x.node.label.localeCompare(y.node.label));
  const underDocs = new Set<string>();
  const sales = noSales();
  const total = emptyNode('total', 'Total', false);
  for (const g of inTotal) {
    addUp(total, g.node);
    addSales(sales, g.sales);
    g.underDocs.forEach((d) => underDocs.add(d));
  }
  total.under = underDocs.size;
  total.chargePct = pct2(total.chargeSen, total.amountSen);
  setSales(total, sales);
  return { groups: inTotal.map((g) => g.node), outside: byList(outside).map((g) => g.node), total };
}

const movedNote = (p: CollectionPaymentFact, orders: readonly PaidOrder[]): string => {
  const others = orders.filter((o) => o.docNo !== p.docNo).map((o) => o.docNo);
  if (others.length === 0) return '';
  return `${others.length === orders.length ? 'all' : 'part'} moved to ${others.join(', ')}`;
};

const detailOnce = (at: Place): Step[] => {
  const [method, bank, plan] = at.path;
  if (!at.card || at.path.length < 3) return at.path;
  return [method, {
    key: `${bank.key}|${plan.key}`, label: plan.key === 'plan:once' ? bank.label : `${bank.label} · ${plan.label}`, rank: bank.rank * 10_000 + plan.rank,
  }];
};

/** The three views: the period's payments placed, with their charges, each group and total added up. */
export function buildCollectionMoney(input: {
  from: string; to: string; thresholdPct: number;
  payments: readonly CollectionPaymentFact[];
  charges: ReadonlyMap<string, Charge>;
  lists: CompanyLists;
  salespeople: Array<{ id: string; name: string }>;
}): CollectionMoneyReport {
  const names = methodNames(input.lists.methods);
  const bank = bankSteps(input.lists.banks);
  const plan = planSteps(input.lists.plans);
  const type = typeSteps(input.lists.onlineTypes);
  const books = {
    deposit: { groups: new Map<string, Building>(), outside: new Map<string, Building>() },
    balance: { groups: new Map<string, Building>(), outside: new Map<string, Building>() },
  };
  const sellers = new Map<string, Building>();
  const place = (level: Map<string, Building>, path: readonly Step[], outside: readonly boolean[], placed: Placed): void => {
    let at = level;
    let node: Building | null = null;
    for (const [i, step] of path.entries()) {
      node = at.get(step.key) ?? building(step, outside[i] === true);
      at.set(step.key, node);
      at = node.children;
    }
    node?.lines.push(placed);
  };
  for (const p of input.payments) {
    const charge = input.charges.get(p.id) ?? null;
    const at = placeOf(p, charge, names, bank, plan, type);
    const orders = at.outside || at.refund ? [] : p.paidOrders;
    const salesSen = orders.length > 0 ? sumOf(orders.map((o) => o.totalSen)) : null;
    const paidPct = at.view === 'deposit' && !at.refund && p.orderTotalSen > 0 ? pct1(p.orderPaidSen, p.orderTotalSen) : null;
    const line: CollectionLine = {
      id: p.id, docNo: p.docNo, paidOn: p.paidOn, salesperson: p.salesperson, customer: p.customer, kind: at.view, amountSen: p.amountSen,
      chargeSen: at.card ? (charge ? charge.chargeSen : null) : 0,
      chargePct: at.card && charge ? pct2(charge.chargeSen, p.amountSen) : null,
      note: [...at.notes, movedNote(p, orders), p.orderCancelled ? 'order cancelled' : ''].filter(Boolean).join(' · '),
      orderPaidPct: paidPct,
      under: paidPct != null && !at.outside && paidPct < input.thresholdPct,
      salesSen, salesPct: salesSen == null ? null : shareOf(p.amountSen, salesSen),
    };
    const placed: Placed = { line, orders };
    place(at.outside ? books[at.view].outside : books[at.view].groups, at.path, at.path.map(() => at.outside), placed);
    const seller: Step = { key: `seller:${p.salespersonId ?? `name:${p.salesperson}`}`, label: p.salesperson, rank: 0 };
    const detail = detailOnce(at);
    place(sellers, [seller, ...detail], [false, ...detail.map(() => at.outside)], placed);
  }
  return {
    from: input.from, to: input.to, thresholdPct: input.thresholdPct, salespeople: input.salespeople,
    bySalesman: viewOf(sellers, new Map(), 'money'),
    deposit: viewOf(books.deposit.groups, books.deposit.outside, 'list'),
    balance: viewOf(books.balance.groups, books.balance.outside, 'list'),
  };
}
