import { isVoucherPayment } from '../../acc/voucher-payment';
import {
  PAYMENT_METHOD_CODES, PAYMENT_METHOD_CODE_TO_VALUE, PAYMENT_METHOD_DEFAULT_LABELS, type PaymentMethodCode,
} from '../shared/payment-methods';

/** One deposit payment on an order as the Collection report's Deposit view reads it, the method as keyed. */
export type DepositPaymentFact = {
  id: string; docNo: string; amountSen: number;
  method: string; provider: string | null; months: number | null; onlineType: string | null;
};

/** A deposit payment placed: the method it is counted under, the detail its order line shows, and what it cost (null = card money not matched yet). */
export type DepositPiece = { docNo: string; method: string; how: string; amountSen: number; chargeSen: number | null };

/** An order under one method: its part of the deposit paid that way, what that part cost, and the other methods the deposit came by. */
export type DepositMethodOrder = {
  docNo: string; depositSen: number; depositPct: number;
  chargeSen: number | null; chargePct: number | null; notMatched: number; how: string; alsoBy: string[];
};

/** One method a salesman's deposits came in by, or his orders with no deposit yet (method `none`). */
export type DepositMethodRow = {
  method: string; label: string;
  orders: number; totalSen: number; depositSen: number; depositPct: number; belowCount: number;
  chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number;
  sos: DepositMethodOrder[];
};

/** What a set of orders' deposits cost: the charges, their % of the deposit, and the card money not matched yet. */
export type DepositCharges = { chargeSen: number; chargePct: number; notMatched: number; notMatchedSen: number };

/** One of the company's payment_method rows, on or off. */
export type MethodOption = { value: string; label: string | null; sort_order: number | null };
export type MethodNames = { labelOf: (method: string) => string; rankOf: (method: string) => number };

export const NO_DEPOSIT = 'none';
const CONVERTED = 'converted';
const IMPORTED = 'imported';
const FALLBACK_RANK: Readonly<Record<string, number>> = { merchant: 1, transfer: 2, installment: 3, cash: 4, voucher: 5 };

const isCode = (m: string): m is PaymentMethodCode => (PAYMENT_METHOD_CODES as readonly string[]).includes(m);
const isCard = (method: string): boolean => method === 'merchant' || method === 'installment';
const pct1 = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const pct2 = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 10_000) / 100 : 0);

/** How the Deposit view names and orders the methods: the company's own label and place for a method it lists, the app's otherwise. */
export function methodNames(options: readonly MethodOption[]): MethodNames {
  const byValue = new Map(options.map((o) => [String(o.value), o]));
  const labelOf = (method: string): string => {
    if (method === NO_DEPOSIT) return 'No deposit yet';
    if (method === CONVERTED) return 'Converted between orders';
    if (method === IMPORTED) return 'From AutoCount';
    if (!isCode(method)) return method ? method.charAt(0).toUpperCase() + method.slice(1) : 'Not keyed';
    return byValue.get(PAYMENT_METHOD_CODE_TO_VALUE[method])?.label?.trim() || PAYMENT_METHOD_DEFAULT_LABELS[method];
  };
  const rankOf = (method: string): number => {
    if (method === NO_DEPOSIT) return 1_000;
    if (method === CONVERTED) return 900;
    if (method === IMPORTED) return 901;
    if (!isCode(method)) return 800;
    const at = byValue.get(PAYMENT_METHOD_CODE_TO_VALUE[method])?.sort_order;
    return at != null && Number.isFinite(Number(at)) ? Number(at) : (FALLBACK_RANK[method] ?? 800);
  };
  return { labelOf, rankOf };
}

/**
 * The method a deposit payment is counted under. A payment matched to a card
 * line is card money whatever it was keyed as, as Methods & charges reads it;
 * an instalment is Installment whether keyed as that method or as Merchant with
 * a plan; an old Bank transfer keyed with the Voucher sub-type is a voucher.
 */
export function depositMethodOf(p: DepositPaymentFact, matched: boolean): string {
  const instalment = p.method === 'installment' || (p.months != null && p.months > 0);
  if (matched || isCard(p.method)) return instalment ? 'installment' : 'merchant';
  if (isVoucherPayment(p.method, p.onlineType)) return 'voucher';
  return p.method;
}

/**
 * Each deposit payment placed under its method, with its detail and its cost:
 * `charges` are Merchant Recon's (readPaymentCharges); card money without one
 * is not matched yet, any other money costs nothing.
 */
