// Owner 2026-12-01: 这个户口我能改吗？400是supplier code. Recon setup's Customer deposits
// row: he picks the account a customer's money before the order is kept on. The server
// decides (backend PUT /accounting/roles/CUSTOMER_DEPOSITS); the row offers only what it
// would take.

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { saveMutate, toastSuccess } = vi.hoisted(() => ({ saveMutate: vi.fn(), toastSuccess: vi.fn() }));
vi.mock('../../vendor/scm/lib/accounting-queries', () => ({
  isControlSpecial: (s: string | null | undefined) => s === 'SDC' || s === 'SCC' || s === 'SBS',
  useAccounts: () => ({ data: { accounts: [
    { account_code: '310-0020', account_name: 'Bank', account_type: 'ASSET', parent_code: null, is_active: true, acc_money: true },
    { account_code: '400-0000', account_name: 'ACCOUNT PAYABLE', account_type: 'LIABILITY', parent_code: null, is_active: true, acc_money: false },
    { account_code: '400-0001', account_name: 'DEPOSIT', account_type: 'LIABILITY', parent_code: null, is_active: true, acc_money: false },
    { account_code: '405-0000', account_name: 'OTHER CREDITORS', account_type: 'LIABILITY', parent_code: null, is_active: true, acc_money: false, special_type: 'SCC' },
    { account_code: '410-0000', account_name: 'ACCRUALS', account_type: 'LIABILITY', parent_code: null, is_active: true, acc_money: false },
    { account_code: '410-0010', account_name: 'ACCRUAL - SALARIES', account_type: 'LIABILITY', parent_code: '410-0000', is_active: true, acc_money: false },
    { account_code: '470-0000', account_name: 'CUSTOMER DEPOSIT', account_type: 'LIABILITY', parent_code: null, is_active: true, acc_money: false },
    { account_code: '480-0000', account_name: 'OLD', account_type: 'LIABILITY', parent_code: null, is_active: false, acc_money: false },
  ] }, isLoading: false }),
  useAccountRoles: () => ({ data: { roles: { AP: '400-0000', AP_OTHER: '405-0000', CUSTOMER_DEPOSITS: '400-0001' }, overridden: {} }, isLoading: false }),
  useSaveDepositAccount: () => ({ mutate: saveMutate, isPending: false }),
}));
vi.mock('../../hooks/useToast', () => ({ useToastOptional: () => ({ success: toastSuccess }) }));

import { DepositAccountCard } from './DepositAccountCard';

type Handlers = { onSuccess: () => void; onError: (e: unknown) => void };
const select = () => screen.getByRole('combobox', { name: 'Account for customer deposits' }) as HTMLSelectElement;

beforeEach(() => { saveMutate.mockReset(); toastSuccess.mockReset(); });
afterEach(cleanup);

describe('DepositAccountCard', () => {
  it('offers the liabilities no document keeps and with nothing under them, the current one shown', () => {
    render(<DepositAccountCard />);
    expect(select().value).toBe('400-0001');
    expect([...select().options].map((o) => o.value)).toEqual(['400-0001', '410-0010', '470-0000']);
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('a new choice is saved by Save and said; a refusal stays on the row in the server\'s words', () => {
    render(<DepositAccountCard />);
    fireEvent.change(select(), { target: { value: '470-0000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(saveMutate).toHaveBeenCalledTimes(1);
    const [code, handlers] = saveMutate.mock.calls[0]! as [string, Handlers];
    expect(code).toBe('470-0000');
    act(() => handlers.onError(new Error('400-0001 still holds RM 324.00 of deposits — use them or move them before changing the account.')));
    expect(screen.getByText('400-0001 still holds RM 324.00 of deposits — use them or move them before changing the account.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.queryByText(/still holds RM 324\.00/)).toBeNull();
    const [, again] = saveMutate.mock.calls[1]! as [string, Handlers];
    act(() => again.onSuccess());
    expect(toastSuccess).toHaveBeenCalledWith('Customer deposits now go to 470-0000');
  });
});
