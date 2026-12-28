// ----------------------------------------------------------------------------
// cashflow-opening-forecast — what the Cash Flow's P&L forecast column takes
// from the books (owner 2026-12-18 「两个都修」), so that its Balance c/f is
// the bank balance to expect:
//   · the supplier bills owed, each paid on its planned day, else its due date,
//     else its month and the supplier's term (owner 2026-11-24): in the current
//     month those owed when it began, past due included; in a later month those
//     still owed today (owner 2026-12-28);
//   · last month's payroll: what its journals credited to the accruals, paid
//     in the current month on those accounts, where the actual payment lands;
//   · loans, hire purchase and the tax instalments: a third of what the bank
//     paid on each over the last 3 complete months, every month, unless
//     Finance keys the month in Capex & financing (a keyed 0: none that month).
// A forecast month before the current one adds no purchase and no salary from
// the current month on: the books' figures above stand for them. Pure: no reads.
// ----------------------------------------------------------------------------

import { billCashLegs, billMonth, type DueBill } from './cashflow-docs-forecast';
import { monthTitle, type CashLeg } from './cashflow-pnl-forecast';
import type { KeyedInputs } from './forecast-inputs';

/** The bills the books owe, as the P&L forecast column pays them, each in its month up to `lastYm`: in the current month
    those owed when it began (`then`), one already past its time on the creditor control's own row; in a later month those
    still owed today (`now`; owner 2026-12-28: it opens from the running month as paid so far, so a bill paid early is gone).
    One dated in the current month is left to the month's purchases and costs. The suppliers whose bills wait a month for
    want of a payment term are named by code. */
export function openingBillLegs(a: {
  currentYm: string; lastYm: string; ap: { code: string; name: string }; then: readonly DueBill[]; now: readonly DueBill[];
}): { legs: CashLeg[]; flaggedSuppliers: string[] } {
  const legs: CashLeg[] = [];
  const flagged = new Set<string>();
  const pay = (b: DueBill, ym: string, late: boolean): void => {
    if (!(b.sen > 0) || ym > a.lastYm) return;
    if (billMonth(b).byTerm && b.term.flagged && b.supplierCode) flagged.add(b.supplierCode);
    legs.push(...billCashLegs(ym, b, late, a.ap));
  };
  for (const b of a.then) if (billMonth(b).ym <= a.currentYm) pay(b, a.currentYm, billMonth(b).ym < a.currentYm);
  for (const b of a.now) if (billMonth(b).ym > a.currentYm && b.date.slice(0, 7) < a.currentYm) pay(b, billMonth(b).ym, false);
  return { legs, flaggedSuppliers: [...flagged].sort() };
}

/** A journal line as the books carry it. */
export type BookLine = {
  je_no: string; source_type: string | null; account_code: string;
  debit_sen: number | string | null; credit_sen: number | string | null;
};

const debitLess = (l: BookLine): number => Number(l.debit_sen ?? 0) - Number(l.credit_sen ?? 0);
const BILL_SOURCES: ReadonlySet<string> = new Set(['PI', 'API']);
/** Who the payroll is paid to, in the forecast's entries. */
export const PAYROLL_PARTY = 'Payroll';

/** Last month's payroll still to pay, paid in the current month: what the journals that charge a salary line — not
    a supplier bill (paid as the bills are) and moving no money (paid already) — credited to a liability other than
    the creditor controls, account by account. `lines`: every line of the journals that touch a salary line. */
export function payrollLegs(a: {
  lines: readonly BookLine[]; salaryCodes: ReadonlySet<string>; money: ReadonlySet<string>;
  liabilities: ReadonlySet<string>; controls: ReadonlySet<string>;
  lastYm: string; currentYm: string; nameOf: (code: string) => string;
}): CashLeg[] {
  const byJe = new Map<string, BookLine[]>();
  for (const l of a.lines) byJe.set(l.je_no, [...(byJe.get(l.je_no) ?? []), l]);
  const owed = new Map<string, number>();
  for (const ls of byJe.values()) {
    if (ls.some((l) => BILL_SOURCES.has(String(l.source_type ?? '').toUpperCase()))) continue;
    if (ls.some((l) => a.money.has(l.account_code))) continue;
    if (!ls.some((l) => a.salaryCodes.has(l.account_code) && debitLess(l) > 0)) continue;
    const credited = new Map<string, number>();
    for (const l of ls) {
      if (!a.liabilities.has(l.account_code) || a.controls.has(l.account_code)) continue;
      credited.set(l.account_code, (credited.get(l.account_code) ?? 0) - debitLess(l));
    }
    for (const [code, sen] of credited) if (sen > 0) owed.set(code, (owed.get(code) ?? 0) + sen);
  }
  return [...owed].sort(([x], [y]) => x.localeCompare(y)).map(([code, sen]) => ({
    ym: a.currentYm, fromYm: a.lastYm, ref: null, source: 'books' as const, flow: 'out' as const, code, key: code, name: a.nameOf(code), sen,
    party: PAYROLL_PARTY, who: null, note: `${monthTitle(a.lastYm)} payroll in the books · paid the month after`,
  }));
}

