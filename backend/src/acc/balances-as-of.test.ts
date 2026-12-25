import { describe, expect, test } from 'vitest';
import { balancesAsOf, type AccountBalanceRow } from './balances-as-of';
import type { LedgerSum } from './ledger-reads';

const row = (code: string, type: string, dr: number, cr: number, balance: number): AccountBalanceRow =>
  ({ account_code: code, account_name: code, account_type: type, total_debit_sen: dr, total_credit_sen: cr, balance_sen: balance, company_id: 2 });

describe('balancesAsOf', () => {
  const allTime = [
    row('310-0010', 'ASSET', 900_000, 300_000, 600_000),
    row('500-0000', 'INCOME', 0, 700_000, 700_000),
    row('900-A001', 'EXPENSE', 50_000, 0, 50_000),
  ];

  const later = (code: string, type: string, drSen: number, crSen: number): LedgerSum => ({ code, name: code, type, drSen, crSen });

  test('takes the later movement back off, each side on its own, and re-reads the balance by the account’s nature', () => {
    const out = balancesAsOf(allTime, [later('310-0010', 'ASSET', 100_000, 20_000), later('500-0000', 'INCOME', 0, 100_000)]);
    expect(out[0]).toMatchObject({ total_debit_sen: 800_000, total_credit_sen: 280_000, balance_sen: 520_000 });
    expect(out[1]).toMatchObject({ total_debit_sen: 0, total_credit_sen: 600_000, balance_sen: 600_000 });
    expect(out[2]).toBe(allTime[2]);
  });

  test('nothing after the day reads exactly as the all-time balances', () => {
    expect(balancesAsOf(allTime, [])).toEqual(allTime);
  });
});
