// ----------------------------------------------------------------------------
// trade-finance-forecast — the Cash Flow's trade-finance plan (step 5 of the
// Hookka forecast port, docs/forecast-port-spec.md part 3; owner 2026-11-24
// 「开始做第 5 步」, D3: no limit, each draw repaid about two months after it —
// 「毕竟只是forecast，算2个月吧」).
//
// A facility is a liability account named TRADE FINANCE (Houzs: one, at
// Maybank). Its draws are the credits on it — manual journals, the opening
// balance among them — and its repayments the debits, payment vouchers whose
// other debit line is the interest. A draw still owed is repaid on the due date
// Finance typed on the voucher it paid, with the interest typed there (owner
// 2026-12-21; acc/tf-due); one with no date a tenor after it (60 days unless
// Finance sets another), and with no interest at Finance's rate per draw, else
// the last six repayments' interest over their principal. One already past due
// is repaid in the current month. The interest is on the interest account, as
// the vouchers book it.
//
// Planned draws: Finance names the suppliers the facility pays. Each of their
// dues — a bill the books still owe (on its planned day, else by the supplier's
// term, never by the due date on the bill unless the supplier has no term: owner
// 2026-12-29; past due in the current month) or, from the current month on, its
// figure or its part of a Forecast P&L purchase line after the same term (the
// current month's less what it billed in it already), less its rebates there —
// is drawn in its month unless unticked, and repaid a tenor later with its
// interest. No limit (D3).
// The drawdown sits on the facility as money in; the Cash Flow pays the same
// bills by the same rule, so the month nets to nothing and the cash leaves at
// repayment.
// Pure: no reads.
// ----------------------------------------------------------------------------

import { addMonthsYm, type CashLeg } from './cashflow-pnl-forecast';
import { daysBetween, type TfDue } from './tf-due';

/** The facility's tenor when Finance has set none (D3: two months). */
export const DEFAULT_TENOR_DAYS = 60;
const RATE_SAMPLE = 6;

/** A liability account named TRADE FINANCE that is not a bank account itself. */
export const isFacilityAccount = (a: { name: string; type: string | null; money: boolean }): boolean =>
  !a.money && String(a.type ?? '').toUpperCase() === 'LIABILITY' && /TRADE\s*FINANCE/i.test(a.name);

/** The lender, from the account's name: "TRADE FINANCE - MAYBANK" → "MAYBANK". */
export function lenderOf(name: string): string {
  const rest = name.replace(/^.*TRADE\s*FINANCE\s*[-–:]?\s*/i, '').trim();
  return rest || name;
}

export type FacilityLine = { date: string; debitSen: number; creditSen: number };
/** What Finance typed on the voucher a draw paid: the day the bank takes it back and its interest, null = not typed. */
export type DrawDue = { date: string; interestSen: number | null; pvNumber: string };
/** A draw still owed; `due` null = no date typed for it, so the tenor says when. */
export type OpenDraw = { date: string; sen: number; due: DrawDue | null };

const EPOCH = '1970-01-01';
const daysApart = (a: string, b: string): number => Math.abs(daysBetween(a, b));
const byDate = (a: { date: string }, b: { date: string }): number => a.date.localeCompare(b.date);

/** The draws still owed, together the facility's balance. `owed`: the vouchers with a due date still to be repaid
    (acc/tf-due openTfDues), each the draw of its own amount nearest its date. Any other draw is gone once a
    repayment of the same amount follows it. A repayment that matches no draw pays the soonest due of those made by
    then; what they do not take, the soonest due of all. */
