// ----------------------------------------------------------------------------
// cashflow-upcoming — what the running month has still to bring in and pay out
// before it ends: the Cash Flow's "Upcoming" column (owner 2026-12-28 「做」:
// the running month is what was received and paid plus what is still to come
// before its end, and the next month opens from there). It sits beside the
// month's Actual on the same rows, and the two add up to Month total:
//   · suppliers: every bill still owed that is due by the month's end, past due
//     included (all of it paid this month, as the forecasts count it);
//   · trade finance: the draws and repayments planned and not made yet;
//   · costs, instalments and Capex & financing, account by account: the month's
//     figure less what was paid on the account and the bills in hand due this
//     month. A payment of a bill that is not this month's (past due, or due
//     later) takes nothing off, so paying any bill never moves Month total;
//   · purchases: each supplier's planned figure less its bills of the month that
//     are paid or due in it (`purchasesStillPlanned`, which the later months'
//     purchases of this month take too);
//   · last month's payroll and other income: less what was paid or received;
//   · customers: the forecast Deposit less the deposits received; the balances
//     of the orders to be delivered from today to the month's end, topped up to
//     the forecast Settlement less the settlements received. More received than
//     forecast adds nothing. An order whose delivery date has passed unpaid is
//     left out, and counted for the note.
// An estimate says so in its entry, with what was taken off. Pure: no reads.
// ----------------------------------------------------------------------------

import { fmtSen } from '../../../shared/src/vendor/shared/format';
import { billCashLegs, billMonth, orderCashLeg, type DueBill, type OpenOrder } from './cashflow-docs-forecast';
import { spreadSen, type CashLeg, type ReceiptKind } from './cashflow-pnl-forecast';

/** A row of the month's Actual, as the Cash Flow lays it by account. */
export type ActualRow = { key: string; code: string | null; group?: { id: string }; totalSen: number };
export type MonthSoFar = { receipts: readonly ActualRow[]; payments: readonly ActualRow[] };

export type UpcomingInput = {
  currentYm: string;
  today: string;
  arCode: string;
  /** The other debtors' control: other income invoiced and paid reads there. */
  otherDebtorCode: string;
  ap: { code: string; name: string };
  purchaseCodes: ReadonlySet<string>;
  /** The bills owed when the month began, and those owed now. */
  then: readonly DueBill[];
  now: readonly DueBill[];
  orders: readonly OpenOrder[];
  soFar: MonthSoFar;
  /** The Forecast P&L as cash, the month's purchases as still planned. */
  pnl: readonly CashLeg[];
  payroll: readonly CashLeg[];
  /** The Capex & financing table and the instalments. */
  typed: readonly CashLeg[];
  tf: readonly CashLeg[];
};

export type Upcoming = { legs: CashLeg[]; passed: { orders: number; sen: number } };

const plus = (m: Map<string, number>, key: string, sen: number): void => { m.set(key, (m.get(key) ?? 0) + sen); };
const total = (legs: readonly CashLeg[]): number => legs.reduce((n, l) => n + l.sen, 0);
const onItsAccounts = (b: DueBill, sen: number): Array<{ code: string; sen: number }> => spreadSen(sen, b.parts.map((p) => ({ code: p.code, weight: p.sen })));

/** What moved on each account so far, the transfers between the company's own accounts aside. */
function movedByAccount(rows: readonly ActualRow[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) if (r.code !== null && !r.key.startsWith('XFER:')) plus(out, r.code, r.totalSen);
  return out;
}

const billKey = (b: DueBill): string => `${b.supplierCode ?? ''}|${b.kind}|${b.docNo}`;

/** What was paid this month on the bills that are not this month's, on the accounts they were bought on. */
function paidOnOtherBills(a: Pick<UpcomingInput, 'currentYm' | 'then' | 'now'>): Map<string, number> {
  const owed = new Map<string, number>();
  for (const b of a.now) plus(owed, billKey(b), b.sen);
  const out = new Map<string, number>();
  for (const b of a.then) {
    const paid = b.sen - (owed.get(billKey(b)) ?? 0);
    if (paid <= 0 || billMonth(b).ym === a.currentYm) continue;
    for (const p of onItsAccounts(b, paid)) plus(out, p.code, p.sen);
  }
  return out;
}

type Words = { moved: string; inHand: string };
const PAID: Words = { moved: 'paid so far', inHand: 'of bills still to pay' };
const RECEIVED: Words = { moved: 'received so far', inHand: 'of open orders still to deliver' };

/** The rest of a figure forecast for the month, shared back over its legs: nothing once it has all moved or is in hand. */
function stillExpected(legs: readonly CashLeg[], movedSen: number, inHandSen: number, words: Words): CashLeg[] {
  const planned = total(legs);
  const left = planned - movedSen - inHandSen;
  if (left <= 0) return [];
  const less = [...(movedSen > 0 ? [`${fmtSen(movedSen)} ${words.moved}`] : []), ...(inHandSen > 0 ? [`${fmtSen(inHandSen)} ${words.inHand}`] : [])];
  const lead = `Estimate: ${fmtSen(planned)} for the month, ${less.length > 0 ? `less ${less.join(' and ')}` : `nothing ${words.moved}`}`;
  return spreadSen(left, legs.map((l) => ({ leg: l, weight: l.sen }))).map((p) => ({ ...p.leg, sen: p.sen, note: `${lead} · ${p.leg.note}` }));
}

