
import type { LedgerSum } from './ledger-reads';

export type AccountBalanceRow = {
  account_code: string;
  account_name: string | null;
  account_type: string;
  total_debit_sen: number;
  total_credit_sen: number;
  balance_sen: number;
  company_id?: number | null;
};

const DEBIT_SIDE = new Set(['ASSET', 'EXPENSE']);

/** The all-time balances with `later` — each account's movement after the day — taken back off, each side on its own. */
export function balancesAsOf(allTime: readonly AccountBalanceRow[], later: readonly LedgerSum[]): AccountBalanceRow[] {
  const after = new Map(later.map((s) => [s.code, s]));
  return allTime.map((b) => {
    const m = after.get(b.account_code);
    if (!m) return b;
    const dr = Number(b.total_debit_sen) - m.drSen;
    const cr = Number(b.total_credit_sen) - m.crSen;
    return { ...b, total_debit_sen: dr, total_credit_sen: cr, balance_sen: DEBIT_SIDE.has(b.account_type) ? dr - cr : cr - dr };
  });
}
