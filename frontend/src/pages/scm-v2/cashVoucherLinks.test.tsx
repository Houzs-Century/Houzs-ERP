// Owner 2026-11-30, on a voucher that banked two June orders' cash in one deposit:
// 钱已经进银行为什还会再列表？ then 要，做这个功能. Payments not matched yet's Cash voucher
// button: tick the cash payments a cash-to-bank voucher banked, choose the voucher, and
// they leave the list with nothing posted. The server decides (backend
// acc/cash-voucher-links); the window says first what it would refuse.

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CashVoucher } from './unmatched-payments-queries';

const { shown, linkMutate, unlinkMutate } = vi.hoisted(() => ({
  shown: { vouchers: [] as unknown[] }, linkMutate: vi.fn(), unlinkMutate: vi.fn(),
}));
vi.mock('./unmatched-payments-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useCashVouchers: () => ({ data: { vouchers: shown.vouchers }, isLoading: false, isError: false }),
  useLinkCashVoucher: () => ({ mutate: linkMutate, isPending: false, variables: undefined }),
  useUnlinkCashVoucher: () => ({ mutate: unlinkMutate, isPending: false, variables: undefined }),
}));

import { CashVoucherButton, voucherLinkState, type TickedPayment } from './cashVoucherLinks';

const VOUCHER: CashVoucher = {
  jeNo: '2990-JE-2606-9100', docNo: '2990-CPV-2606-900', date: '2026-06-17', narration: 'Internal transfer to 310-0020',
  bankAccountCode: '310-0020', bankedOn: '2026-06-17', cashSen: 199_900, linkedSen: 0, linked: [], bankLineId: 61, problem: null,
};
const cash = (paymentId: string, docNo: string, amountSen: number): TickedPayment => ({ source: 'SOPAY', paymentId, docNo, kind: 'cash', amountSen });
const C1 = cash('c1', '2990-SO-2606-900', 123_400);
const C2 = cash('c2', '2990-SO-2606-901', 76_500);
const CARD: TickedPayment = { source: 'SOPAY', paymentId: 'k1', docNo: '2990-SO-2606-903', kind: 'card', amountSen: 3_000 };

type Handlers = { onSuccess: (got: unknown) => void; onError: (e: unknown) => void };
const onDone = vi.fn();
const onResult = vi.fn();
const draw = (ticked: TickedPayment[]) => render(<CashVoucherButton ticked={ticked} onDone={onDone} onResult={onResult} />);
const openWindow = () => {
  fireEvent.click(screen.getByRole('button', { name: /^Cash voucher/ }));
  return screen.getByRole('dialog', { name: 'Cash banked by a voucher' });
};
const linkButton = (dialog: HTMLElement, docNo = VOUCHER.docNo) => within(dialog).getByRole('button', { name: `Link the ticked payments to ${docNo}` });

beforeEach(() => {
  shown.vouchers = [VOUCHER];
  linkMutate.mockReset(); unlinkMutate.mockReset(); onDone.mockReset(); onResult.mockReset();
});
afterEach(cleanup);

describe('voucherLinkState', () => {
  it('a voucher with a problem takes nothing, in its own words', () => {
    expect(voucherLinkState([C1], { ...VOUCHER, problem: 'Not matched to 310-0020\'s movement yet — match it in Bank Recon first.' }))
      .toEqual({ ok: false, why: 'Not matched to 310-0020\'s movement yet — match it in Bank Recon first.' });
  });

  it('nothing ticked, or a card payment ticked, is said', () => {
    expect(voucherLinkState([], VOUCHER)).toEqual({ ok: false, why: 'Tick on the list the cash payments this voucher banked.' });
    expect(voucherLinkState([C1, CARD], VOUCHER)).toEqual({ ok: false, why: 'Untick the card and transfer payments — a voucher banks cash only.' });
  });

  it('never past what the voucher has left after what is linked already', () => {
    const half = { ...VOUCHER, linkedSen: 123_400 };
    expect(voucherLinkState([C2], half)).toEqual({ ok: true, why: null });
    expect(voucherLinkState([C2, cash('c3', '2990-SO-2606-902', 10_000)], half))
      .toEqual({ ok: false, why: 'The ticked cash is RM 865.00, more than the RM 765.00 this voucher has left to link.' });
    expect(voucherLinkState([C1, C2], VOUCHER)).toEqual({ ok: true, why: null });
  });
});

