// ----------------------------------------------------------------------------
// cashflow-pnl-forecast — the Forecast P&L as cash, month by month: the Cash
// Flow's "P&L forecast" column (step 2 of the Hookka forecast port,
// docs/forecast-port-spec.md part 1, Hookka `buildPnlForecastLegs`).
//
// Each forecast month's figures (scm/shared/forecast-pnl monthFigures — the
// page's own, the supplier split included) become money moving in the month
// it is expected:
//   · sales arrive by the last 3 complete months' customer receipts measured
//     against their order month, each as a Deposit or a Settlement (owner
//     2026-11-24, D2: the deposit counts in the order month, the balance
//     follows delivery; every customer COD, D1) — on the debtor control; a
//     month whose sales are worked out from the orders (owner 2026-12-18,
//     scm/shared/forecast-auto.ts) is already timed: its deposits and its
//     balances arrive in it;
//   · a purchase line pays each of its suppliers — a figure typed for one, or
//     its part by what was bought from each lately (owner 2026-12-21) — after
//     the supplier's own payment term; Other, a supplier without a usable term
//     (owner 2026-11-24: he fills the terms in) and a line nobody billed
//     lately, a month later;
//   · salaries — the P&L layout's Salary & related lines — the month after
//     (they are accrued at month end and paid the next month);
//   · every other cost, other income and taxation in its own month;
//   · non-cash lines (depreciation, amortisation, write-offs, stock) are left
//     out and named.
// From the current month on (owner 2026-12-22, acc/cashflow-collection.ts) the
// sales come in as the month's new orders times the deposit rate and its
// Forecast P&L sales times the settlement rate, and a company selling at fairs
// pays the fairs' costs from the Performance view, each line on its own delay,
// in place of the Forecast P&L lines they stand for.
// A leg names the account the Cash Flow places it on, so the forecast lands on
// the same line of the same tree as the actual money. Pure: no reads.
// ----------------------------------------------------------------------------

import { shareByWeight } from './product-profit';
import {
  OTHER_SUPPLIER, blockOfSection, isPurchaseAccount, monthFigures,
  type ForecastAccount, type ForecastGrid, type SupplierGrid, type SupplierPurchases,
} from '../scm/shared/forecast-pnl';
import type { TimedSales } from '../scm/shared/forecast-auto';
import { FAIR_COST_KEYS, FAIR_COST_LAG, fairCostLabel, pctText, type CollectedMonth, type CollectionPlan } from './cashflow-collection';

export type TermInfo = { months: number; flagged: boolean };

/** A supplier's payment term → whole months after the bill. The supplier
    page's own choices: COD, Advance Payment and the two split terms (50/50,
    30/70 — the deposit before, the rest on delivery) are the same month;
    NET n and "n days" round n / 30; "n months" is n. Blank or anything else
    is a month later and flagged, so the page can name it. */
export function parseTermMonths(raw: string | null): TermInfo {
  const s = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!s) return { months: 1, flagged: true };
  const compact = s.replace(/[.\s]/g, '');
  if (compact === 'COD' || compact === 'CASH' || compact === 'ADVANCEPAYMENT' || compact === '50/50' || compact === '30/70') return { months: 0, flagged: false };
  let m = /^NET ?(\d{1,3})$/.exec(s);
  if (m) return { months: Math.round(Number(m[1]) / 30), flagged: false };
  m = /^(\d{1,3}) ?DAYS?$/.exec(s);
  if (m) return { months: Math.round(Number(m[1]) / 30), flagged: false };
  m = /^(\d{1,2}) ?MONTHS?$/.exec(s);
  if (m) return { months: Number(m[1]), flagged: false };
  return { months: 1, flagged: true };
}

/** "2026-11" + 2 → "2027-01". */
export function addMonthsYm(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/** Whole months from `from` to `to` (both YYYY-MM), negative when `to` is earlier. */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number) as [number, number];
  const [ty, tm] = to.split('-').map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

