// Owner 2026-12-01, on a 10% lock-promo transfer whose order comes later: 我这边record
// journal，然后当开订单时，sales man 会key-in 这个amount。我这边verify从定金转. Payments not
// matched yet's From deposit button: Finance ticks the order's transfer and chooses the
// customer deposit it came from. The server decides (backend acc/customer-deposits); the
// window says first what it would refuse.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CashVoucher } from './unmatched-payments-queries';
import type { TickedPayment } from './cashVoucherLinks';

const { shown, takeMutate, undoMutate } = vi.hoisted(() => ({
  shown: { deposits: [] as unknown[] }, takeMutate: vi.fn(), undoMutate: vi.fn(),
}));
vi.mock('./unmatched-payments-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useCustomerDeposits: () => ({ data: { account: '400-0001', deposits: shown.deposits }, isLoading: false, isError: false }),
  useTakeCustomerDeposit: () => ({ mutate: takeMutate, isPending: false, variables: undefined }),
  useUndoCustomerDeposit: () => ({ mutate: undoMutate, isPending: false, variables: undefined }),
}));

import { CustomerDepositButton, depositUseState } from './customerDeposits';

const DEPOSIT: CashVoucher = {
  jeNo: '2990-JE-2610-9500', docNo: '2990-JE-2610-9500', date: '2026-10-18', narration: 'Lock promo deposit — Walk-in customer',
  bankAccountCode: '310-0020', bankedOn: '2026-10-18', cashSen: 32_400, linkedSen: 0, linked: [], bankLineId: 61, problem: null,
};
const transfer = (paymentId: string, docNo: string, amountSen: number): TickedPayment => ({ source: 'SOPAY', paymentId, docNo, kind: 'transfer', amountSen });
const T1 = transfer('t1', '2990-SO-2612-900', 32_400);
const T2 = transfer('t2', '2990-SO-2612-901', 10_000);
const CASH: TickedPayment = { source: 'SOPAY', paymentId: 'c1', docNo: '2990-SO-2612-902', kind: 'cash', amountSen: 32_400 };

type Handlers = { onSuccess: (got: unknown) => void; onError: (e: unknown) => void };
const onDone = vi.fn();
const onResult = vi.fn();
const draw = (ticked: TickedPayment[]) => render(<CustomerDepositButton ticked={ticked} onDone={onDone} onResult={onResult} />);
const openWindow = () => {
  fireEvent.click(screen.getByRole('button', { name: /^From deposit/ }));
  return screen.getByRole('dialog', { name: 'Paid from a customer deposit' });
};
const useButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: `Pay the ticked payments from the deposit ${DEPOSIT.jeNo}` });

beforeEach(() => {
  shown.deposits = [DEPOSIT];
  takeMutate.mockReset(); undoMutate.mockReset(); onDone.mockReset(); onResult.mockReset();
});
afterEach(cleanup);

describe('depositUseState', () => {
  it('a deposit with a problem takes nothing, in its own words', () => {
    expect(depositUseState([T1], { ...DEPOSIT, problem: 'Not matched to 310-0020\'s movement yet — match it in Bank Recon first.' }))
      .toEqual({ ok: false, why: 'Not matched to 310-0020\'s movement yet — match it in Bank Recon first.' });
  });

  it('nothing ticked, or a card or cash payment ticked, is said', () => {
    expect(depositUseState([], DEPOSIT)).toEqual({ ok: false, why: 'Tick on the list the order payments this deposit paid.' });
    expect(depositUseState([T1, CASH], DEPOSIT))
      .toEqual({ ok: false, why: 'Untick the card and cash payments — a deposit is taken by a payment keyed as a bank transfer.' });
  });

  it('never past what the deposit has left after what is used already', () => {
    expect(depositUseState([T1], DEPOSIT)).toEqual({ ok: true, why: null });
    expect(depositUseState([T1, T2], DEPOSIT))
      .toEqual({ ok: false, why: 'The ticked payments come to RM 424.00, more than the RM 324.00 this deposit has left.' });
    expect(depositUseState([T2], { ...DEPOSIT, linkedSen: 30_000 }))
      .toEqual({ ok: false, why: 'The ticked payments come to RM 100.00, more than the RM 24.00 this deposit has left.' });
  });
});