export function openDraws(lines: readonly FacilityLine[], owed: readonly TfDue[], tenorDays: number): OpenDraw[] {
  const draws: OpenDraw[] = lines.filter((l) => l.creditSen > 0).map((l) => ({ date: l.date, sen: l.creditSen, due: null })).sort(byDate);
  for (const v of owed) {
    const own = draws.filter((d) => d.due === null && d.sen === v.amountSen)
      .sort((a, b) => daysApart(a.date, v.voucherDate) - daysApart(b.date, v.voucherDate)).at(0);
    if (own) own.due = { date: v.dueDate, interestSen: v.interestSen, pvNumber: v.pvNumber };
  }
  const repaid = new Set<OpenDraw>();
  const unmatched: FacilityLine[] = [];
  for (const l of lines.filter((x) => x.debitSen > 0).sort(byDate)) {
    const own = draws.find((d) => d.due === null && !repaid.has(d) && d.sen === l.debitSen && d.date <= l.date);
    if (own) repaid.add(own);
    else unmatched.push(l);
  }
  const dueDay = (d: OpenDraw): number => (d.due ? daysBetween(EPOCH, d.due.date) : daysBetween(EPOCH, d.date) + tenorDays);
  const left = draws.filter((d) => !repaid.has(d)).sort((a, b) => dueDay(a) - dueDay(b));
  const payOff = (sen: number, madeBy: string | null): number => left.reduce((rest, d) => {
    const take = madeBy === null || d.date <= madeBy ? Math.min(rest, d.sen) : 0;
    d.sen -= take;
    return rest - take;
  }, sen);
  payOff(unmatched.reduce((ahead, l) => ahead + payOff(l.debitSen, l.date), 0), null);
  return left.filter((d) => d.sen > 0).sort(byDate);
}

/** Interest per draw, in basis points: the last six repayments' interest over their principal, averaged. */
export function defaultRateBp(repayments: ReadonlyArray<{ date: string; principalSen: number; interestSen: number }>): number {
  const rates = [...repayments].filter((r) => r.principalSen > 0 && r.interestSen > 0)
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, RATE_SAMPLE).map((r) => (r.interestSen / r.principalSen) * 10_000);
  return rates.length > 0 ? Math.round(rates.reduce((s, r) => s + r, 0) / rates.length) : 0;
}

/** The month a draw made in `ym` is repaid: a tenor later, in whole months. */
export const repayYm = (ym: string, tenorDays: number): string => addMonthsYm(ym, Math.max(0, Math.round(tenorDays / 30)));
/** A draw's interest at `rateBp` per draw. */
export const interestOf = (principalSen: number, rateBp: number): number => Math.round((principalSen * rateBp) / 10_000);

/** What a chosen supplier is due in a month: from bills the books owe, and from the Forecast P&L. */
export type Due = { billSen: number; forecastSen: number };
/** Supplier id → month → what is due. */
export type Dues = Record<string, Record<string, Due>>;

/** The chosen suppliers' dues by month: an owed bill in its month (past due in
    the current one), a Forecast P&L figure in its month, below zero for a rebate
    off it; nothing past `lastYm`. */
export function supplierDues(o: {
  currentYm: string; lastYm: string; chosen: ReadonlySet<string>;
  bills: ReadonlyArray<{ supplierId: string; ym: string; sen: number }>;
  forecast: ReadonlyArray<{ supplierId: string; ym: string; sen: number }>;
}): Dues {
  const out: Dues = {};
  const add = (id: string, ym: string, sen: number, part: keyof Due): void => {
    if (!o.chosen.has(id) || sen === 0) return;
    const at = ym < o.currentYm ? o.currentYm : ym;
    if (at > o.lastYm) return;
    const cell = ((out[id] ??= {})[at] ??= { billSen: 0, forecastSen: 0 });
    cell[part] += sen;
  };
  for (const b of o.bills) if (b.sen > 0) add(b.supplierId, b.ym, b.sen, 'billSen');
  for (const f of o.forecast) if (f.ym >= o.currentYm) add(f.supplierId, f.ym, f.sen, 'forecastSen');
  return out;
}

/** Month → supplier ids unticked by hand. */
export type Off = Record<string, string[]>;
const ticked = (off: Off, ym: string, id: string): boolean => !(off[ym] ?? []).includes(id);