/** The window the timings are measured over: the 3 complete months before today's. */
export function measuredWindow(today: string): { from: string; to: string } {
  const current = today.slice(0, 7);
  const last = addMonthsYm(current, -1);
  const [y, m] = last.split('-').map(Number) as [number, number];
  const end = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${addMonthsYm(current, -3)}-01`, to: `${last}-${String(end).padStart(2, '0')}` };
}

export type ReceiptKind = 'DEP' | 'BAL';
/** The customers' money by kind and delay after the order month. */
export type ReceiptMix = Array<{ kind: ReceiptKind; months: number; weight: number }>;

/** The receipts mix from (kind, delay, amount) rows; a delay before the order
    month counts as the order month. Nothing to go by = everything in the
    order month as a deposit (every customer COD, D1). */
export function receiptMixOf(rows: Iterable<{ kind: ReceiptKind; months: number; sen: number }>): ReceiptMix {
  const by = new Map<string, { kind: ReceiptKind; months: number; weight: number }>();
  for (const r of rows) {
    if (!(r.sen > 0) || !Number.isInteger(r.months)) continue;
    const months = Math.max(0, r.months);
    const k = `${r.kind}:${months}`;
    const at = by.get(k) ?? { kind: r.kind, months, weight: 0 };
    at.weight += r.sen;
    by.set(k, at);
  }
  const mix = [...by.values()].sort((a, b) => a.months - b.months || (a.kind === b.kind ? 0 : a.kind === 'DEP' ? -1 : 1));
  return mix.length > 0 ? mix : [{ kind: 'DEP', months: 0, weight: 1 }];
}

/** An amount in whole sen spread over weights; the parts add back to it exactly. */
export function spreadSen<T extends { weight: number }>(sen: number, mix: T[]): Array<T & { sen: number }> {
  const parts = shareByWeight(sen, mix.map((m) => m.weight));
  return mix.map((m, i) => ({ ...m, sen: parts[i] ?? 0 })).filter((p) => p.sen !== 0);
}

/** Lines whose P&L amount moves no cash. */
export const isNonCashName = (name: string): boolean => /DEPRECIATION|AMORTI[SZ]ATION|WRITTEN OFF|WRITE[- ]?OFF|\bSTOCKS?\b/i.test(name);

/** Whose money a leg is, when it is one party's: an order's customer, the supplier of a bill or of its part of a
    purchase line. `code`: the party's own code, null when it has none; its name is the leg's `party`. */
export type LegParty = { kind: 'customer' | 'supplier'; code: string | null };

/** One forecast money movement, on the account the Cash Flow places it on. */
export type CashLeg = {
  ym: string;
  fromYm: string;
  ref: string | null;
  source: 'pnl' | 'input' | 'order' | 'bill' | 'tf' | 'books';
  flow: 'in' | 'out';
  code: string;
  key: string;
  name: string;
  group?: { id: ReceiptKind; label: string };
  sen: number;
  party: string;
  who: LegParty | null;
  note: string;
};

/** The debtor control's forecast row, under its Deposit and its Settlement. */
export const FORECAST_ROW_NAME = 'Forecast sales';
const FORECAST_CUSTOMERS: LegParty = { kind: 'customer', code: 'FC' };
const NEW_SUPPLIERS: LegParty = { kind: 'supplier', code: 'NEW' };
const KIND_LABEL: Record<ReceiptKind, string> = { DEP: 'Deposit', BAL: 'Settlement' };

export type PnlCashInput = {
  grid: ForecastGrid;
  suppliers: SupplierGrid;
  purchases: SupplierPurchases;
  timedSales: Readonly<Record<string, TimedSales>>;
  accounts: ForecastAccount[];
  arCode: string;
  receiptMix: ReceiptMix;
  supplierTerm: (id: string) => TermInfo;
  supplierName: (id: string) => string;
  supplierCode: (id: string) => string | null;
  salaryCodes: ReadonlySet<string>;
  /** null: the receipts mix and the Forecast P&L's own lines in every month. */
  collection: CollectionPlan | null;
};

const monthWords = (n: number): string => (n === 0 ? 'the same month' : n === 1 ? 'a month later' : `${n} months later`);
/** "2026-11" → "Nov 2026". */
export const monthTitle = (ym: string): string =>
  new Date(`${ym}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A month's customers' money by the collection plan; null when the plan does not reach it or lacks a rate or a base. */
function collectedOf(plan: CollectionPlan | null, S: string, salesSen: number): CollectedMonth | null {
  if (!plan || S < plan.from || !Object.prototype.hasOwnProperty.call(plan.newOrders, S)) return null;
  const r = plan.rates(S);
  if (r.depositBp === null || r.settlementBp === null) return null;
  const newOrdersSen = plan.newOrders[S]!;
  return {
    month: S,
    newOrdersSen, depositBp: r.depositBp, depositTyped: r.depositTyped, depositSen: Math.round((newOrdersSen * r.depositBp) / 10_000),
    salesSen, settlementBp: r.settlementBp, settlementTyped: r.settlementTyped, settlementSen: Math.round((salesSen * r.settlementBp) / 10_000),
  };
}

/** Every stored forecast month as cash legs, with the lines left out as
    non-cash and the suppliers timed a month later for want of a term;
    `collected`: the months whose sales came in by the collection plan. */
export function buildPnlCashLegs(input: PnlCashInput): { legs: CashLeg[]; nonCash: Array<{ code: string; name: string }>; flagged: string[]; collected: CollectedMonth[] } {
  const legs: CashLeg[] = [];
  const nonCash = new Map<string, string>();
  const flagged = new Set<string>();
  const collected: CollectedMonth[] = [];
  const byCode = new Map(input.accounts.map((a) => [a.code, a]));
  const fairs = input.collection?.fairs ?? null;
  const fairCodes = new Set(Object.values(fairs?.accounts ?? {}).flatMap((list) => (list ?? []).map((a) => a.code)));
  for (const S of Object.keys(input.grid).sort()) {
    const f = monthFigures(input.grid[S] ?? {}, input.suppliers[S] ?? {}, input.accounts, input.purchases);
    const from = `${monthTitle(S)} Forecast P&L`;
    const timed = Object.prototype.hasOwnProperty.call(input.timedSales, S) ? input.timedSales[S]! : null;
    const c = collectedOf(input.collection, S, f.salesSen);
    if (c) collected.push(c);
    const typedWord = (typed: boolean): string => (typed ? ' (typed)' : '');
    const parts = c
      ? [
        { kind: 'DEP' as const, months: 0, sen: c.depositSen, how: `${pctText(c.depositBp)}${typedWord(c.depositTyped)} of the month's new orders` },
        { kind: 'BAL' as const, months: 0, sen: c.settlementSen, how: `${pctText(c.settlementBp)}${typedWord(c.settlementTyped)} of the month's Forecast P&L sales` },
      ].filter((p) => p.sen !== 0)
      : timed
      ? [
        { kind: 'DEP' as const, months: 0, sen: timed.depositSen, how: "deposits on the month's new orders" },
        { kind: 'BAL' as const, months: 0, sen: f.salesSen - timed.depositSen, how: 'balances of the orders due this month' },
      ].filter((p) => p.sen !== 0)
      : spreadSen(f.salesSen, input.receiptMix).map((p) => ({ ...p, how: `${monthWords(p.months)} after the order month` }));
    for (const p of parts) {
      legs.push({
        ym: addMonthsYm(S, p.months), fromYm: S, ref: null, source: 'pnl', flow: 'in', code: input.arCode, key: `${input.arCode}:${p.kind}:FC`, name: FORECAST_ROW_NAME,
        group: { id: p.kind, label: KIND_LABEL[p.kind] }, sen: p.sen, party: FORECAST_ROW_NAME, who: FORECAST_CUSTOMERS,
        note: `${from} sales · ${KIND_LABEL[p.kind].toLowerCase()} · ${p.how}`,
      });
    }
    const fairsHere = fairs && input.collection && S >= input.collection.from && S <= fairs.through ? fairs : null;
    for (const l of f.lines) {
      if (l.block === 'tradingIncome' || l.amountSen === 0) continue;
      const a = byCode.get(l.code);
      if (!a) continue;
      if (fairsHere && l.block === 'expenses' && fairCodes.has(l.code)) continue;
      const leg = (ym: string, sen: number, party: string, who: LegParty | null, note: string): void => {
        if (sen === 0) return;
        legs.push({ ym, fromYm: S, ref: null, source: 'pnl', flow: l.block === 'otherIncome' ? 'in' : 'out', code: l.code, key: l.code, name: l.name, sen, party, who, note });
      };
      if (blockOfSection(a.section) === 'costOfSales' && isPurchaseAccount(a)) {
        for (const s of l.bySupplier) {
          const other = s.supplierId === OTHER_SUPPLIER;
          const term = other ? { months: 1, flagged: false } : input.supplierTerm(s.supplierId);
          if (term.flagged) flagged.add(s.supplierId);
          leg(addMonthsYm(S, term.months), s.amountSen, other ? 'Other (new suppliers)' : input.supplierName(s.supplierId), other ? NEW_SUPPLIERS : { kind: 'supplier', code: input.supplierCode(s.supplierId) },
            `${from} · ${s.keyed === 'share' ? 'its part by the last 3 months of purchases · ' : ''}paid ${monthWords(term.months)}${term.flagged ? ' (no payment term set)' : ''}`);
        }
        if (l.bySupplier.length === 0) leg(addMonthsYm(S, 1), l.amountSen, l.name, null, `${from} · paid ${monthWords(1)} (no supplier billed it in the last 3 months)`);
        continue;
      }
      if (isNonCashName(l.name)) { nonCash.set(l.code, l.name); continue; }
      if (l.block === 'expenses' && input.salaryCodes.has(l.code)) {
        leg(addMonthsYm(S, 1), l.amountSen, l.name, null, `${from} · paid the month after`);
        continue;
      }
      leg(S, l.amountSen, l.name, null, from);
    }
    if (fairsHere) legs.push(...fairCostLegs(fairsHere, S, f.lines));
  }
  return {
    legs,
    nonCash: [...nonCash].map(([code, name]) => ({ code, name })).sort((x, y) => x.code.localeCompare(y.code)),
    flagged: [...flagged].sort(),
    collected,
  };
}

/** The fairs starting in `S`: each cost line on the account it stands for that carries the most of the month's Forecast
    P&L (the first, when none does), paid its own months later. */
function fairCostLegs(fairs: NonNullable<CollectionPlan['fairs']>, S: string, lines: ReadonlyArray<{ code: string; amountSen: number }>): CashLeg[] {
  const out: CashLeg[] = [];
  const own = fairs.months[S] ?? {};
  for (const key of FAIR_COST_KEYS) {
    const sen = own[key] ?? 0;
    const homes = fairs.accounts[key] ?? [];
    if (sen === 0 || homes.length === 0) continue;
    const carried = (code: string): number => Math.abs(lines.find((l) => l.code === code)?.amountSen ?? 0);
    const home = homes.reduce((best, a) => (carried(a.code) > carried(best.code) ? a : best), homes[0]!);
    const lag = FAIR_COST_LAG[key];
    out.push({
      ym: addMonthsYm(S, lag), fromYm: S, ref: null, source: 'pnl', flow: 'out', code: home.code, key: home.code, name: home.name, sen,
      party: home.name, who: null, note: `${monthTitle(S)} fairs, Forecast Performance · ${fairCostLabel(key)} · paid ${monthWords(lag)}`,
    });
  }
  return out;
}

/** The months a forecast column shows: the range asked, then — when it
    reaches the current month — every later month the legs reach, at most a
    year past the current month. A month after the current one is `future`. */
export const FORECAST_MONTHS_AHEAD = 12;
export function forecastMonths(from: string, to: string, currentYm: string, legs: readonly CashLeg[]): Array<{ month: string; future: boolean }> {
  const out: Array<{ month: string; future: boolean }> = [];
  for (let ym = from; ym <= to; ym = addMonthsYm(ym, 1)) out.push({ month: ym, future: ym > currentYm });
  if (to < currentYm) return out;
  const cap = addMonthsYm(currentYm, FORECAST_MONTHS_AHEAD);
  let last = to;
  for (const l of legs) if (l.ym > last && l.ym <= cap) last = l.ym;
  for (let ym = addMonthsYm(to, 1); ym <= last; ym = addMonthsYm(ym, 1)) out.push({ month: ym, future: true });
  return out;
}