export function depositPieces(
  payments: readonly DepositPaymentFact[],
  charges: ReadonlyMap<string, { chargeSen: number; acquirer: string | null }>,
  labelOf: (method: string) => string,
): DepositPiece[] {
  return payments.map((p) => {
    const card = charges.get(p.id) ?? null;
    const method = depositMethodOf(p, card != null);
    const how: string[] = [];
    if (isCard(method)) {
      const merchant = p.provider ?? card?.acquirer ?? null;
      if (merchant) how.push(merchant);
      if (method === 'installment' && p.months != null && p.months > 0) how.push(`${p.months} months`);
      if (p.method === IMPORTED) how.push('from AutoCount');
      else if (!isCard(p.method)) how.push(`keyed as ${labelOf(depositMethodOf(p, false))}`);
    } else if (method === 'transfer' && p.onlineType) {
      how.push(p.onlineType);
    }
    return { docNo: p.docNo, method, how: how.join(' · '), amountSen: p.amountSen, chargeSen: card ? card.chargeSen : isCard(method) ? null : 0 };
  });
}

/** What the deposits of `orders` cost, over `depositSen`, their deposit. */
export function depositCharges(orders: readonly { docNo: string }[], piecesOf: ReadonlyMap<string, readonly DepositPiece[]>, depositSen: number): DepositCharges {
  const out: DepositCharges = { chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0 };
  for (const o of orders) {
    for (const p of piecesOf.get(o.docNo) ?? []) {
      if (p.chargeSen != null) out.chargeSen += p.chargeSen;
      else { out.notMatched += 1; out.notMatchedSen += p.amountSen; }
    }
  }
  return { ...out, chargePct: pct2(out.chargeSen, depositSen) };
}

type Part = { sen: number; chargeSen: number; matched: number; notMatched: number; notMatchedSen: number; how: Set<string> };

/**
 * A salesman's deposit by method: each method his orders' deposits came in by,
 * in the company's order, an order paid two ways under each with its own part,
 * then the orders with no deposit yet. The methods' deposits add up to his
 * deposit and their charges to his charges; Order value and Below count an
 * order paid two ways under both.
 */
export function depositMethods(
  orders: readonly { docNo: string; totalSen: number; belowThreshold: boolean }[],
  piecesOf: ReadonlyMap<string, readonly DepositPiece[]>,
  names: MethodNames,
): DepositMethodRow[] {
  const rows = new Map<string, DepositMethodRow>();
  const rowFor = (method: string): DepositMethodRow => {
    const at = rows.get(method) ?? {
      method, label: names.labelOf(method), orders: 0, totalSen: 0, depositSen: 0, depositPct: 0, belowCount: 0,
      chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, sos: [],
    };
    rows.set(method, at);
    return at;
  };
  for (const o of orders) {
    const parts = new Map<string, Part>();
    for (const p of piecesOf.get(o.docNo) ?? []) {
      const at = parts.get(p.method) ?? { sen: 0, chargeSen: 0, matched: 0, notMatched: 0, notMatchedSen: 0, how: new Set<string>() };
      at.sen += p.amountSen;
      if (p.chargeSen == null) { at.notMatched += 1; at.notMatchedSen += p.amountSen; } else { at.chargeSen += p.chargeSen; at.matched += 1; }
      if (p.how) at.how.add(p.how);
      parts.set(p.method, at);
    }
    const kept = [...parts]
      .filter(([, v]) => v.sen !== 0 || v.chargeSen !== 0 || v.notMatched > 0)
      .sort(([a], [b]) => names.rankOf(a) - names.rankOf(b) || a.localeCompare(b));
    if (kept.length === 0) {
      const row = rowFor(NO_DEPOSIT);
      row.orders += 1;
      row.totalSen += o.totalSen;
      if (o.belowThreshold) row.belowCount += 1;
      row.sos.push({ docNo: o.docNo, depositSen: 0, depositPct: 0, chargeSen: null, chargePct: null, notMatched: 0, how: '', alsoBy: [] });
      continue;
    }
    for (const [method, v] of kept) {
      const row = rowFor(method);
      row.orders += 1;
      row.totalSen += o.totalSen;
      row.depositSen += v.sen;
      if (o.belowThreshold) row.belowCount += 1;
      row.chargeSen += v.chargeSen;
      row.notMatched += v.notMatched;
      row.notMatchedSen += v.notMatchedSen;
      const chargeSen = v.matched === 0 && v.notMatched > 0 ? null : v.chargeSen;
      row.sos.push({
        docNo: o.docNo, depositSen: v.sen, depositPct: pct1(v.sen, o.totalSen),
        chargeSen, chargePct: chargeSen == null ? null : pct2(chargeSen, v.sen), notMatched: v.notMatched,
        how: [...v.how].join(', '), alsoBy: kept.filter(([m]) => m !== method).map(([m]) => names.labelOf(m)),
      });
    }
  }
  return [...rows.values()]
    .map((r) => ({ ...r, depositPct: pct1(r.depositSen, r.totalSen), chargePct: pct2(r.chargeSen, r.depositSen) }))
    .sort((a, b) => names.rankOf(a.method) - names.rankOf(b.method) || a.label.localeCompare(b.label));
}