describe('CustomerDepositButton', () => {
  it('is not there while the company has no customer deposit', () => {
    shown.deposits = [];
    draw([T1]);
    expect(screen.queryByRole('button', { name: /^From deposit/ })).toBeNull();
  });

  it('counts the transfers ticked; the window lists each deposit by what Finance wrote, with what it holds and has left', () => {
    draw([T1, CASH]);
    expect(screen.getByRole('button', { name: /^From deposit \(1\)$/ })).toBeTruthy();
    const dialog = openWindow();
    expect(within(dialog).getByText('Lock promo deposit — Walk-in customer')).toBeTruthy();
    expect(within(dialog).getByText('2990-JE-2610-9500')).toBeTruthy();
    expect(within(dialog).getByText('310-0020')).toBeTruthy();
    expect(within(dialog).getAllByText('RM 324.00')).toHaveLength(2);
    expect(within(dialog).getByText(/books each payment's receipt onto 400-0001/)).toBeTruthy();
    expect(within(dialog).getByText('Untick the card and cash payments — a deposit is taken by a payment keyed as a bank transfer.')).toBeTruthy();
    expect(useButton(dialog).hasAttribute('disabled')).toBe(true);
  });

  it('with nothing ticked the window says to tick first, and uses nothing', () => {
    draw([]);
    const dialog = openWindow();
    expect(within(dialog).getByText(/^Tick on the list the order payment a deposit paid, then choose the deposit here\./)).toBeTruthy();
    expect(useButton(dialog).hasAttribute('disabled')).toBe(true);
  });

  it('Use here sends the ticked payment; what came back is said on the page and the window closes', () => {
    draw([T1]);
    const dialog = openWindow();
    expect(within(dialog).getByText(/^Ticked: 1 payment, RM 324\.00 — 2990-SO-2612-900\./)).toBeTruthy();
    fireEvent.click(useButton(dialog));
    expect(takeMutate).toHaveBeenCalledTimes(1);
    const [vars, handlers] = takeMutate.mock.calls[0]! as [unknown, Handlers];
    expect(vars).toEqual({ jeNo: '2990-JE-2610-9500', payments: [{ source: 'SOPAY', id: 't1' }] });
    act(() => handlers.onSuccess({ ok: true, used: [{ source: 'SOPAY', id: 't1', docNo: '2990-SO-2612-900', amountSen: 32_400 }], deposit: DEPOSIT }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({
      failed: false, refused: [],
      text: '1 payment paid from the deposit 2990-JE-2610-9500 — off this list. From deposit shows them, with Undo.',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("a refusal stays in the window in the server's words", () => {
    draw([T1]);
    const dialog = openWindow();
    fireEvent.click(useButton(dialog));
    const [, handlers] = takeMutate.mock.calls[0]! as [unknown, Handlers];
    act(() => handlers.onError(new Error('2990-SO-2612-900: already matched on the 310-0020 statement.')));
    expect(within(dialog).getByRole('alert').textContent).toBe('2990-SO-2612-900: already matched on the 310-0020 statement.');
    act(() => handlers.onError(new Error('')));
    expect(within(dialog).getByRole('alert').textContent).toBe('The deposit could not be used.');
    expect(onDone).not.toHaveBeenCalled();
  });

  it('a deposit already used shows by whom, and Undo puts them back', () => {
    shown.deposits = [{ ...DEPOSIT, linkedSen: 32_400, linked: [{ source: 'SOPAY', id: 't1', docNo: '2990-SO-2612-900', amountSen: 32_400 }] }];
    draw([]);
    const dialog = openWindow();
    expect(within(dialog).getByText('Used by: 2990-SO-2612-900 RM 324.00')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Put back the payments of the deposit 2990-JE-2610-9500' }));
    expect(undoMutate).toHaveBeenCalledTimes(1);
    const [jeNo, handlers] = undoMutate.mock.calls[0]! as [string, Handlers];
    expect(jeNo).toBe('2990-JE-2610-9500');
    act(() => handlers.onSuccess({ ok: true, undone: 1 }));
    expect(within(dialog).getByRole('status').textContent).toBe('1 payment of the deposit 2990-JE-2610-9500 put back on Payments not matched yet.');
    act(() => handlers.onError(new Error('')));
    expect(within(dialog).getByRole('alert').textContent).toBe('The payments could not be put back.');
  });

  it('a deposit with no words of its own shows its entry number', () => {
    shown.deposits = [{ ...DEPOSIT, narration: null, bankedOn: null, bankLineId: null, problem: "Not matched to 310-0020's movement yet — match it in Bank Recon first." }];
    draw([T1]);
    const dialog = openWindow();
    expect(within(dialog).getAllByText('2990-JE-2610-9500')).toHaveLength(2);
    expect(within(dialog).getByText("Not matched to 310-0020's movement yet — match it in Bank Recon first.")).toBeTruthy();
    expect(useButton(dialog).hasAttribute('disabled')).toBe(true);
  });
});