const LOAN_OR_HP = /\bLOANS?\b|\bBORROWINGS?\b|\bHP\b|HIRE[\s-]*PURCHASE/i;
const NOT_AN_INSTALMENT = /INTEREST|SUSPENSE|DIRECTOR|RELATED|SHAREHOLDER|AMOUNT\s+DUE/i;
const TAX_INSTALMENT = /\bTAX\b.*\bPRE-?\s*PAY|\bPRE-?\s*PAID\s+TAX\b|\bTAX\b.*\bINSTAL/i;

/** An account the bank takes an instalment on every month: a loan or hire-purchase creditor — not its interest, not
    a director's, shareholder's or related party's loan, not a trade-finance facility (it has its own plan) — or the
    tax instalments (tax prepayment) account. `type`: the chart's account type, upper case. */
export function isInstalmentAccount(a: { name: string; type: string; facility: boolean }): boolean {
  if (a.facility) return false;
  if (a.type === 'LIABILITY') return LOAN_OR_HP.test(a.name) && !NOT_AN_INSTALMENT.test(a.name);
  if (a.type === 'ASSET') return TAX_INSTALMENT.test(a.name);
  return false;
}

/** What the bank paid on each account, journal by journal: a journal that moves money and leaves the account a net
    debit (an instalment paid) counts; one that leaves it a net credit (a loan drawn, a refund) does not. Account
    code → sen. `lines`: the accounts' own lines. */
export function paidOutByAccount(lines: readonly BookLine[], moneyJes: ReadonlySet<string>): Map<string, number> {
  const byJe = new Map<string, Map<string, number>>();
  for (const l of lines) {
    if (!moneyJes.has(l.je_no)) continue;
    const at = byJe.get(l.je_no) ?? new Map<string, number>();
    at.set(l.account_code, (at.get(l.account_code) ?? 0) + debitLess(l));
    byJe.set(l.je_no, at);
  }
  const out = new Map<string, number>();
  for (const at of byJe.values()) for (const [code, sen] of at) if (sen > 0) out.set(code, (out.get(code) ?? 0) + sen);
  return out;
}

/** How many months the instalments are averaged over: the measured window's. */
export const INSTALMENT_MONTHS = 3;
/** Who an averaged instalment comes from, in the forecast's entries. */
export const INSTALMENT_PARTY = 'Last 3 months’ average';

/** A month's instalment on each account: the window's payments over its months, to the sen; none left at nothing. */
export function monthlyInstalments(paid: ReadonlyMap<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [code, sen] of paid) {
    const each = Math.round(sen / INSTALMENT_MONTHS);
    if (each > 0) out.set(code, each);
  }
  return out;
}

/** Each instalment in each of `months`, money out on its own account — unless Finance keyed that account and month
    in Capex & financing, a keyed 0 included. `perMonth`: account → sen a month; `measured`: the window it is from. */
export function instalmentLegs(a: {
  months: readonly string[]; perMonth: ReadonlyMap<string, number>; keyed: KeyedInputs;
  nameOf: (code: string) => string; measured: { from: string; to: string };
}): CashLeg[] {
  const over = `${monthTitle(a.measured.from.slice(0, 7))} to ${monthTitle(a.measured.to.slice(0, 7))}`;
  const legs: CashLeg[] = [];
  for (const ym of a.months) {
    const keyed = a.keyed[ym] ?? {};
    for (const [code, sen] of [...a.perMonth].sort(([x], [y]) => x.localeCompare(y))) {
      if (!(sen > 0) || Object.hasOwn(keyed, code)) continue;
      legs.push({
        ym, fromYm: ym, ref: null, source: 'input', flow: 'out', code, key: code, name: a.nameOf(code), sen,
        party: INSTALMENT_PARTY, who: null, note: `Nothing keyed for the month · a third of what the bank paid ${over}`,
      });
    }
  }
  return legs;
}

/** A Forecast P&L purchase or salary of a month before the current one, landing in the current month or later:
    the books' owed bills and last month's payroll stand for it. */
export const supersededByBooks = (l: CashLeg, currentYm: string): boolean => l.group == null && l.fromYm < currentYm && l.ym >= currentYm;