export type TfPlanInput = {
  currentYm: string;
  facility: { code: string; name: string; lender: string };
  interest: { code: string; name: string } | null;
  tenorDays: number;
  rateBp: number;
  open: readonly OpenDraw[];
  dues: Dues;
  off: Off;
  supplierName: (id: string) => string;
};

export type TfMonth = { ym: string; drawSen: number; repaySen: number; interestSen: number; owedSen: number };

const monthTitle = (ym: string): string => new Date(`${ym}-01T00:00:00Z`).toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });

/** The facility's legs — the owed draws repaid, the planned draws and their
    repayment — and its months from the current one: drawn, repaid, the
    interest paid, what is owed at the month's end. */
export function tfPlan(input: TfPlanInput, months: readonly string[]): { legs: CashLeg[]; schedule: TfMonth[] } {
  const { currentYm, facility, interest, tenorDays, rateBp } = input;
  const legs: CashLeg[] = [];
  const repaid = new Map<string, number>();
  const charged = new Map<string, number>();
  const base = { source: 'tf' as const, ref: null, party: facility.lender, who: null };
  const repay = (ym: string, fromYm: string, sen: number, typedInterestSen: number | null, note: string): void => {
    legs.push({ ...base, ym, fromYm, flow: 'out', code: facility.code, key: facility.code, name: facility.name, sen, note });
    repaid.set(ym, (repaid.get(ym) ?? 0) + sen);
    const i = typedInterestSen ?? interestOf(sen, rateBp);
    if (interest && i > 0) {
      legs.push({ ...base, ym, fromYm, flow: 'out', code: interest.code, key: interest.code, name: interest.name, sen: i, note: `interest on it · ${note}` });
      charged.set(ym, (charged.get(ym) ?? 0) + i);
    }
  };
  const tenorWords = `${Math.round(tenorDays / 30)} months after`;
  for (const d of input.open) {
    const due = d.due ? d.due.date.slice(0, 7) : repayYm(d.date.slice(0, 7), tenorDays);
    const when = d.due ? `due ${d.due.date} as typed on ${d.due.pvNumber}` : `repaid ${tenorWords}`;
    repay(due < currentYm ? currentYm : due, d.date.slice(0, 7), d.sen, d.due?.interestSen ?? null, `drawn ${d.date}, ${when}${due < currentYm ? ' (past due)' : ''}`);
  }
  const drawn = new Map<string, number>();
  for (const ym of [...new Set(Object.values(input.dues).flatMap((m) => Object.keys(m)))].sort()) {
    const ids = Object.keys(input.dues).filter((id) => {
      const cell = (input.dues as Partial<Record<string, Partial<Record<string, Due>>>>)[id]?.[ym];
      return cell != null && cell.billSen + cell.forecastSen > 0 && ticked(input.off, ym, id);
    }).sort((a, b) => input.supplierName(a).localeCompare(input.supplierName(b)));
    const sen = ids.reduce((s, id) => { const c = input.dues[id]![ym]!; return s + c.billSen + c.forecastSen; }, 0);
    if (sen <= 0) continue;
    drawn.set(ym, sen);
    legs.push({ ...base, ym, fromYm: ym, flow: 'in', code: facility.code, key: `${facility.code}:PLAN`, name: 'Drawdown — planned', sen, note: `pays ${ids.map(input.supplierName).join(', ')} · forecast only` });
    repay(repayYm(ym, tenorDays), ym, sen, null, `the ${monthTitle(ym)} drawdown, repaid ${tenorWords}`);
  }
  let owed = input.open.reduce((s, d) => s + d.sen, 0);
  const schedule = months.map((ym) => {
    const drawSen = drawn.get(ym) ?? 0;
    const repaySen = repaid.get(ym) ?? 0;
    owed += drawSen - repaySen;
    return { ym, drawSen, repaySen, interestSen: charged.get(ym) ?? 0, owedSen: owed };
  });
  return { legs, schedule };
}
