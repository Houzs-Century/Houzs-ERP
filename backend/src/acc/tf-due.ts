/**
 * A payment made with trade finance (owner 2026-12-17: 用 Trade Finance 还 Supplier 的情况下，我需要做 Payment 的时候可以放 Due Date) and the day the bank must be repaid.
 * `amountSen` is the principal, the voucher's total in MYR. `interestSen` / `feeSen` are repaid with it, as typed from the bank's notice (owner 2026-12-18: 会有手续费和利息); null = not typed.
 */
export type TfDue = {
  pvId: string;
  pvNumber: string;
  payee: string;
  paidFrom: string;
  voucherDate: string;
  dueDate: string;
  amountSen: number;
  interestSen: number | null;
  feeSen: number | null;
};

/** A debit on a trade finance account, in MYR: the bank repaid, by a posted entry or a payment voucher not approved yet. */
export type TfRepayment = { date: string; amountSen: number; ref: string };

export type TfDueState = 'overdue' | 'today' | 'upcoming';

/** A repayment still owed on `asOf`; `daysLeft` is negative once the due date has passed; `repaySen` = principal + interest + fee. */
export type OpenTfDue = TfDue & { state: TfDueState; daysLeft: number; repaySen: number };

/** What the bank takes on the due date: the principal plus the interest and fee typed beside it. */
export const tfRepaySen = (d: Pick<TfDue, 'amountSen' | 'interestSen' | 'feeSen'>): number => d.amountSen + (d.interestSen ?? 0) + (d.feeSen ?? 0);

const DAY_MS = 86_400_000;

/** Whole days from `from` to `to`, both YYYY-MM-DD. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

export const tfDueState = (daysLeft: number): TfDueState => (daysLeft < 0 ? 'overdue' : daysLeft === 0 ? 'today' : 'upcoming');

/**
 * The trade finance repayments still owed on `asOf`, soonest due first.
 *
 * Finance repays the bank principal for principal: on production every settlement
 * on the trade finance account equalled the payment it financed (read 2026-12-17),
 * the interest going to its own line on another account, so a payment counts as
 * repaid by a debit of its principal in MYR dated on or after the payment. One
 * debit repays one payment. When several payments share an amount, the debit
 * dated nearest a payment's due date goes to that payment, closest pairs first,
 * so a repayment made on its own due date is never taken by an older payment of
 * the same amount.
 */
export function openTfDues(dues: TfDue[], repayments: TfRepayment[], asOf: string): OpenTfDue[] {
  const owed = dues.filter((d) => d.voucherDate <= asOf && d.amountSen > 0);
  const paid = repayments.filter((r) => r.date <= asOf && r.amountSen > 0);
  const pairs: Array<{ due: number; repayment: number; gap: number }> = [];
  owed.forEach((d, di) => {
    paid.forEach((r, ri) => {
      if (r.amountSen === d.amountSen && r.date >= d.voucherDate) {
        pairs.push({ due: di, repayment: ri, gap: Math.abs(daysBetween(r.date, d.dueDate)) });
      }
    });
  });
  pairs.sort((a, b) =>
    a.gap - b.gap
    || owed[a.due]!.dueDate.localeCompare(owed[b.due]!.dueDate)
    || owed[a.due]!.pvNumber.localeCompare(owed[b.due]!.pvNumber)
    || paid[a.repayment]!.date.localeCompare(paid[b.repayment]!.date)
    || paid[a.repayment]!.ref.localeCompare(paid[b.repayment]!.ref));
  const repaidDue = new Set<number>();
  const usedRepayment = new Set<number>();
  for (const p of pairs) {
    if (repaidDue.has(p.due) || usedRepayment.has(p.repayment)) continue;
    repaidDue.add(p.due);
    usedRepayment.add(p.repayment);
  }
  return owed
    .filter((_, i) => !repaidDue.has(i))
    .map((d) => {
      const daysLeft = daysBetween(asOf, d.dueDate);
      return { ...d, state: tfDueState(daysLeft), daysLeft, repaySen: tfRepaySen(d) };
    })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.pvNumber.localeCompare(b.pvNumber));
}

/** The repayments to make today: due today, or overdue and still owed. */
export const tfDuesToRepayNow = (open: OpenTfDue[]): OpenTfDue[] => open.filter((d) => d.state !== 'upcoming');