describe('CashVoucherButton', () => {
  it('is not there while the company has no voucher that moved cash into a bank', () => {
    shown.vouchers = [];
    draw([C1]);
    expect(screen.queryByRole('button', { name: /^Cash voucher/ })).toBeNull();
  });

  it('counts the cash ticked; the window lists each voucher with what it banked and has left', () => {
    draw([C1, C2, CARD]);
    expect(screen.getByRole('button', { name: /^Cash voucher \(2\)$/ })).toBeTruthy();
    const dialog = openWindow();
    expect(within(dialog).getByText('2990-CPV-2606-900')).toBeTruthy();
    expect(within(dialog).getByText('2990-JE-2606-9100')).toBeTruthy();
    expect(within(dialog).getByText('310-0020')).toBeTruthy();
    expect(within(dialog).getAllByText('RM 1,999.00')).toHaveLength(2);
    expect(within(dialog).getByText('Untick the card and transfer payments — a voucher banks cash only.')).toBeTruthy();
    expect(linkButton(dialog).hasAttribute('disabled')).toBe(true);
  });

  it('with nothing ticked the window says to tick first, and links nothing', () => {
    draw([]);
    const dialog = openWindow();
    expect(within(dialog).getByText(/^Tick on the list the cash payments a voucher banked, then choose the voucher here\./)).toBeTruthy();
    expect(linkButton(dialog).hasAttribute('disabled')).toBe(true);
  });

  it('Link here sends the ticked payments; what came back is said on the page and the window closes', () => {
    draw([C1, C2]);
    const dialog = openWindow();
    expect(within(dialog).getByText(/^Ticked: 2 payments, RM 1,999\.00 — 2990-SO-2606-900, 2990-SO-2606-901\./)).toBeTruthy();
    fireEvent.click(linkButton(dialog));
    expect(linkMutate).toHaveBeenCalledTimes(1);
    const [vars, handlers] = linkMutate.mock.calls[0]! as [unknown, Handlers];
    expect(vars).toEqual({ jeNo: '2990-JE-2606-9100', payments: [{ source: 'SOPAY', id: 'c1' }, { source: 'SOPAY', id: 'c2' }] });
    act(() => handlers.onSuccess({ ok: true, linked: [{ source: 'SOPAY', id: 'c1' }, { source: 'SOPAY', id: 'c2' }], voucher: VOUCHER }));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onResult).toHaveBeenCalledWith({
      failed: false, refused: [],
      text: '2 cash payments linked to 2990-CPV-2606-900 — banked, so off this list. Cash voucher shows them, with Unlink.',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("a refusal stays in the window in the server's words", () => {
    draw([C1]);
    const dialog = openWindow();
    fireEvent.click(linkButton(dialog));
    const [, handlers] = linkMutate.mock.calls[0]! as [unknown, Handlers];
    act(() => handlers.onError(new Error('2990-SO-2606-900 was taken in by another bank movement already. Refresh the list.')));
    expect(within(dialog).getByRole('alert').textContent).toBe('2990-SO-2606-900 was taken in by another bank movement already. Refresh the list.');
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('a voucher holding payments shows them, and Unlink puts them back', () => {
    shown.vouchers = [{ ...VOUCHER, linkedSen: 123_400, linked: [{ source: 'SOPAY', id: 'c1', docNo: '2990-SO-2606-900', amountSen: 123_400 }] }];
    draw([]);
    const dialog = openWindow();
    expect(within(dialog).getByText('Linked: 2990-SO-2606-900 RM 1,234.00')).toBeTruthy();
    expect(within(dialog).getByText('RM 765.00')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Unlink the payments of 2990-CPV-2606-900' }));
    expect(unlinkMutate).toHaveBeenCalledTimes(1);
    const [jeNo, handlers] = unlinkMutate.mock.calls[0]! as [string, Handlers];
    expect(jeNo).toBe('2990-JE-2606-9100');
    act(() => handlers.onSuccess({ ok: true, undone: 1 }));
    expect(within(dialog).getByRole('status').textContent).toBe('1 payment of 2990-CPV-2606-900 put back on Payments not matched yet.');
    act(() => handlers.onError(new Error('')));
    expect(within(dialog).getByRole('alert').textContent).toBe('The payments could not be unlinked.');
  });

  it('a voucher not matched in Bank Recon yet says so and takes nothing', () => {
    shown.vouchers = [{ ...VOUCHER, bankedOn: null, bankLineId: null, problem: "Not matched to 310-0020's movement yet — match it in Bank Recon first." }];
    draw([C1]);
    const dialog = openWindow();
    expect(within(dialog).getByText("Not matched to 310-0020's movement yet — match it in Bank Recon first.")).toBeTruthy();
    expect(linkButton(dialog).hasAttribute('disabled')).toBe(true);
  });
});