function byAccount(legs: readonly CashLeg[]): Map<string, CashLeg[]> {
  const out = new Map<string, CashLeg[]>();
  for (const l of legs) out.set(l.code, [...(out.get(l.code) ?? []), l]);
  return out;
}

/** The Forecast P&L's money with the current month's planned purchases less what each supplier billed in the month that is
    paid already or due in it: the books carry that. A bill of the month due later stays covered by the planned figure.
    `billed`: what a supplier billed on an account in the month, paid or not. */
export function purchasesStillPlanned(legs: readonly CashLeg[], a: {
  currentYm: string; purchaseCodes: ReadonlySet<string>; now: readonly DueBill[]; billed: (code: string, supplierCode: string) => number;
}): CashLeg[] {
  const dueLater = new Map<string, number>();
  for (const b of a.now) {
    if (b.date.slice(0, 7) !== a.currentYm || billMonth(b).ym <= a.currentYm) continue;
    for (const p of onItsAccounts(b, b.sen)) plus(dueLater, `${p.code}|${b.supplierCode ?? ''}`, p.sen);
  }
  const settled = new Map<string, number>();
  return legs.flatMap((l) => {
    const supplier = l.who?.kind === 'supplier' ? l.who.code : null;
    if (supplier === null || l.fromYm !== a.currentYm || l.flow !== 'out' || !a.purchaseCodes.has(l.code)) return [l];
    const key = `${l.code}|${supplier}`;
    const left = settled.get(key) ?? Math.max(0, a.billed(l.code, supplier) - (dueLater.get(key) ?? 0));
    const take = Math.min(left, l.sen);
    settled.set(key, left - take);
    if (take <= 0) return [l];
    return l.sen > take ? [{ ...l, sen: l.sen - take, note: `${l.note} · less ${fmtSen(take)} of its bills of the month, paid or due in it` }] : [];
  });
}

/** What is still to come in and go out before the month ends, and the open orders left out for a delivery date gone by. */
export function upcomingLegs(a: UpcomingInput): Upcoming {
  const inMonth = (legs: readonly CashLeg[]): CashLeg[] => legs.filter((l) => l.ym === a.currentYm);
  const pnl = inMonth(a.pnl);
  const typed = inMonth(a.typed);
  const paid = movedByAccount(a.soFar.payments);
  const received = movedByAccount(a.soFar.receipts);

  const bills = a.now.filter((b) => b.sen > 0 && billMonth(b).ym <= a.currentYm).flatMap((b) => billCashLegs(a.currentYm, b, billMonth(b).ym < a.currentYm, a.ap));
  const inHand = new Map<string, number>();
  for (const l of bills) if (l.key === l.code) plus(inHand, l.code, l.sen);

  const isPurchase = (l: CashLeg): boolean => a.purchaseCodes.has(l.code);
  const money = pnl.filter((l) => l.group == null);
  const costs = [...money.filter((l) => l.flow === 'out' && !isPurchase(l)), ...typed.filter((l) => l.flow === 'out')];
  const otherBills = paidOnOtherBills(a);
  const costsLeft = [...byAccount(costs)].flatMap(([code, legs]) =>
    stillExpected(legs, Math.max(0, (paid.get(code) ?? 0) - (otherBills.get(code) ?? 0)), inHand.get(code) ?? 0, PAID));
  const fundingLeft = [...byAccount(typed.filter((l) => l.flow === 'in'))].flatMap(([code, legs]) => stillExpected(legs, received.get(code) ?? 0, 0, RECEIVED));

  const onAccounts = (legs: readonly CashLeg[], moved: ReadonlyMap<string, number>, more: string[]): number =>
    [...new Set([...legs.map((l) => l.code), ...more])].reduce((n, code) => n + (moved.get(code) ?? 0), 0);
  const payroll = inMonth(a.payroll);
  const otherIncome = money.filter((l) => l.flow === 'in');

  const fromCustomers = (kind: ReceiptKind): number => a.soFar.receipts.filter((r) => r.group?.id === kind).reduce((n, r) => n + r.totalSen, 0);
  const ofKind = (kind: ReceiptKind): CashLeg[] => pnl.filter((l) => l.group?.id === kind);
  const dated = a.orders.flatMap((o) => (o.balanceSen > 0 && o.deliveryDate ? [{ order: o, day: o.deliveryDate.slice(0, 10) }] : []));
  const toDeliver = dated.filter((d) => d.day >= a.today && d.day.slice(0, 7) === a.currentYm).map((d) => orderCashLeg(a.currentYm, d.order, false, a.arCode));
  const passed = dated.filter((d) => d.day < a.today);

  return {
    legs: [
      ...stillExpected(ofKind('DEP'), fromCustomers('DEP'), 0, RECEIVED),
      ...toDeliver,
      ...stillExpected(ofKind('BAL'), fromCustomers('BAL'), total(toDeliver), RECEIVED),
      ...stillExpected(otherIncome, onAccounts(otherIncome, received, [a.otherDebtorCode]), 0, RECEIVED),
      ...fundingLeft,
      ...bills,
      ...money.filter((l) => l.flow === 'out' && isPurchase(l)),
      ...costsLeft,
      ...stillExpected(payroll, onAccounts(payroll, paid, []), 0, PAID),
      ...inMonth(a.tf),
    ],
    passed: { orders: passed.length, sen: passed.reduce((n, d) => n + d.order.balanceSen, 0) },
  };
}
